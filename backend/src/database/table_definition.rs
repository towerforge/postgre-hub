//! SQL de catálogo del diseñador de tablas (docs/table-designer.md, fases 1 y 2).
//!
//! Aquí no hay handlers: son funciones que reciben un cliente de tokio-postgres y devuelven
//! structs serializables. Los endpoints (`/definition`, `/ddl/check`...) los monta el backend.
//!
//! - Las consultas de catálogo reciben schema y tabla siempre por parámetro ($1/$2).
//! - Las comprobaciones de datos ("Check now") tienen que nombrar columnas y tablas en el SQL:
//!   van con `quote_ident`, dentro de una transacción de solo lectura con timeout corto.
//! - Todo funciona en PostgreSQL 12+: `attgenerated` y `conparentid` existen desde la 12/11 y
//!   `sha256()` desde la 11.

use serde::{Deserialize, Serialize};
use tokio_postgres::{Client, GenericClient};

use crate::database::quote_ident;

// Schemas internos que no se ofrecen en el selector (el _ de LIKE es comodín: se escapa)
const SYSTEM_SCHEMAS: &str =
    "n.nspname NOT IN ('pg_catalog','information_schema','pg_toast') AND n.nspname NOT LIKE 'pg\\_%'";

/// Huella de la definición de la tabla `c` (pg_class) del schema `n` (pg_namespace).
///
/// Se calcula solo con datos crudos del catálogo (OIDs, attnum, árboles `pg_node_tree`), nunca
/// con `pg_get_expr`/`pg_get_constraintdef`/`pg_get_indexdef`: esos deparsean según el
/// search_path de la sesión y la misma tabla daría huellas distintas en dos conexiones.
/// `ROW(...)::text` conserva la posición de los NULL (concat_ws los saltaría y dos definiciones
/// distintas podrían dar el mismo texto). sha256 en vez de md5: md5 falla con FIPS activo.
const VERSION_EXPR: &str = "encode(sha256(convert_to(ROW(
    n.nspname, c.relname, c.relkind,
    (SELECT string_agg(ROW(a.attnum, a.attname, a.atttypid, a.atttypmod, a.attnotnull,
                           a.attidentity, a.attgenerated, a.attcollation, d.adbin::text)::text,
                       E'\\n' ORDER BY a.attnum)
       FROM pg_attribute a
       LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped),
    (SELECT string_agg(ROW(con.conname, con.contype, con.conrelid = c.oid, cn.nspname, cc.relname,
                           con.conkey, con.confrelid, con.confkey, con.confdeltype, con.confupdtype,
                           con.confmatchtype, con.condeferrable, con.condeferred, con.convalidated,
                           con.conindid, con.conbin::text)::text,
                       E'\\n' ORDER BY con.conname, con.oid)
       FROM pg_constraint con
       JOIN pg_class cc     ON cc.oid = con.conrelid
       JOIN pg_namespace cn ON cn.oid = cc.relnamespace
      WHERE con.conrelid = c.oid OR (con.confrelid = c.oid AND con.contype = 'f')),
    (SELECT string_agg(ROW(ic.relname, ic.relam, i.indisunique, i.indisprimary, i.indisvalid,
                           i.indnkeyatts, i.indkey::text, i.indclass::text, i.indoption::text,
                           i.indcollation::text, i.indexprs::text, i.indpred::text)::text,
                       E'\\n' ORDER BY ic.relname)
       FROM pg_index i
       JOIN pg_class ic ON ic.oid = i.indexrelid
      WHERE i.indrelid = c.oid)
)::text, 'UTF8')), 'hex')";

// ── Tipos de respuesta ────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub struct TableDefinition {
    pub schema:         String,
    pub name:           String,
    /// "table" o "partitioned_table"
    pub kind:           &'static str,
    /// Huella de la definición: ver `table_version`
    pub version:        String,
    /// `pg_class.reltuples`. None si nunca se ha analizado (PG14+ guarda -1). En 12/13 una tabla
    /// sin analizar da 0 aunque tenga filas: para saber si hay filas usa `DataCheck::HasRows`.
    pub estimated_rows: Option<i64>,
    pub columns:        Vec<ColumnDef>,
    pub primary_key:    Option<PrimaryKeyDef>,
    pub foreign_keys:   Vec<ForeignKeyDef>,
    /// FK de otras tablas (o de esta misma) que apuntan a esta
    pub referenced_by:  Vec<IncomingForeignKey>,
    pub indexes:        Vec<IndexDef>,
    pub privileges:     TablePrivileges,
}

#[derive(Debug, Clone, Serialize)]
pub struct ColumnDef {
    pub position:    i16,
    pub name:        String,
    /// format_type: "numeric(10,2)", "character varying(20)", "text[]"...
    pub data_type:   String,
    /// pg_type.typname del tipo declarado ("int8", "_text", o el nombre del dominio)
    pub type_name:   String,
    pub type_schema: String,
    /// typname tras resolver un nivel de dominio: sirve para comparar tipos de una FK
    pub base_type:   String,
    pub is_array:    bool,
    /// Uno de los tipos simples de la UI ("text", "number", "decimal", "yes_no", "date_time",
    /// "date", "unique_id", "json") solo si el tipo es exactamente el que hay detrás de esa
    /// etiqueta y sin modificadores. Cualquier otro (int4, numeric(10,2), varchar, dominios,
    /// arrays) es None: "Other types…" con `data_type`.
    pub simple_type: Option<&'static str>,
    pub nullable:    bool,
    /// Expresión del DEFAULT tal como la deparsea PostgreSQL. Para columnas generadas es la
    /// expresión de GENERATED ALWAYS AS.
    pub default:     Option<String>,
    /// "always" o "by_default" si es GENERATED ... AS IDENTITY
    pub identity:    Option<&'static str>,
    /// GENERATED ALWAYS AS (...) STORED
    pub generated:   bool,
    /// serial/bigserial: DEFAULT nextval() de una secuencia que pertenece a la columna
    pub serial:      bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct PrimaryKeyDef {
    pub name:    String,
    /// En el orden de la constraint, no en el de la tabla
    pub columns: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ForeignKeyDef {
    pub name:        String,
    pub columns:     Vec<String>,
    pub ref_schema:  String,
    pub ref_table:   String,
    pub ref_columns: Vec<String>,
    /// "no_action", "restrict", "cascade", "set_null" o "set_default"
    pub on_delete:   &'static str,
    pub on_update:   &'static str,
    /// false si se creó con NOT VALID y no se ha validado
    pub validated:   bool,
    /// Clonada de la tabla padre en una partición: no se puede borrar desde aquí
    pub inherited:   bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct IncomingForeignKey {
    pub name:         String,
    pub from_schema:  String,
    pub from_table:   String,
    pub from_columns: Vec<String>,
    /// Columnas de esta tabla a las que apunta
    pub columns:      Vec<String>,
    pub on_delete:    &'static str,
}

#[derive(Debug, Clone, Serialize)]
pub struct IndexDef {
    pub name:            String,
    /// Columnas clave en orden (sin las de INCLUDE). Las expresiones van deparseadas.
    pub columns:         Vec<String>,
    pub unique:          bool,
    pub primary:         bool,
    /// Constraint que lo creó y que lo posee (se borra con DROP CONSTRAINT, no DROP INDEX)
    pub constraint:      Option<String>,
    /// "primary_key", "unique" o "exclusion"
    pub constraint_type: Option<&'static str>,
    /// FK salientes cuyas columnas son las primeras del índice (en cualquier orden)
    pub foreign_keys:    Vec<String>,
    /// "key" (PK), "unique" (UNIQUE constraint) o "relationship" (respalda una FK). La UI los
    /// pinta en gris y sin ×.
    pub automatic:       Option<&'static str>,
    /// Método distinto de btree, WHERE, expresiones, DESC/NULLS o INCLUDE: fuera de la primera
    /// versión, la UI lo enseña solo en lectura con `definition`.
    pub advanced:        bool,
    pub method:          String,
    /// false si un CREATE INDEX CONCURRENTLY falló a medias
    pub valid:           bool,
    /// pg_get_indexdef, solo para enseñarlo
    pub definition:      String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TablePrivileges {
    /// ALTER TABLE, CREATE INDEX sobre la tabla y renombrar exigen ser el dueño (o miembro del
    /// rol dueño, o superusuario). No hay un privilegio GRANT que lo sustituya.
    pub can_alter:     bool,
    pub select:        bool,
    pub insert:        bool,
    pub update:        bool,
    pub delete:        bool,
    /// Necesario en la tabla destino para crear una FK hacia ella
    pub references:    bool,
    pub schema_usage:  bool,
    pub schema_create: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct KeyColumn {
    pub name:      String,
    pub data_type: String,
    pub base_type: String,
}

/// Una fila del selector "links to [tabla]"
#[derive(Debug, Clone, Serialize)]
pub struct TableWithKey {
    pub schema:        String,
    pub name:          String,
    /// Nombre de la constraint PK; None si la tabla no tiene PK (no puede ser destino)
    pub primary_key:   Option<String>,
    /// Columnas de la PK en orden, vacío si no tiene
    pub key_columns:   Vec<KeyColumn>,
    /// REFERENCES sobre la tabla: sin él la FK fallaría
    pub can_reference: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct CreatePrivileges {
    /// CREATE en la base de datos actual: permite CREATE SCHEMA
    pub create_schema:    bool,
    /// CREATE en el schema pedido; None si el schema no existe
    pub create_in_schema: Option<bool>,
}

// ── Mapeos de códigos del catálogo ────────────────────────────────────────────

fn fk_action(code: &str) -> &'static str {
    match code {
        "r" => "restrict",
        "c" => "cascade",
        "n" => "set_null",
        "d" => "set_default",
        _   => "no_action",
    }
}

/// Tipos que la UI muestra con nombre llano (§3: Text, Number, Decimal...). Solo coincidencias
/// exactas: enseñar un int4 o un varchar(50) como "Number"/"Text" ocultaría el tipo real.
fn simple_type(type_name: &str, typmod: i32) -> Option<&'static str> {
    if typmod != -1 { return None; }
    match type_name {
        "text"        => Some("text"),
        "int8"        => Some("number"),
        "numeric"     => Some("decimal"),
        "bool"        => Some("yes_no"),
        "timestamptz" => Some("date_time"),
        "date"        => Some("date"),
        "uuid"        => Some("unique_id"),
        "jsonb"       => Some("json"),
        _             => None,
    }
}

// ── Existencia y permisos ─────────────────────────────────────────────────────

pub async fn schema_exists<C: GenericClient>(client: &C, schema: &str) -> Result<bool, tokio_postgres::Error> {
    let row = client
        .query_one("SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = $1)", &[&schema])
        .await?;
    Ok(row.get(0))
}

/// Qué ocupa ya el nombre `name` en `schema`, o None si está libre. Tablas, vistas, secuencias,
/// índices y tipos compuestos comparten espacio de nombres en pg_class, así que un CREATE TABLE
/// choca con cualquiera de ellos: "table", "partitioned_table", "view", "materialized_view",
/// "sequence", "index", "foreign_table", "composite_type".
pub async fn table_exists<C: GenericClient>(
    client: &C,
    schema: &str,
    name:   &str,
) -> Result<Option<&'static str>, tokio_postgres::Error> {
    let row = client
        .query_opt(
            "SELECT c.relkind::text
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = $1 AND c.relname = $2",
            &[&schema, &name],
        )
        .await?;
    Ok(row.map(|r| match r.get::<_, String>(0).as_str() {
        "r" => "table",
        "p" => "partitioned_table",
        "v" => "view",
        "m" => "materialized_view",
        "S" => "sequence",
        "i" | "I" => "index",
        "f" => "foreign_table",
        "c" => "composite_type",
        _   => "relation",
    }))
}

/// Permisos para CREATE SCHEMA y para crear tablas en `schema`
pub async fn create_privileges<C: GenericClient>(
    client: &C,
    schema: Option<&str>,
) -> Result<CreatePrivileges, tokio_postgres::Error> {
    let row = client
        .query_one(
            "SELECT has_database_privilege(current_database(), 'CREATE'),
                    (SELECT has_schema_privilege(n.oid, 'CREATE')
                       FROM pg_namespace n WHERE n.nspname = $1)",
            &[&schema],
        )
        .await?;
    Ok(CreatePrivileges { create_schema: row.get(0), create_in_schema: row.get(1) })
}

// ── Definición de una tabla ───────────────────────────────────────────────────

/// Huella determinista de la definición de `schema.table` (tablas y particionadas), o None si
/// no existe. Cambia con cualquier ALTER que afecte a columnas, defaults, constraints propias,
/// FK entrantes o índices; no cambia con ANALYZE, VACUUM, datos ni comentarios.
/// Pensada para el 409 de `/ddl/apply`: recalcúlala dentro de la transacción del apply.
pub async fn table_version<C: GenericClient>(
    client: &C,
    schema: &str,
    table:  &str,
) -> Result<Option<String>, tokio_postgres::Error> {
    let sql = format!(
        "SELECT {VERSION_EXPR}
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'p')"
    );
    Ok(client.query_opt(&sql, &[&schema, &table]).await?.map(|r| r.get(0)))
}

/// Todo lo que necesita la pantalla para editar `schema.table`. None si no existe o no es una
/// tabla (las vistas no se editan). La versión se calcula en la primera consulta, antes de leer
/// el resto: si alguien altera la tabla entre medias, la versión devuelta es la antigua y el
/// apply dará 409, que es el lado seguro.
pub async fn table_definition<C: GenericClient>(
    client: &C,
    schema: &str,
    table:  &str,
) -> Result<Option<TableDefinition>, tokio_postgres::Error> {
    let meta_sql = format!(
        "SELECT c.oid, c.relkind::text, c.reltuples::float8,
                {VERSION_EXPR},
                pg_has_role(c.relowner, 'USAGE'),
                has_table_privilege(c.oid, 'SELECT'),
                has_table_privilege(c.oid, 'INSERT'),
                has_table_privilege(c.oid, 'UPDATE'),
                has_table_privilege(c.oid, 'DELETE'),
                has_table_privilege(c.oid, 'REFERENCES'),
                has_schema_privilege(n.oid, 'USAGE'),
                has_schema_privilege(n.oid, 'CREATE')
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'p')"
    );
    let Some(meta) = client.query_opt(&meta_sql, &[&schema, &table]).await? else {
        return Ok(None);
    };
    let oid: u32 = meta.get(0);
    let reltuples: f64 = meta.get(2);

    // Columnas. El serial se reconoce por la dependencia 'a' (OWNED BY) de una secuencia con la
    // columna; las identity tienen la suya con deptype 'i' y se distinguen por attidentity.
    let col_rows = client
        .query(
            "SELECT a.attnum, a.attname::text, format_type(a.atttypid, a.atttypmod),
                    t.typname::text, tn.nspname::text,
                    COALESCE(bt.typname, t.typname)::text,
                    COALESCE(bt.typcategory, t.typcategory) = 'A',
                    a.atttypmod, NOT a.attnotnull,
                    pg_get_expr(d.adbin, d.adrelid),
                    a.attidentity::text, a.attgenerated::text,
                    EXISTS (SELECT 1
                            FROM pg_depend dep
                            JOIN pg_class s ON s.oid = dep.objid AND s.relkind = 'S'
                            WHERE dep.classid    = 'pg_class'::regclass
                              AND dep.refclassid = 'pg_class'::regclass
                              AND dep.refobjid   = a.attrelid
                              AND dep.refobjsubid = a.attnum
                              AND dep.deptype    = 'a')
             FROM pg_attribute a
             JOIN pg_type t       ON t.oid  = a.atttypid
             JOIN pg_namespace tn ON tn.oid = t.typnamespace
             LEFT JOIN pg_type bt    ON t.typtype = 'd' AND bt.oid = t.typbasetype
             LEFT JOIN pg_attrdef d  ON d.adrelid = a.attrelid AND d.adnum = a.attnum
             WHERE a.attrelid = $1 AND a.attnum > 0 AND NOT a.attisdropped
             ORDER BY a.attnum",
            &[&oid],
        )
        .await?;
    let columns = col_rows.iter().map(|r| {
        let type_name: String = r.get(3);
        let typmod: i32       = r.get(7);
        let default: Option<String> = r.get(9);
        let identity = match r.get::<_, String>(10).as_str() {
            "a" => Some("always"),
            "d" => Some("by_default"),
            _   => None,
        };
        ColumnDef {
            position:    r.get(0),
            name:        r.get(1),
            data_type:   r.get(2),
            simple_type: simple_type(&type_name, typmod),
            type_name,
            type_schema: r.get(4),
            base_type:   r.get(5),
            is_array:    r.get(6),
            nullable:    r.get(8),
            serial:      identity.is_none() && default.is_some() && r.get::<_, bool>(12),
            generated:   r.get::<_, String>(11) == "s",
            default,
            identity,
        }
    }).collect();

    // PK y FK salientes. Las columnas salen en el orden de la constraint (WITH ORDINALITY).
    let con_rows = client
        .query(
            "SELECT con.conname::text, con.contype::text,
                    ARRAY(SELECT a.attname::text
                          FROM unnest(con.conkey) WITH ORDINALITY k(num, ord)
                          JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.num
                          ORDER BY k.ord),
                    fn.nspname::text, fc.relname::text,
                    ARRAY(SELECT a.attname::text
                          FROM unnest(con.confkey) WITH ORDINALITY k(num, ord)
                          JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.num
                          ORDER BY k.ord),
                    con.confdeltype::text, con.confupdtype::text,
                    con.convalidated, con.conparentid <> 0
             FROM pg_constraint con
             LEFT JOIN pg_class fc     ON fc.oid = con.confrelid
             LEFT JOIN pg_namespace fn ON fn.oid = fc.relnamespace
             WHERE con.conrelid = $1 AND con.contype IN ('p', 'f')
             ORDER BY con.conname",
            &[&oid],
        )
        .await?;
    let mut primary_key  = None;
    let mut foreign_keys = Vec::new();
    for r in &con_rows {
        if r.get::<_, String>(1) == "p" {
            primary_key = Some(PrimaryKeyDef { name: r.get(0), columns: r.get(2) });
        } else {
            foreign_keys.push(ForeignKeyDef {
                name:        r.get(0),
                columns:     r.get(2),
                ref_schema:  r.get(3),
                ref_table:   r.get(4),
                ref_columns: r.get(5),
                on_delete:   fk_action(&r.get::<_, String>(6)),
                on_update:   fk_action(&r.get::<_, String>(7)),
                validated:   r.get(8),
                inherited:   r.get(9),
            });
        }
    }

    // FK entrantes. conparentid = 0 quita los clones que PostgreSQL crea por cada partición
    // (de la tabla origen o de esta): saldría la misma relación repetida.
    let in_rows = client
        .query(
            "SELECT con.conname::text, n.nspname::text, c.relname::text,
                    ARRAY(SELECT a.attname::text
                          FROM unnest(con.conkey) WITH ORDINALITY k(num, ord)
                          JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.num
                          ORDER BY k.ord),
                    ARRAY(SELECT a.attname::text
                          FROM unnest(con.confkey) WITH ORDINALITY k(num, ord)
                          JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.num
                          ORDER BY k.ord),
                    con.confdeltype::text
             FROM pg_constraint con
             JOIN pg_class c     ON c.oid = con.conrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE con.confrelid = $1 AND con.contype = 'f' AND con.conparentid = 0
             ORDER BY n.nspname, c.relname, con.conname",
            &[&oid],
        )
        .await?;
    let referenced_by = in_rows.iter().map(|r| IncomingForeignKey {
        name:         r.get(0),
        from_schema:  r.get(1),
        from_table:   r.get(2),
        from_columns: r.get(3),
        columns:      r.get(4),
        on_delete:    fk_action(&r.get::<_, String>(5)),
    }).collect();

    // Índices. indkey/indoption son int2vector: se pasan a int2[] para unnest. Solo cuentan las
    // indnkeyatts primeras (el resto son INCLUDE). Un índice "respalda" una FK si sus primeras
    // N columnas son, como conjunto, las N de la FK y no es parcial: entonces sirve para buscar
    // las filas hijas al borrar en la tabla padre.
    let idx_rows = client
        .query(
            "SELECT ic.relname::text, i.indisunique, i.indisprimary, i.indisvalid, am.amname::text,
                    pg_get_indexdef(i.indexrelid),
                    ARRAY(SELECT CASE WHEN k.num <> 0 THEN a.attname::text
                                      ELSE pg_get_indexdef(i.indexrelid, k.ord::int, true) END
                          FROM unnest(i.indkey::int2[]) WITH ORDINALITY k(num, ord)
                          LEFT JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.num
                          WHERE k.ord <= i.indnkeyatts
                          ORDER BY k.ord),
                    (i.indpred IS NOT NULL OR i.indexprs IS NOT NULL OR am.amname <> 'btree'
                     OR i.indnatts > i.indnkeyatts
                     OR EXISTS (SELECT 1 FROM unnest(i.indoption::int2[]) o WHERE o <> 0)),
                    con.conname::text, con.contype::text,
                    ARRAY(SELECT f.conname::text
                          FROM pg_constraint f
                          WHERE f.conrelid = i.indrelid AND f.contype = 'f'
                            AND i.indpred IS NULL
                            AND cardinality(f.conkey) <= i.indnkeyatts
                            AND (SELECT array_agg(k.num ORDER BY k.num)
                                   FROM unnest(i.indkey::int2[]) WITH ORDINALITY k(num, ord)
                                  WHERE k.ord <= cardinality(f.conkey))
                              = (SELECT array_agg(x ORDER BY x) FROM unnest(f.conkey) x)
                          ORDER BY f.conname)
             FROM pg_index i
             JOIN pg_class ic ON ic.oid = i.indexrelid
             JOIN pg_am am    ON am.oid = ic.relam
             LEFT JOIN pg_constraint con
                    ON con.conindid = i.indexrelid AND con.conrelid = i.indrelid
                   AND con.contype IN ('p', 'u', 'x')
             WHERE i.indrelid = $1
             ORDER BY i.indisprimary DESC, ic.relname",
            &[&oid],
        )
        .await?;
    let indexes = idx_rows.iter().map(|r| {
        let primary: bool = r.get(2);
        let constraint_type = r.get::<_, Option<String>>(9).map(|t| match t.as_str() {
            "p" => "primary_key",
            "u" => "unique",
            _   => "exclusion",
        });
        let foreign_keys: Vec<String> = r.get(10);
        let automatic = if primary || constraint_type == Some("primary_key") {
            Some("key")
        } else if constraint_type.is_some() {
            Some("unique")
        } else if !foreign_keys.is_empty() {
            Some("relationship")
        } else {
            None
        };
        IndexDef {
            name:       r.get(0),
            unique:     r.get(1),
            primary,
            valid:      r.get(3),
            method:     r.get(4),
            definition: r.get(5),
            columns:    r.get(6),
            advanced:   r.get(7),
            constraint: r.get(8),
            constraint_type,
            foreign_keys,
            automatic,
        }
    }).collect();

    Ok(Some(TableDefinition {
        schema:         schema.to_string(),
        name:           table.to_string(),
        kind:           if meta.get::<_, String>(1) == "p" { "partitioned_table" } else { "table" },
        version:        meta.get(3),
        estimated_rows: (reltuples >= 0.0).then_some(reltuples as i64),
        columns,
        primary_key,
        foreign_keys,
        referenced_by,
        indexes,
        privileges: TablePrivileges {
            can_alter:     meta.get(4),
            select:        meta.get(5),
            insert:        meta.get(6),
            update:        meta.get(7),
            delete:        meta.get(8),
            references:    meta.get(9),
            schema_usage:  meta.get(10),
            schema_create: meta.get(11),
        },
    }))
}

/// Tablas (y particionadas, sin las particiones hijas) de `schema`, o de todos los schemas de
/// usuario si es None, con las columnas de su PK. Las tablas sin PK salen con `primary_key`
/// None para que la UI pueda explicar por qué no se pueden elegir.
pub async fn list_tables_with_pk<C: GenericClient>(
    client: &C,
    schema: Option<&str>,
) -> Result<Vec<TableWithKey>, tokio_postgres::Error> {
    let sql = format!(
        "SELECT n.nspname::text, c.relname::text, pk.conname::text,
                COALESCE(ARRAY(SELECT a.attname::text
                               FROM unnest(pk.conkey) WITH ORDINALITY k(num, ord)
                               JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.num
                               ORDER BY k.ord), '{{}}'),
                COALESCE(ARRAY(SELECT format_type(a.atttypid, a.atttypmod)
                               FROM unnest(pk.conkey) WITH ORDINALITY k(num, ord)
                               JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.num
                               ORDER BY k.ord), '{{}}'),
                COALESCE(ARRAY(SELECT COALESCE(bt.typname, t.typname)::text
                               FROM unnest(pk.conkey) WITH ORDINALITY k(num, ord)
                               JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.num
                               JOIN pg_type t ON t.oid = a.atttypid
                               LEFT JOIN pg_type bt ON t.typtype = 'd' AND bt.oid = t.typbasetype
                               ORDER BY k.ord), '{{}}'),
                has_table_privilege(c.oid, 'REFERENCES')
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         LEFT JOIN pg_constraint pk ON pk.conrelid = c.oid AND pk.contype = 'p'
         WHERE c.relkind IN ('r', 'p')
           AND NOT c.relispartition
           AND {SYSTEM_SCHEMAS}
           AND ($1::text IS NULL OR n.nspname = $1)
         ORDER BY n.nspname, c.relname"
    );
    let rows = client.query(&sql, &[&schema]).await?;
    Ok(rows.iter().map(|r| {
        let names: Vec<String> = r.get(3);
        let types: Vec<String> = r.get(4);
        let bases: Vec<String> = r.get(5);
        TableWithKey {
            schema:        r.get(0),
            name:          r.get(1),
            primary_key:   r.get(2),
            key_columns:   names.into_iter().zip(types).zip(bases)
                .map(|((name, data_type), base_type)| KeyColumn { name, data_type, base_type })
                .collect(),
            can_reference: r.get(6),
        }
    }).collect())
}

// ── Comprobaciones de datos ("Check now", §5) ─────────────────────────────────

/// Timeout por defecto de una comprobación. Son consultas que recorren la tabla entera.
pub const CHECK_TIMEOUT_MS: u32 = 5_000;
/// Ejemplos máximos que devuelve una comprobación de duplicados o huérfanos
pub const CHECK_SAMPLE_LIMIT: i64 = 10;
/// Tope del recuento de nulos: a partir de aquí basta con decir "más de 10000"
pub const NULL_COUNT_CAP: i64 = 10_000;

/// Una comprobación pedida por la UI. Deserializa `{"kind": "nulls", ...}`.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DataCheck {
    /// ¿Se puede poner NOT NULL? Cuenta los nulos de `column`.
    Nulls      { schema: String, table: String, column: String },
    /// ¿Se puede crear un UNIQUE? Grupos de valores repetidos en `columns`. Las filas con algún
    /// NULL no cuentan: un índice UNIQUE trata cada NULL como distinto.
    Duplicates { schema: String, table: String, columns: Vec<String> },
    /// ¿Se puede crear la FK? Valores de `columns` que no existen en `ref_columns` de la tabla
    /// destino. Las filas con algún NULL no cuentan (MATCH SIMPLE).
    Orphans    {
        schema:      String,
        table:       String,
        columns:     Vec<String>,
        ref_schema:  String,
        ref_table:   String,
        ref_columns: Vec<String>,
    },
    /// ¿Tiene filas? Para "Existing rows will get ..." al añadir una columna obligatoria.
    HasRows    { schema: String, table: String },
}

#[derive(Debug, Clone, Serialize)]
pub struct CheckSample {
    /// Valores de las columnas comprobadas, como texto
    pub values: Vec<Option<String>>,
    /// Filas que tienen esos valores
    pub rows:   i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct CheckResult {
    /// true si no hay nada que impida el cambio (para HasRows: la tabla está vacía)
    pub ok:      bool,
    /// Nulls: filas con NULL (hasta NULL_COUNT_CAP). Duplicates/Orphans: grupos de valores
    /// devueltos en `samples`. HasRows: 1 si hay filas, 0 si no.
    pub count:   i64,
    /// Hay más de lo que se ha contado o devuelto
    pub more:    bool,
    pub samples: Vec<CheckSample>,
}

#[derive(Debug)]
pub enum CheckError {
    /// Petición mal formada (sin columnas, listas de distinta longitud): un 400
    Invalid(String),
    /// Error de PostgreSQL. Un timeout llega con SQLSTATE 57014 (query_canceled).
    Db(tokio_postgres::Error),
}

impl From<tokio_postgres::Error> for CheckError {
    fn from(e: tokio_postgres::Error) -> Self { CheckError::Db(e) }
}

impl std::fmt::Display for CheckError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CheckError::Invalid(m) => f.write_str(m),
            CheckError::Db(e)      => write!(f, "{e}"),
        }
    }
}

fn qualified(schema: &str, table: &str) -> String {
    format!("{}.{}", quote_ident(schema), quote_ident(table))
}

/// SQL de una comprobación. Los identificadores van con quote_ident; los límites, por $1.
/// Separado de `run_check` para poder probar el texto sin base de datos.
fn check_sql(check: &DataCheck) -> Result<String, CheckError> {
    let non_empty = |cols: &[String]| {
        if cols.is_empty() || cols.iter().any(|c| c.is_empty()) {
            Err(CheckError::Invalid("at least one column is required".into()))
        } else {
            Ok(())
        }
    };
    let select_text = |alias: &str, cols: &[String]| {
        cols.iter().map(|c| format!("{alias}.{}::text", quote_ident(c))).collect::<Vec<_>>().join(", ")
    };
    let group_by = |alias: &str, cols: &[String]| {
        cols.iter().map(|c| format!("{alias}.{}", quote_ident(c))).collect::<Vec<_>>().join(", ")
    };
    let not_null = |alias: &str, cols: &[String]| {
        cols.iter().map(|c| format!("{alias}.{} IS NOT NULL", quote_ident(c))).collect::<Vec<_>>().join(" AND ")
    };

    Ok(match check {
        DataCheck::Nulls { schema, table, column } => {
            non_empty(std::slice::from_ref(column))?;
            // El LIMIT dentro corta el recorrido en cuanto hay suficientes nulos
            format!(
                "SELECT count(*) FROM (SELECT 1 FROM {} t WHERE t.{} IS NULL LIMIT $1) s",
                qualified(schema, table), quote_ident(column)
            )
        }
        DataCheck::Duplicates { schema, table, columns } => {
            non_empty(columns)?;
            // Se agrupa por la columna original (su igualdad), no por el texto
            format!(
                "SELECT {}, count(*) FROM {} t WHERE {} GROUP BY {} HAVING count(*) > 1 LIMIT $1",
                select_text("t", columns), qualified(schema, table),
                not_null("t", columns), group_by("t", columns)
            )
        }
        DataCheck::Orphans { schema, table, columns, ref_schema, ref_table, ref_columns } => {
            non_empty(columns)?;
            non_empty(ref_columns)?;
            if columns.len() != ref_columns.len() {
                return Err(CheckError::Invalid("columns and ref_columns must have the same length".into()));
            }
            let join = columns.iter().zip(ref_columns)
                .map(|(c, rc)| format!("r.{} = t.{}", quote_ident(rc), quote_ident(c)))
                .collect::<Vec<_>>()
                .join(" AND ");
            format!(
                "SELECT {}, count(*) FROM {} t WHERE {} \
                 AND NOT EXISTS (SELECT 1 FROM {} r WHERE {}) \
                 GROUP BY {} LIMIT $1",
                select_text("t", columns), qualified(schema, table), not_null("t", columns),
                qualified(ref_schema, ref_table), join, group_by("t", columns)
            )
        }
        DataCheck::HasRows { schema, table } => {
            format!("SELECT count(*) FROM (SELECT 1 FROM {} LIMIT $1) s", qualified(schema, table))
        }
    })
}

/// Ejecuta una comprobación en una transacción READ ONLY con `statement_timeout` local de
/// `timeout_ms` (usa CHECK_TIMEOUT_MS). La transacción se deshace siempre, así que el timeout
/// no se queda puesto en la conexión. Solo toma AccessShareLock; si la tabla está bloqueada por
/// un ALTER, la espera cuenta dentro del timeout.
pub async fn run_check(
    client:     &mut Client,
    check:      &DataCheck,
    timeout_ms: u32,
) -> Result<CheckResult, CheckError> {
    let sql = check_sql(check)?;
    // Se pide un elemento más del límite para saber si hay más
    let limit: i64 = match check {
        DataCheck::Nulls { .. }   => NULL_COUNT_CAP + 1,
        DataCheck::HasRows { .. } => 1,
        _                         => CHECK_SAMPLE_LIMIT + 1,
    };

    let tx = client.transaction().await?;
    tx.batch_execute("SET TRANSACTION READ ONLY").await?;
    tx.execute("SELECT set_config('statement_timeout', $1, true)", &[&format!("{timeout_ms}ms")]).await?;
    let rows = tx.query(&sql, &[&limit]).await?;
    tx.rollback().await?;

    Ok(match check {
        DataCheck::Nulls { .. } | DataCheck::HasRows { .. } => {
            let n: i64 = rows[0].get(0);
            let more = n >= limit && matches!(check, DataCheck::Nulls { .. });
            let count = if more { NULL_COUNT_CAP } else { n };
            CheckResult { ok: count == 0, count, more, samples: vec![] }
        }
        DataCheck::Duplicates { columns, .. } | DataCheck::Orphans { columns, .. } => {
            let more = rows.len() as i64 >= limit;
            let samples: Vec<CheckSample> = rows.iter()
                .take(CHECK_SAMPLE_LIMIT as usize)
                .map(|r| CheckSample {
                    values: (0..columns.len()).map(|i| r.get(i)).collect(),
                    rows:   r.get(columns.len()),
                })
                .collect();
            CheckResult { ok: samples.is_empty(), count: samples.len() as i64, more, samples }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simple_types_only_match_exact_types() {
        assert_eq!(simple_type("int8", -1), Some("number"));
        assert_eq!(simple_type("int4", -1), None);
        assert_eq!(simple_type("numeric", -1), Some("decimal"));
        assert_eq!(simple_type("numeric", 655366), None);
        assert_eq!(simple_type("_text", -1), None);
    }

    #[test]
    fn check_sql_quotes_identifiers() {
        let sql = check_sql(&DataCheck::Orphans {
            schema:      "Sales 2024".into(),
            table:       "Order \"Items\"".into(),
            columns:     vec!["a b".into(), "c".into()],
            ref_schema:  "public".into(),
            ref_table:   "x\"; DROP TABLE t;--".into(),
            ref_columns: vec!["id".into(), "Line".into()],
        }).unwrap();
        assert!(sql.contains("FROM \"Sales 2024\".\"Order \"\"Items\"\"\" t"), "{sql}");
        assert!(sql.contains("FROM \"public\".\"x\"\"; DROP TABLE t;--\" r"), "{sql}");
        assert!(sql.contains("r.\"id\" = t.\"a b\" AND r.\"Line\" = t.\"c\""), "{sql}");
    }

    #[test]
    fn check_sql_rejects_bad_requests() {
        let empty = DataCheck::Duplicates { schema: "s".into(), table: "t".into(), columns: vec![] };
        assert!(matches!(check_sql(&empty), Err(CheckError::Invalid(_))));
        let uneven = DataCheck::Orphans {
            schema: "s".into(), table: "t".into(), columns: vec!["a".into()],
            ref_schema: "s".into(), ref_table: "r".into(), ref_columns: vec!["a".into(), "b".into()],
        };
        assert!(matches!(check_sql(&uneven), Err(CheckError::Invalid(_))));
    }
}
