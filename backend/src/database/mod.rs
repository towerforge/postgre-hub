mod projects;
mod query;
mod dump;
mod tunnels;
mod history;
mod structure;
mod table_definition;
mod ddl;
mod designer;
mod pg_error;

/// Única función de quoting de identificadores para todo el SQL que se genera con format!:
/// comillas dobles y las internas duplicadas. Así cualquier nombre (espacios, mayúsculas, /, %,
/// comillas) llega intacto a PostgreSQL sin abrir la puerta a inyección.
pub(crate) fn quote_ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

pub use projects::{list_projects, create_project, get_project, update_project, delete_project};
pub use query::{test_connection, list_tables, list_types, list_sequences, list_routines, get_table_data, get_table_schema, run_query, build_changes, get_sessions, explain_query, cancel_query};
pub use dump::{list_schemas, export_dump, import_dump};
pub(crate) use dump::{ExportRequest, generate_dump};
pub use tunnels::{list_tunnels, create_tunnel, update_tunnel, delete_tunnel, test_tunnel};
pub use history::{list_history, clear_history, list_saved_queries, create_saved_query, update_saved_query, delete_saved_query};
pub use structure::get_structure;
pub use designer::{get_table_definition, list_link_targets, ddl_preview, ddl_check, ddl_apply};
pub use table_definition::{
    table_definition, table_version, list_tables_with_pk, schema_exists, table_exists, create_privileges, run_check,
    TableDefinition, ColumnDef, PrimaryKeyDef, ForeignKeyDef, IncomingForeignKey, IndexDef, TablePrivileges,
    TableWithKey, KeyColumn, CreatePrivileges, DataCheck, CheckResult, CheckSample, CheckError,
    CHECK_TIMEOUT_MS, CHECK_SAMPLE_LIMIT, NULL_COUNT_CAP,
};
pub use ddl::{
    generate_ddl, normalize_type, Operation, CreateTable, AlterTable, AlterChange, ColumnSpec, ColumnType, OnDelete,
    ForeignKeySpec, IndexSpec, Statement, Risk, DdlError, MAX_NAME_BYTES,
};
