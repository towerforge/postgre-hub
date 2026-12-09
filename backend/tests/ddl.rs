//! El SQL del generador de DDL contra un PostgreSQL real: PostgreSQL tiene que aceptarlo y
//! dejar la tabla como se pidió. Solo se ejecuta si PH_TEST_PG_HOST apunta a uno (p. ej.
//! `sandbox`). Trabaja en un schema propio que se borra al acabar.

use backend::database::{generate_ddl, table_definition, Operation, Statement};
use tokio_postgres::NoTls;

const SCHEMA: &str = "ph test ddl";

fn ops(json: &str) -> Vec<Operation> { serde_json::from_str(json).unwrap() }

async fn apply(client: &mut tokio_postgres::Client, stmts: &[Statement]) {
    let tx = client.transaction().await.unwrap();
    for s in stmts {
        if let Err(e) = tx.batch_execute(&s.sql).await {
            panic!("PostgreSQL rejected {:?}: {e:?}", s.sql);
        }
    }
    tx.commit().await.unwrap();
}

#[tokio::test]
async fn generated_ddl_runs_on_postgres() {
    let Ok(pg_host) = std::env::var("PH_TEST_PG_HOST") else {
        eprintln!("PH_TEST_PG_HOST no definido: se omite la prueba del generador de DDL");
        return;
    };
    let conn_str = format!("host={pg_host} port=5432 user=postgres password=postgres dbname=sandbox");
    let connect = || async {
        let (client, conn) = tokio_postgres::connect(&conn_str, NoTls).await.unwrap();
        tokio::spawn(conn);
        client
    };
    let admin = connect().await;
    admin.batch_execute(&format!("DROP SCHEMA IF EXISTS \"{SCHEMA}\" CASCADE")).await.unwrap();

    let mut client = connect().await;
    let result = tokio::spawn(async move { checks(&mut client).await }).await;
    admin.batch_execute(&format!("DROP SCHEMA IF EXISTS \"{SCHEMA}\" CASCADE")).await.unwrap();
    if let Err(e) = result { std::panic::resume_unwind(e.into_panic()); }
}

async fn checks(client: &mut tokio_postgres::Client) {
    // Fase 1: schema y dos tablas, con nombres raros, FK y su índice automático
    let create = generate_ddl(&ops(r#"[
        {"op": "create_schema", "name": "ph test ddl"},
        {"op": "create_table", "schema": "ph test ddl", "name": "Customers \"VIP\"",
         "columns": [
            {"name": "id", "type": "auto_number"},
            {"name": "Full name", "type": "text", "required": true},
            {"name": "telephone", "type": {"other": "character varying(20)"}},
            {"name": "fax", "type": "text"},
            {"name": "joined", "type": "date_time", "required": true, "default": "2024-01-01 00:00:00+00"}
         ],
         "primary_key": ["id"],
         "indexes": [{"columns": ["Full name"], "unique": true}]},
        {"op": "create_table", "schema": "ph test ddl", "name": "orders",
         "columns": [
            {"name": "id", "type": "auto_number"},
            {"name": "customer_id", "type": "number", "required": true},
            {"name": "total", "type": "decimal", "required": true, "default": "0"},
            {"name": "paid", "type": "yes_no", "required": true, "default": "false"},
            {"name": "meta", "type": "json", "default": "{\"a\": 1}"},
            {"name": "ref", "type": "unique_id"},
            {"name": "day", "type": "date"}
         ],
         "primary_key": ["id"],
         "foreign_keys": [{"columns": ["customer_id"], "ref_schema": "ph test ddl", "ref_table": "Customers \"VIP\"", "ref_columns": ["id"], "on_delete": "cascade"}]}
    ]"#), &[]).unwrap();
    for s in &create { eprintln!("{:?} | {} | {:?}", s.risk, s.sentence, s.sql); }
    apply(client, &create).await;
    client.batch_execute(r#"INSERT INTO "ph test ddl"."Customers ""VIP""" ("Full name", telephone) VALUES ('Ann', '555'), ('Bob', NULL);
                            INSERT INTO "ph test ddl".orders (customer_id) VALUES (1), (2)"#).await.unwrap();

    let orders = table_definition(client, SCHEMA, "orders").await.unwrap().unwrap();
    assert!(orders.indexes.iter().any(|i| i.automatic == Some("relationship") && i.columns == ["customer_id"]));
    assert_eq!(orders.columns[0].identity, Some("by_default"));

    // Fase 2: alter_table sobre la tabla con filas, con todas las fases del orden
    let def = table_definition(client, SCHEMA, "Customers \"VIP\"").await.unwrap().unwrap();
    let alter = generate_ddl(&ops(r#"[{"op": "alter_table", "schema": "ph test ddl", "table": "Customers \"VIP\"", "changes": [
        {"action": "rename_column", "from": "telephone", "to": "phone"},
        {"action": "drop_column", "name": "fax"},
        {"action": "add_column", "name": "country", "type": "text", "required": true, "default": "ES"},
        {"action": "add_column", "name": "referrer_id", "type": "number"},
        {"action": "alter_column", "name": "phone", "type": "text", "default": "n/a"},
        {"action": "alter_column", "name": "joined", "required": false, "drop_default": true},
        {"action": "add_foreign_key", "columns": ["referrer_id"], "ref_schema": "ph test ddl", "ref_table": "clients", "ref_columns": ["id"], "on_delete": "set_null"},
        {"action": "create_index", "name": "by country", "columns": ["country", "phone"]},
        {"action": "rename_table", "to": "clients"}
    ]}]"#), std::slice::from_ref(&def)).unwrap();
    for s in &alter { eprintln!("{:?} | {} | {:?}", s.risk, s.sentence, s.sql); }
    apply(client, &alter).await;

    let after = table_definition(client, SCHEMA, "clients").await.unwrap().unwrap();
    let names: Vec<&str> = after.columns.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["id", "Full name", "phone", "joined", "country", "referrer_id"]);
    assert_eq!(after.columns[2].data_type, "text");
    assert!(after.columns[3].nullable && after.columns[3].default.is_none());
    assert!(!after.columns[4].nullable);
    assert_eq!(after.foreign_keys[0].on_delete, "set_null");
    assert_eq!(after.foreign_keys[0].ref_table, "clients");
    assert!(after.indexes.iter().any(|i| i.name == "by country"));
    assert!(after.indexes.iter().any(|i| i.automatic == Some("relationship") && i.columns == ["referrer_id"]));
    let rows = client.query(r#"SELECT country FROM "ph test ddl".clients"#, &[]).await.unwrap();
    assert!(rows.iter().all(|r| r.get::<_, String>(0) == "ES"));
    assert_ne!(after.version, def.version);

    // orders y la FK a sí misma apuntan a la clave de la tabla renombrada: cambiarla se rechaza
    let e = generate_ddl(&ops(r#"[{"op": "alter_table", "schema": "ph test ddl", "table": "clients", "changes": [
        {"action": "set_primary_key", "columns": ["Full name"]}]}]"#), &[after]).unwrap_err();
    assert_eq!(e.0, "Other tables link to the key of clients (clients and orders), so the key cannot be changed yet.");

    // Sin incoming FK, cambiar la clave de orders sí se genera y PostgreSQL lo acepta
    let orders = table_definition(client, SCHEMA, "orders").await.unwrap().unwrap();
    let pk = generate_ddl(&ops(r#"[{"op": "alter_table", "schema": "ph test ddl", "table": "orders", "changes": [
        {"action": "set_primary_key", "columns": ["id", "customer_id"]},
        {"action": "drop_constraint", "name": "orders_customer_id_fkey"}]}]"#), &[orders]).unwrap();
    for s in &pk { eprintln!("{:?} | {} | {:?}", s.risk, s.sentence, s.sql); }
    apply(client, &pk).await;
    let orders = table_definition(client, SCHEMA, "orders").await.unwrap().unwrap();
    assert_eq!(orders.primary_key.unwrap().columns, ["id", "customer_id"]);
    assert!(orders.foreign_keys.is_empty());
}
