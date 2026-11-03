//! Endpoints del diseñador de tablas (docs/table-designer.md §7).
//!
//! El navegador nunca envía SQL: manda operaciones (`ddl::Operation`), y aquí se cargan las
//! definiciones actuales, se valida contra la base de datos lo que el generador puro no puede
//! saber (si el nombre ya existe, si hay permiso, si la tabla destino de una relación tiene esa
//! clave), se genera el DDL y, en el apply, se ejecuta todo en una única transacción.
//!
//! - preview y apply comparten `plan`, así que el apply regenera exactamente lo mismo que se
//!   enseñó y lo compara con el `sql_hash` del preview: si difiere, 409 y no se ejecuta nada.
//! - El apply recalcula la `version` de la tabla dentro de su transacción (409 si cambió).
//! - Las conexiones de solo lectura pueden ver y previsualizar, pero el apply responde 403.

use std::collections::{HashMap, HashSet};

use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    Json,
};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::{json, Value};
use tokio_postgres::GenericClient;

use crate::auth::AuthState;
use super::query::{connect_session, RunningGuard};
use super::pg_error::{pg_error_json, pg_error_response, sqlstate};
use super::{
    generate_ddl, table_definition, table_version, list_tables_with_pk, schema_exists, table_exists,
    create_privileges, run_check, Operation, AlterChange, ForeignKeySpec, Statement, TableDefinition,
    TableWithKey, DataCheck, CheckError, CHECK_TIMEOUT_MS,
};

type ApiResponse = (StatusCode, Json<Value>);

/// Espera máxima por un bloqueo durante el apply: si otra sesión tiene la tabla ocupada, mejor
/// fallar con un mensaje claro que quedarse colgado bloqueando a todos los que vienen detrás.
const LOCK_TIMEOUT: &str = "5s";

const READ_ONLY_MESSAGE: &str = "Read-only connection: you can view the structure but not change it.";
const VERSION_MESSAGE:   &str = "The table changed since you opened it. Reload it to see the current structure.";
const HASH_MESSAGE:      &str = "The changes are not the same as the ones you reviewed. Review them again before saving.";

fn api_error(status: StatusCode, msg: impl Into<String>) -> ApiResponse {
    (status, Json(json!({ "error": msg.into() })))
}

/// Deserializa el cuerpo a mano: el rechazo de `Json<T>` de axum es texto plano (422) y el
/// frontend espera siempre `{error}`.
fn parse<T: DeserializeOwned>(body: Value) -> Result<T, ApiResponse> {
    serde_json::from_value(body)
        .map_err(|e| api_error(StatusCode::BAD_REQUEST, format!("The request is not valid: {e}")))
}

// ── GET /tables/{table}/definition ────────────────────────────────────────────

#[derive(Deserialize)]
pub struct DefinitionQuery {
    pub schema: Option<String>,
}

pub async fn get_table_definition(
    State(auth): State<AuthState>,
    Path((id, table)): Path<(String, String)>,
    Query(q): Query<DefinitionQuery>,
) -> impl IntoResponse {
    let schema  = q.schema.unwrap_or_else(|| "public".into());
    let session = match connect_session(&auth, &id).await {
        Ok(s)  => s,
        Err(e) => return api_error(StatusCode::BAD_REQUEST, e),
    };
    match table_definition(&session.client, &schema, &table).await {
        Ok(Some(def)) => {
            let can_edit = !session.read_only && def.privileges.can_alter;
            let mut body = serde_json::to_value(&def).unwrap_or(Value::Null);
            body["read_only"] = json!(session.read_only);
            body["can_edit"]  = json!(can_edit);
            // Motivo llano para deshabilitar la edición (§2)
            body["read_only_reason"] = if session.read_only {
                json!(READ_ONLY_MESSAGE)
            } else if !def.privileges.can_alter {
                json!(format!("Only the owner of {} can change its structure.", def.name))
            } else {
                Value::Null
            };
            (StatusCode::OK, Json(body))
        }
        Ok(None) => api_error(StatusCode::NOT_FOUND, format!("The table {schema}.{table} does not exist.")),
        Err(e)   => pg_error_response(&e),
    }
}

// ── GET /ddl/tables ───────────────────────────────────────────────────────────

/// Destinos posibles de "[columna] links to [tabla]" y permisos de creación del schema
pub async fn list_link_targets(
    State(auth): State<AuthState>,
    Path(id): Path<String>,
    Query(q): Query<DefinitionQuery>,
) -> impl IntoResponse {
    let session = match connect_session(&auth, &id).await {
        Ok(s)  => s,
        Err(e) => return api_error(StatusCode::BAD_REQUEST, e),
    };
    let client = &session.client;
    let tables = match list_tables_with_pk(client, q.schema.as_deref()).await {
        Ok(t)  => t,
        Err(e) => return pg_error_response(&e),
    };
    let privileges = match create_privileges(client, q.schema.as_deref()).await {
        Ok(p)  => p,
        Err(e) => return pg_error_response(&e),
    };
    (StatusCode::OK, Json(json!({ "tables": tables, "privileges": privileges, "read_only": session.read_only })))
}

// ── Plan compartido por preview y apply ───────────────────────────────────────

#[derive(Deserialize)]
struct DdlRequest {
    operations: Vec<Operation>,
    /// `version` de /definition de la tabla que se altera (solo con un único alter_table)
    #[serde(default)]
    version:    Option<String>,
    /// Huella del preview; obligatoria en el apply
    #[serde(default)]
    sql_hash:   Option<String>,
    /// Id del cliente para poder cancelar el apply desde /query/cancel
    #[serde(default)]
    query_id:   Option<String>,
}

struct Plan {
    statements: Vec<Statement>,
    /// Errores de validación en inglés llano. Si hay alguno, `statements` va vacío.
    errors:     Vec<String>,
}

enum PlanFailure {
    Db(tokio_postgres::Error),
    /// Petición incoherente (no es un error de validación de las operaciones): 400
    Invalid(String),
    /// La tabla ya no tiene la versión que se abrió: 409
    Stale { schema: String, table: String, current: String },
}

impl From<tokio_postgres::Error> for PlanFailure {
    fn from(e: tokio_postgres::Error) -> Self { PlanFailure::Db(e) }
}

impl PlanFailure {
    fn into_response(self) -> ApiResponse {
        match self {
            PlanFailure::Db(e)      => pg_error_response(&e),
            PlanFailure::Invalid(m) => api_error(StatusCode::BAD_REQUEST, m),
            PlanFailure::Stale { schema, table, current } => (StatusCode::CONFLICT, Json(json!({
                "error":           VERSION_MESSAGE,
                "code":            "version_changed",
                "schema":          schema,
                "table":           table,
                "current_version": current,
            }))),
        }
    }
}

/// Carga las definiciones, comprueba la versión, genera el DDL y valida contra la base de datos.
/// Con un `Transaction` (apply) todo se lee dentro de la misma transacción que ejecutará el DDL.
async fn plan<C: GenericClient>(
    client:  &C,
    ops:     &[Operation],
    version: Option<&str>,
) -> Result<Plan, PlanFailure> {
    let invalid = |msg: String| Ok(Plan { statements: vec![], errors: vec![msg] });

    let alters: Vec<_> = ops.iter().filter_map(|op| match op {
        Operation::AlterTable(a) => Some(a),
        _                        => None,
    }).collect();
    if version.is_some() && alters.len() != 1 {
        return Err(PlanFailure::Invalid("version can only be sent with exactly one alter_table operation.".into()));
    }

    let mut defs: Vec<TableDefinition> = Vec::with_capacity(alters.len());
    for a in &alters {
        if defs.iter().any(|d| d.schema == a.schema && d.name == a.table) { continue; }
        match table_definition(client, &a.schema, &a.table).await? {
            Some(def) => defs.push(def),
            None      => return invalid(format!("The table {}.{} does not exist.", a.schema, a.table)),
        }
    }
    if let (Some(v), Some(def)) = (version, defs.first())
        && def.version != v
    {
        return Err(PlanFailure::Stale { schema: def.schema.clone(), table: def.name.clone(), current: def.version.clone() });
    }

    let statements = match generate_ddl(ops, &defs) {
        Ok(s)  => s,
        Err(e) => return invalid(e.0),
    };
    let errors = db_checks(client, ops, &defs).await?;
    if !errors.is_empty() {
        return Ok(Plan { statements: vec![], errors });
    }
    Ok(Plan { statements, errors: vec![] })
}

/// Nombre llano de lo que ya ocupa un nombre (valores de `table_exists`)
fn relation_word(kind: &str) -> &'static str {
    match kind {
        "table" | "partitioned_table"  => "table",
        "view" | "materialized_view"   => "view",
        "sequence"                     => "sequence",
        "index"                        => "index",
        "foreign_table"                => "foreign table",
        "composite_type"               => "type",
        _                              => "object",
    }
}

/// Lo que el generador puro no puede saber: nombres ocupados, permisos y destino de las
/// relaciones. Devuelve todos los errores encontrados, no solo el primero.
async fn db_checks<C: GenericClient>(
    client: &C,
    ops:    &[Operation],
    defs:   &[TableDefinition],
) -> Result<Vec<String>, tokio_postgres::Error> {
    let mut errors      = Vec::new();
    let mut new_schemas = HashSet::<String>::new();
    let mut new_tables  = HashSet::<(String, String)>::new();
    let mut targets     = HashMap::<String, Vec<TableWithKey>>::new();
    let mut can_create_schema: Option<bool> = None;

    for op in ops {
        match op {
            Operation::CreateSchema { name } => {
                if new_schemas.contains(name) || schema_exists(client, name).await? {
                    errors.push(format!("There is already a schema named {name}."));
                }
                if can_create_schema.is_none() {
                    can_create_schema = Some(create_privileges(client, None).await?.create_schema);
                }
                if can_create_schema == Some(false) {
                    errors.push("You don't have permission to create schemas in this database.".into());
                }
                new_schemas.insert(name.clone());
            }
            Operation::CreateTable(t) => {
                if !new_schemas.contains(&t.schema) {
                    match create_privileges(client, Some(&t.schema)).await?.create_in_schema {
                        None        => errors.push(format!("The schema {} does not exist.", t.schema)),
                        Some(false) => errors.push(format!("You don't have permission to create tables in {}.", t.schema)),
                        Some(true)  => {
                            if let Some(kind) = table_exists(client, &t.schema, &t.name).await? {
                                errors.push(format!("There is already a {} named {} in {}.", relation_word(kind), t.name, t.schema));
                            }
                        }
                    }
                }
                if !new_tables.insert((t.schema.clone(), t.name.clone())) {
                    errors.push(format!("There are two new tables named {} in {}.", t.name, t.schema));
                }
                for fk in &t.foreign_keys {
                    let self_ref = fk.ref_schema == t.schema && fk.ref_table == t.name;
                    if !self_ref && !new_tables.contains(&(fk.ref_schema.clone(), fk.ref_table.clone())) {
                        check_link_target(client, fk, &mut targets, &mut errors).await?;
                    }
                }
            }
            Operation::AlterTable(a) => {
                let Some(def) = defs.iter().find(|d| d.schema == a.schema && d.name == a.table) else { continue };
                if !def.privileges.can_alter {
                    errors.push(format!("Only the owner of {} can change its structure.", a.table));
                }
                // Nombre final de la tabla: las FK a sí misma usan el nombre ya renombrado
                let final_name = a.changes.iter().rev().find_map(|c| match c {
                    AlterChange::RenameTable { to } => Some(to.as_str()),
                    _                               => None,
                }).unwrap_or(&a.table);
                for change in &a.changes {
                    match change {
                        AlterChange::RenameTable { to } if to != &a.table => {
                            if new_tables.contains(&(a.schema.clone(), to.clone())) {
                                errors.push(format!("There is already a table named {to} in {}.", a.schema));
                            } else if let Some(kind) = table_exists(client, &a.schema, to).await? {
                                errors.push(format!("There is already a {} named {to} in {}.", relation_word(kind), a.schema));
                            }
                        }
                        AlterChange::AddForeignKey(fk) => {
                            let self_ref = fk.ref_schema == a.schema && (fk.ref_table == final_name || fk.ref_table == a.table);
                            if !self_ref && !new_tables.contains(&(fk.ref_schema.clone(), fk.ref_table.clone())) {
                                check_link_target(client, fk, &mut targets, &mut errors).await?;
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    Ok(errors)
}

/// La tabla destino de una relación existe, tiene clave, la relación apunta justo a esa clave y
/// hay permiso REFERENCES. Las tablas de cada schema se leen una sola vez.
async fn check_link_target<C: GenericClient>(
    client:  &C,
    fk:      &ForeignKeySpec,
    targets: &mut HashMap<String, Vec<TableWithKey>>,
    errors:  &mut Vec<String>,
) -> Result<(), tokio_postgres::Error> {
    if !targets.contains_key(&fk.ref_schema) {
        let list = list_tables_with_pk(client, Some(&fk.ref_schema)).await?;
        targets.insert(fk.ref_schema.clone(), list);
    }
    let target = targets[&fk.ref_schema].iter().find(|t| t.name == fk.ref_table);
    let label  = format!("{}.{}", fk.ref_schema, fk.ref_table);
    match target {
        None => errors.push(format!("The table {label} does not exist.")),
        Some(t) if t.primary_key.is_none() => {
            errors.push(format!("{label} has no key, so nothing can link to it."));
        }
        Some(t) => {
            let key: Vec<&str> = t.key_columns.iter().map(|c| c.name.as_str()).collect();
            if key != fk.ref_columns.iter().map(String::as_str).collect::<Vec<_>>() {
                errors.push(format!("A link to {label} must point to its key ({}).", key.join(", ")));
            }
            if !t.can_reference {
                errors.push(format!("You don't have permission to link to {label}."));
            }
        }
    }
    Ok(())
}

/// Script completo tal como se ejecuta y se guarda en el historial
fn script(statements: &[Statement]) -> String {
    statements.iter().map(|s| format!("{};", s.sql)).collect::<Vec<_>>().join("\n\n")
}

/// sha256 del script, calculado en PostgreSQL (sha256() existe desde PG 11) para no añadir una
/// dependencia de hashing al binario.
async fn sql_hash<C: GenericClient>(client: &C, script: &str) -> Result<String, tokio_postgres::Error> {
    let row = client
        .query_one("SELECT encode(sha256(convert_to($1::text, 'UTF8')), 'hex')", &[&script])
        .await?;
    Ok(row.get(0))
}

// ── POST /ddl/preview ─────────────────────────────────────────────────────────

pub async fn ddl_preview(
    State(auth): State<AuthState>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let req: DdlRequest = match parse(body) {
        Ok(r)  => r,
        Err(e) => return e,
    };
    let session = match connect_session(&auth, &id).await {
        Ok(s)  => s,
        Err(e) => return api_error(StatusCode::BAD_REQUEST, e),
    };
    let client = &session.client;

    let plan = match plan(client, &req.operations, req.version.as_deref()).await {
        Ok(p)  => p,
        Err(f) => return f.into_response(),
    };
    // Los errores de validación son una respuesta normal: la UI los enseña junto al formulario
    if !plan.errors.is_empty() {
        return (StatusCode::OK, Json(json!({
            "statements": [],
            "sql":        null,
            "sql_hash":   null,
            "errors":     plan.errors,
            "read_only":  session.read_only,
        })));
    }
    let sql  = script(&plan.statements);
    let hash = match sql_hash(client, &sql).await {
        Ok(h)  => h,
        Err(e) => return pg_error_response(&e),
    };
    (StatusCode::OK, Json(json!({
        "statements": plan.statements,
        "sql":        sql,
        "sql_hash":   hash,
        "errors":     [],
        "read_only":  session.read_only,
    })))
}

// ── POST /ddl/check ───────────────────────────────────────────────────────────

pub async fn ddl_check(
    State(auth): State<AuthState>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let check: DataCheck = match parse(body) {
        Ok(c)  => c,
        Err(e) => return e,
    };
    let session = match connect_session(&auth, &id).await {
        Ok(s)  => s,
        Err(e) => return api_error(StatusCode::BAD_REQUEST, e),
    };
    // Timeout corto propio, pero nunca mayor que el de la conexión guardada
    let timeout_ms = match session.query_timeout {
        t if t > 0 => CHECK_TIMEOUT_MS.min((t as u64 * 1000).min(u32::MAX as u64) as u32),
        _          => CHECK_TIMEOUT_MS,
    };
    let mut client = session.client;
    // Si se abandona la petición, la comprobación se cancela en el servidor
    let mut guard = match RunningGuard::start(&auth, &id, &client, None).await {
        Ok(g)  => g,
        Err(e) => return api_error(StatusCode::BAD_REQUEST, e),
    };
    let result = run_check(&mut client, &check, timeout_ms).await;
    guard.finish();

    match result {
        Ok(r) => (StatusCode::OK, Json(serde_json::to_value(r).unwrap_or(Value::Null))),
        Err(CheckError::Invalid(m)) => api_error(StatusCode::BAD_REQUEST, m),
        Err(CheckError::Db(e)) => {
            let mut body = pg_error_json(&e);
            if sqlstate(&e) == Some("57014") {
                let secs = timeout_ms as f64 / 1000.0;
                body["error"] = json!(format!(
                    "The check took longer than {secs} s and was stopped. The table may be too large to check now."
                ));
            }
            (StatusCode::BAD_REQUEST, Json(body))
        }
    }
}

// ── POST /ddl/apply ───────────────────────────────────────────────────────────

pub async fn ddl_apply(
    State(auth): State<AuthState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let req: DdlRequest = match parse(body) {
        Ok(r)  => r,
        Err(e) => return e,
    };
    let Some(expected_hash) = req.sql_hash.clone() else {
        return api_error(StatusCode::BAD_REQUEST, "sql_hash is required: preview the changes first.");
    };
    let session = match connect_session(&auth, &id).await {
        Ok(s)  => s,
        Err(e) => return api_error(StatusCode::BAD_REQUEST, e),
    };
    if session.read_only {
        return (StatusCode::FORBIDDEN, Json(json!({ "error": READ_ONLY_MESSAGE, "code": "read_only" })));
    }
    let query_timeout = session.query_timeout;
    let mut client    = session.client;

    let mut guard = match RunningGuard::start(&auth, &id, &client, req.query_id.clone()).await {
        Ok(g)  => g,
        Err(e) => return api_error(StatusCode::BAD_REQUEST, e),
    };
    let started = std::time::Instant::now();
    let user_id = auth.request_user_id(&headers).await;

    let tx = match client.transaction().await {
        Ok(t)  => t,
        Err(e) => { guard.finish(); return pg_error_response(&e) }
    };
    // SET LOCAL: se deshace con la transacción y no queda puesto en la sesión
    let mut settings = format!("SET LOCAL lock_timeout = '{LOCK_TIMEOUT}'");
    if query_timeout > 0 {
        settings.push_str(&format!("; SET LOCAL statement_timeout = '{query_timeout}s'"));
    }
    if let Err(e) = tx.batch_execute(&settings).await {
        guard.finish();
        return pg_error_response(&e);
    }

    // Se regenera dentro de la transacción: la versión y el DDL se calculan sobre lo mismo que
    // se va a alterar
    let plan = match plan(&tx, &req.operations, req.version.as_deref()).await {
        Ok(p)  => p,
        Err(f) => { guard.finish(); return f.into_response() }
    };
    if !plan.errors.is_empty() {
        guard.finish();
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": plan.errors.join("\n"), "errors": plan.errors })));
    }
    let sql = script(&plan.statements);
    match sql_hash(&tx, &sql).await {
        Ok(h) if h == expected_hash => {}
        Ok(h) => {
            guard.finish();
            return (StatusCode::CONFLICT, Json(json!({ "error": HASH_MESSAGE, "code": "sql_hash_mismatch", "sql_hash": h })));
        }
        Err(e) => { guard.finish(); return pg_error_response(&e) }
    }

    // Sentencia a sentencia para poder decir cuál falló; si una falla, rollback de todo
    let mut failure: Option<(Option<usize>, tokio_postgres::Error)> = None;
    for (i, st) in plan.statements.iter().enumerate() {
        if let Err(e) = tx.batch_execute(&st.sql).await {
            failure = Some((Some(i), e));
            break;
        }
    }
    let failure = match failure {
        Some(f) => { let _ = tx.rollback().await; Some(f) }
        // Un COMMIT que falla (constraints diferidas) ya ha deshecho todo
        None    => tx.commit().await.err().map(|e| (None, e)),
    };
    guard.finish();
    let duration_ms = started.elapsed().as_millis() as i64;

    if let Some((index, e)) = failure {
        let mut body = pg_error_json(&e);
        let pg_text  = body["error"].as_str().unwrap_or_default().to_string();
        let failed   = index.map(|i| &plan.statements[i]);
        let history_error = match index {
            Some(i) => format!("Statement {} failed: {pg_text}", i + 1),
            None    => format!("COMMIT failed: {pg_text}"),
        };
        super::history::record(&auth, user_id, id, sql, duration_ms, None, Some(history_error)).await;

        body["code"]             = json!("statement_failed");
        body["failed_statement"] = match (index, failed) {
            (Some(i), Some(st)) => json!({ "index": i, "sql": st.sql, "sentence": st.sentence }),
            _                   => Value::Null,
        };
        body["rolled_back"] = json!(true);
        return (StatusCode::BAD_REQUEST, Json(body));
    }

    super::history::record(&auth, user_id, id, sql.clone(), duration_ms, None, None).await;

    // Versión nueva de cada tabla creada o alterada, para que la UI no tenga que adivinar
    let mut tables = Vec::new();
    for op in &req.operations {
        let (schema, name) = match op {
            Operation::CreateTable(t) => (t.schema.clone(), t.name.clone()),
            Operation::AlterTable(a)  => (a.schema.clone(), a.changes.iter().rev().find_map(|c| match c {
                AlterChange::RenameTable { to } => Some(to.clone()),
                _                               => None,
            }).unwrap_or_else(|| a.table.clone())),
            Operation::CreateSchema { .. } => continue,
        };
        let version = table_version(&client, &schema, &name).await.ok().flatten();
        tables.push(json!({ "schema": schema, "name": name, "version": version }));
    }

    (StatusCode::OK, Json(json!({
        "ok":          true,
        "applied":     plan.statements.len(),
        "duration_ms": duration_ms,
        "sql":         sql,
        "tables":      tables,
    })))
}
