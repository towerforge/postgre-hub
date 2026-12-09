//! Errores de PostgreSQL convertidos en el JSON de la API.
//!
//! El Display de `tokio_postgres::Error` solo dice "db error": el mensaje real, el SQLSTATE, el
//! detalle y la pista viven en `as_db_error()`. Aquí se sacan todos y se añade una frase llana en
//! inglés para la UI. El campo `error` se mantiene (el frontend lo lee como `err.message`); el
//! resto son campos añadidos.

use axum::{http::StatusCode, Json};
use serde_json::{json, Value};

/// Error de conexión o de protocolo con toda la cadena de causas: `to_string()` solo da una
/// línea genérica ("error connecting to server") y la causa real ("password authentication
/// failed") está en `source()`.
pub(crate) fn pg_err(e: tokio_postgres::Error) -> String {
    error_chain(&e)
}

fn error_chain(e: &tokio_postgres::Error) -> String {
    let mut msg = e.to_string();
    let mut src: &dyn std::error::Error = e;
    while let Some(cause) = src.source() {
        msg.push_str(": ");
        msg.push_str(&cause.to_string());
        src = cause;
    }
    msg
}

/// Frase llana para un SQLSTATE. Las clases genéricas van al final para que ganen los códigos
/// concretos.
pub(crate) fn plain_message(sqlstate: Option<&str>) -> &'static str {
    let Some(code) = sqlstate else {
        return "Could not talk to the database: the connection failed or was closed.";
    };
    match code {
        "57014" => "The operation took too long and was stopped.",
        "55P03" => "The table is being used by another session right now. Try again in a moment.",
        "40P01" => "Another session was changing the same data at the same time. Try again.",
        "42501" => "You don't have permission to do this.",
        "25006" => "This connection is read-only.",
        "42P06" => "A schema with that name already exists.",
        "42P07" => "A table or index with that name already exists.",
        "42701" => "A column with that name already exists.",
        "42710" => "Something with that name already exists.",
        "42P16" => "The table already has a key.",
        "3F000" => "The schema does not exist.",
        "42P01" => "The table does not exist.",
        "42703" => "The column does not exist.",
        "42704" => "PostgreSQL does not know that type or object.",
        "42804" => "The types do not match.",
        "42830" => "A link must point to the key of the other table.",
        "2BP01" => "Other objects depend on this, so it cannot be removed.",
        "23505" => "Some rows have the same value, so it cannot be made unique.",
        "23502" => "Some rows have no value here, so it cannot be made required.",
        "23503" => "Some rows link to rows that do not exist.",
        "22P02" | "22007" | "22008" => "A value does not have the right format for its type.",
        "22003" => "A value is too large for its type.",
        "22001" => "A value is too long for its type.",
        _ if code.starts_with("08") => "The connection to the database failed.",
        _ if code.starts_with("28") => "The database rejected the credentials.",
        _ if code.starts_with("53") => "The database server ran out of resources.",
        _ if code.starts_with("42") => "PostgreSQL rejected the statement.",
        _ if code.starts_with("23") => "The existing data does not allow this change.",
        _ if code.starts_with("22") => "A value is not valid for its type.",
        _ => "PostgreSQL returned an error.",
    }
}

/// `{error, sqlstate, message, detail, hint, plain}`. `error` es el mensaje de PostgreSQL con
/// el detalle y la pista en líneas aparte (lo mismo que ya enseñaba la pestaña SQL); `message` es
/// solo el mensaje, sin adornos.
pub(crate) fn pg_error_json(e: &tokio_postgres::Error) -> Value {
    match e.as_db_error() {
        Some(db) => {
            let mut error = db.message().to_string();
            if let Some(d) = db.detail() { error.push_str(&format!("\nDetail: {d}")); }
            if let Some(h) = db.hint()   { error.push_str(&format!("\nHint: {h}")); }
            let code = db.code().code();
            json!({
                "error":    error,
                "sqlstate": code,
                "message":  db.message(),
                "detail":   db.detail(),
                "hint":     db.hint(),
                "plain":    plain_message(Some(code)),
            })
        }
        None => {
            // Sin respuesta del servidor (conexión caída, timeout de red): no hay SQLSTATE
            let msg = error_chain(e);
            json!({
                "error":    msg,
                "sqlstate": e.code().map(|c| c.code()),
                "message":  msg,
                "detail":   null,
                "hint":     null,
                "plain":    plain_message(e.code().map(|c| c.code())),
            })
        }
    }
}

/// Respuesta de error de un handler: 400 con el JSON de `pg_error_json`
pub(crate) fn pg_error_response(e: &tokio_postgres::Error) -> (StatusCode, Json<Value>) {
    (StatusCode::BAD_REQUEST, Json(pg_error_json(e)))
}

/// SQLSTATE de un error, si PostgreSQL lo devolvió
pub(crate) fn sqlstate(e: &tokio_postgres::Error) -> Option<&str> {
    e.code().map(|c| c.code())
}
