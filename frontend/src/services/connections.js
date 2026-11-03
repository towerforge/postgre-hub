// Llamadas al dominio connections de la API (`/api/projects/*`): las
// conexiones PostgreSQL guardadas y todo lo que se hace con una abierta
// (consultas, estructura, historial, exportar e importar). En la API se llaman
// "projects" por historia; en la interfaz y en el código, "connections".
import { apiDelete, apiDownload, apiGet, apiPost, apiPut, apiUpload } from "./http";
import { apiDesktopSave, downloadBlob } from "./save-file";

// ── Conexiones ───────────────────────────────────────────────────────────────

/** Conexiones guardadas, las más recientes primero: `{ projects }`. */
export const apiListProjects = () => apiGet("/projects");

export const apiGetProject = (id) => apiGet(`/projects/${id}`);

export const apiCreateProject = (body) => apiPost("/projects", body);

/** Los secretos vacíos (contraseñas, claves) no sobrescriben los guardados. */
export const apiUpdateProject = (id, body) => apiPut(`/projects/${id}`, body);

export const apiDeleteProject = (id) => apiDelete(`/projects/${id}`);

/** Abre una conexión de prueba: `{ ok, version?, error? }`. */
export const apiTestConnection = (id) => apiPost(`/projects/${id}/test`);

// ── Esquema de la base de datos ──────────────────────────────────────────────

export const apiListTables = (id) => apiGet(`/projects/${id}/tables`);

// Los nombres de tabla y de schema pueden llevar espacios, "/", "%", "?" o "#":
// sin codificar romperían la ruta o la query string. El backend los decodifica.
const tableUrl = (id, table) => `/projects/${id}/tables/${encodeURIComponent(table)}`;

export const apiGetTableData = (id, table, schema = "public", limit = 100, offset = 0) =>
  apiGet(
    `${tableUrl(id, table)}?schema=${encodeURIComponent(schema)}&limit=${limit}&offset=${offset}`,
  );

export const apiGetTableSchema = (id, table, schema = "public") =>
  apiGet(`${tableUrl(id, table)}/schema?schema=${encodeURIComponent(schema)}`);

export const apiListTypes = (id) => apiGet(`/projects/${id}/types`);

export const apiListSequences = (id) => apiGet(`/projects/${id}/sequences`);

export const apiListRoutines = (id) => apiGet(`/projects/${id}/routines`);

/** Tablas con columnas, claves primarias y foráneas (autocompletado y diagrama ER). */
export const apiGetStructure = (id) => apiGet(`/projects/${id}/structure`);

/** Sesiones activas de la base de datos (`pg_stat_activity`). */
export const apiGetSessions = (id) => apiGet(`/projects/${id}/sessions`);

// ── Diseñador de tablas (DDL) ────────────────────────────────────────────────
// El navegador nunca envía SQL: manda una lista de operaciones (`create_schema`,
// `create_table`, `alter_table`) y el backend genera, valida y ejecuta el DDL.

/**
 * Definición completa de una tabla para el diseñador: columnas, clave, FK
 * salientes y entrantes, índices, `version`, permisos, `can_edit` y
 * `read_only_reason`.
 */
export const apiGetTableDefinition = (id, table, schema = "public") =>
  apiGet(`${tableUrl(id, table)}/definition?schema=${encodeURIComponent(schema)}`);

/**
 * Tablas a las que se puede enlazar (con su clave) y permisos de creación:
 * `{ tables: [{ schema, name, key_columns, can_reference }], privileges, read_only }`.
 */
export const apiListDdlTables = (id, schema) =>
  apiGet(`/projects/${id}/ddl/tables${schema ? `?schema=${encodeURIComponent(schema)}` : ""}`);

/**
 * SQL que generarían las operaciones, sin ejecutarlo: `{ statements, sql,
 * sql_hash, errors, read_only }`. Los errores de validación llegan en `errors`
 * con un 200; `version` (solo con un único alter_table) da 409 si la tabla cambió.
 */
export const apiPreviewDdl = (id, operations, version, signal) =>
  apiPost(`/projects/${id}/ddl/preview`, { operations, version }, signal);

/** Comprobación de datos a petición (nulos, duplicados, huérfanos, filas): `{ ok, count, more, samples }`. */
export const apiCheckDdl = (id, check) => apiPost(`/projects/${id}/ddl/check`, check);

/**
 * Aplica las operaciones en una transacción. `sqlHash` es el de la vista previa
 * revisada (409 si ya no coincide). Devuelve `{ ok, applied, duration_ms, sql,
 * tables }`; si una sentencia falla, el error trae `data.failed_statement`.
 */
export const apiApplyDdl = (id, { operations, sqlHash, version, queryId }) =>
  apiPost(`/projects/${id}/ddl/apply`, {
    operations,
    sql_hash: sqlHash,
    version,
    query_id: queryId,
  });

// ── Consultas ────────────────────────────────────────────────────────────────

/** Ejecuta SQL. `queryId` permite cancelarla después con `apiCancelQuery`. */
export const apiRunQuery = (id, sql, queryId, signal) =>
  apiPost(`/projects/${id}/query`, { sql, query_id: queryId }, signal);

/** Cancela en el servidor la consulta en curso con ese `queryId`. */
export const apiCancelQuery = (id, queryId) =>
  apiPost(`/projects/${id}/query/cancel`, { query_id: queryId });

/** Plan de ejecución en JSON (`EXPLAIN (FORMAT JSON)`). */
export const apiExplainQuery = (id, sql) => apiPost(`/projects/${id}/query/explain`, { sql });

/** Construye (sin ejecutar) el SQL de las ediciones de la rejilla: `{ sql }`. */
export const apiBuildChanges = (id, body) => apiPost(`/projects/${id}/build-changes`, body);

// ── Historial y consultas guardadas (por usuario) ────────────────────────────

export const apiListHistory = (id, limit = 100) => apiGet(`/projects/${id}/history?limit=${limit}`);

export const apiClearHistory = (id) => apiDelete(`/projects/${id}/history`);

export const apiListSavedQueries = (id) => apiGet(`/projects/${id}/saved-queries`);

export const apiCreateSavedQuery = (id, name, sql) =>
  apiPost(`/projects/${id}/saved-queries`, { name, sql });

export const apiUpdateSavedQuery = (id, queryId, name, sql) =>
  apiPut(`/projects/${id}/saved-queries/${queryId}`, { name, sql });

export const apiDeleteSavedQuery = (id, queryId) =>
  apiDelete(`/projects/${id}/saved-queries/${queryId}`);

// ── Exportar e importar SQL ──────────────────────────────────────────────────

/** Schemas de usuario con su recuento de objetos: `{ database, schemas }`. */
export const apiListSchemas = (id) => apiGet(`/projects/${id}/schemas`);

/** Genera el volcado `.sql`; devuelve `{ blob, filename }`. */
export const apiExportDump = (id, options) =>
  apiDownload(`/projects/${id}/export`, options, "dump.sql");

/**
 * Exporta el volcado SQL y lo guarda. En navegador lo descarga; en escritorio
 * el servidor lo regenera y lo escribe tras el diálogo nativo (modo `export`
 * de `/api/desktop/save`, con los mismos campos que `/export`). Devuelve
 * `{ saved, path?, filename?, size? }`; `saved: false` si se cancela el diálogo.
 */
export const saveExport = async (id, options, { desktop = false } = {}) => {
  if (desktop) {
    const r = await apiDesktopSave({ export: { project_id: id, ...options } });
    return { saved: r.saved === true, path: r.path };
  }
  const { blob, filename } = await apiExportDump(id, options);
  downloadBlob(blob, filename);
  return { saved: true, filename, size: blob.size };
};

/** Ejecuta un `.sql` en una sola transacción: `{ ok, statements }`. */
export const apiImportDump = (id, file) => apiUpload(`/projects/${id}/import`, file);
