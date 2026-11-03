//! SQL de catálogo del diseñador de tablas contra un PostgreSQL real. Solo se ejecuta si
//! PH_TEST_PG_HOST apunta a uno (p. ej. `sandbox`). Crea un schema temporal con nombres con
//! espacios, PK compuesta, FK entrante y saliente e índices, y lo borra al acabar.

use backend::database::{
    create_privileges, list_tables_with_pk, run_check, schema_exists, table_definition, table_exists,
    table_version, DataCheck, CheckError, CHECK_TIMEOUT_MS,
};
use tokio_postgres::NoTls;

const SCHEMA: &str = "ph test designer";

const SETUP: &str = r#"
DROP SCHEMA IF EXISTS "ph test designer" CASCADE;
CREATE SCHEMA "ph test designer";
SET search_path = "ph test designer";
CREATE DOMAIN short_text AS varchar(20);
CREATE TABLE customers (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL, email text UNIQUE);
CREATE TABLE "Order Items" (
  "Order Id"      integer NOT NULL,
  line            smallint NOT NULL,
  customer_id     bigint REFERENCES customers(id) ON DELETE CASCADE,
  "Price ""EUR""" numeric(10,2) DEFAULT 0,
  sku             short_text,
  tags            text[],
  created         timestamptz NOT NULL DEFAULT now(),
  legacy          serial,
  total           numeric GENERATED ALWAYS AS ("Price ""EUR""" * 2) STORED,
  CONSTRAINT "Order Items pk" PRIMARY KEY (line, "Order Id")
);
CREATE INDEX "oi customer" ON "Order Items"(customer_id);
CREATE UNIQUE INDEX oi_sku ON "Order Items"(sku);
CREATE INDEX oi_adv ON "Order Items"(lower(sku), created DESC) WHERE sku IS NOT NULL;
CREATE TABLE shipments (id uuid PRIMARY KEY, order_id integer, order_line smallint, note text,
  CONSTRAINT "ship → item" FOREIGN KEY (order_line, order_id) REFERENCES "Order Items"(line, "Order Id") ON DELETE SET NULL);
CREATE TABLE nokey (x int);
INSERT INTO customers(name, email) VALUES ('a', 'a@x'), ('b', 'b@x'), ('c', NULL);
INSERT INTO "Order Items"("Order Id", line, customer_id, "Price ""EUR""", sku)
  VALUES (1, 1, 1, 10, 'A'), (1, 2, 2, 20, 'B'), (2, 1, NULL, 30, NULL), (3, 1, 3, 5, NULL);
INSERT INTO nokey VALUES (1), (1), (2), (NULL), (NULL);
INSERT INTO shipments VALUES ('00000000-0000-0000-0000-000000000001', 1, 1, 'x'), ('00000000-0000-0000-0000-000000000002', NULL, NULL, 'none');
-- Sin FK todavía: es la tabla de la FK propuesta del check de huérfanos
CREATE TABLE "Returns" (order_id integer, order_line smallint);
INSERT INTO "Returns" VALUES (1, 1), (9, 9), (9, 9), (NULL, 1), (2, 7);
RESET search_path;
"#;

#[tokio::test]
async fn table_designer_catalog_queries() {
    let Ok(pg_host) = std::env::var("PH_TEST_PG_HOST") else {
        eprintln!("PH_TEST_PG_HOST no definido: se omite la prueba del diseñador de tablas");
        return;
    };
    let conn_str = format!("host={pg_host} port=5432 user=postgres password=postgres dbname=sandbox");
    let connect = || async {
        let (client, conn) = tokio_postgres::connect(&conn_str, NoTls).await.unwrap();
        tokio::spawn(conn);
        client
    };
    let admin = connect().await;
    admin.batch_execute(SETUP).await.unwrap();

    // Las aserciones corren en su propia tarea: si fallan, el pánico llega como JoinError y el
    // schema se borra igualmente antes de propagarlo
    let mut client = connect().await;
    let result = tokio::spawn(async move { checks(&mut client).await }).await;
    admin.batch_execute(&format!("DROP SCHEMA \"{SCHEMA}\" CASCADE")).await.unwrap();
    if let Err(e) = result { std::panic::resume_unwind(e.into_panic()); }
}

async fn checks(client: &mut tokio_postgres::Client) {
    assert!(schema_exists(client, SCHEMA).await.unwrap());
    assert!(!schema_exists(client, "ph no such schema").await.unwrap());
    assert_eq!(table_exists(client, SCHEMA, "Order Items").await.unwrap(), Some("table"));
    assert_eq!(table_exists(client, SCHEMA, "oi_sku").await.unwrap(), Some("index"));
    assert_eq!(table_exists(client, SCHEMA, "order items").await.unwrap(), None);
    let p = create_privileges(client, Some(SCHEMA)).await.unwrap();
    assert!(p.create_schema && p.create_in_schema == Some(true));
    assert_eq!(create_privileges(client, Some("ph no such schema")).await.unwrap().create_in_schema, None);

    let def = table_definition(client, SCHEMA, "Order Items").await.unwrap().unwrap();
    println!("{}", serde_json::to_string_pretty(&def).unwrap());
    assert_eq!(def.kind, "table");
    let names: Vec<_> = def.columns.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["Order Id", "line", "customer_id", "Price \"EUR\"", "sku", "tags", "created", "legacy", "total"]);
    let col = |n: &str| def.columns.iter().find(|c| c.name == n).unwrap();
    assert_eq!(col("customer_id").simple_type, Some("number"));
    assert_eq!(col("Order Id").simple_type, None);
    assert_eq!(col("Price \"EUR\"").data_type, "numeric(10,2)");
    assert_eq!(col("Price \"EUR\"").simple_type, None);
    assert_eq!(col("sku").type_name, "short_text");
    assert_eq!(col("sku").base_type, "varchar");
    assert!(col("tags").is_array);
    assert_eq!(col("created").simple_type, Some("date_time"));
    assert!(!col("created").nullable && col("customer_id").nullable);
    assert!(col("legacy").serial && col("legacy").identity.is_none());
    assert!(col("total").generated);

    let pk = def.primary_key.as_ref().unwrap();
    assert_eq!(pk.name, "Order Items pk");
    assert_eq!(pk.columns, ["line", "Order Id"]);
    assert_eq!(def.foreign_keys.len(), 1);
    let fk = &def.foreign_keys[0];
    assert_eq!((fk.ref_schema.as_str(), fk.ref_table.as_str(), fk.on_delete), (SCHEMA, "customers", "cascade"));
    assert_eq!(fk.columns, ["customer_id"]);
    assert_eq!(fk.ref_columns, ["id"]);
    assert_eq!(def.referenced_by.len(), 1);
    let inc = &def.referenced_by[0];
    assert_eq!((inc.name.as_str(), inc.from_table.as_str(), inc.on_delete), ("ship → item", "shipments", "set_null"));
    assert_eq!(inc.from_columns, ["order_line", "order_id"]);
    assert_eq!(inc.columns, ["line", "Order Id"]);

    let idx = |n: &str| def.indexes.iter().find(|i| i.name == n).unwrap();
    assert_eq!(def.indexes[0].name, "Order Items pk");
    assert_eq!(idx("Order Items pk").automatic, Some("key"));
    assert_eq!(idx("Order Items pk").columns, ["line", "Order Id"]);
    assert_eq!(idx("oi customer").automatic, Some("relationship"));
    assert_eq!(idx("oi customer").foreign_keys, ["Order Items_customer_id_fkey"]);
    assert!(idx("oi_sku").unique && idx("oi_sku").automatic.is_none() && !idx("oi_sku").advanced);
    assert!(idx("oi_adv").advanced);
    assert_eq!(idx("oi_adv").columns, ["lower(sku::text)", "created"]);
    assert!(def.privileges.can_alter && def.privileges.references);

    let cust = table_definition(client, SCHEMA, "customers").await.unwrap().unwrap();
    assert_eq!(cust.columns[0].identity, Some("always"));
    assert!(!cust.columns[0].serial);
    let email_idx = cust.indexes.iter().find(|i| i.name == "customers_email_key").unwrap();
    assert_eq!((email_idx.automatic, email_idx.constraint_type), (Some("unique"), Some("unique")));
    assert_eq!(cust.referenced_by[0].from_table, "Order Items");

    assert!(table_definition(client, SCHEMA, "nope").await.unwrap().is_none());

    // La versión es estable entre llamadas, coincide con la de la definición, no cambia con
    // datos ni ANALYZE y sí con un ALTER propio o con una FK entrante nueva
    let v1 = table_version(client, SCHEMA, "Order Items").await.unwrap().unwrap();
    assert_eq!(v1, def.version);
    assert_eq!(v1.len(), 64);
    client.batch_execute("SET search_path = pg_catalog").await.unwrap();
    assert_eq!(table_version(client, SCHEMA, "Order Items").await.unwrap().unwrap(), v1);
    client.batch_execute(&format!(
        "RESET search_path; INSERT INTO \"{SCHEMA}\".\"Order Items\"(\"Order Id\", line) VALUES (4, 1); ANALYZE \"{SCHEMA}\".\"Order Items\""
    )).await.unwrap();
    assert_eq!(table_version(client, SCHEMA, "Order Items").await.unwrap().unwrap(), v1);
    client.batch_execute(&format!("ALTER TABLE \"{SCHEMA}\".\"Order Items\" ALTER COLUMN tags SET DEFAULT '{{}}'")).await.unwrap();
    let v2 = table_version(client, SCHEMA, "Order Items").await.unwrap().unwrap();
    assert_ne!(v2, v1);
    client.batch_execute(&format!(
        "CREATE TABLE \"{SCHEMA}\".refs (a int, b smallint, FOREIGN KEY (a, b) REFERENCES \"{SCHEMA}\".\"Order Items\"(\"Order Id\", line))"
    )).await.unwrap();
    assert_ne!(table_version(client, SCHEMA, "Order Items").await.unwrap().unwrap(), v2);
    assert_eq!(table_version(client, SCHEMA, "nope").await.unwrap(), None);

    let tables = list_tables_with_pk(client, Some(SCHEMA)).await.unwrap();
    println!("{}", serde_json::to_string_pretty(&tables).unwrap());
    let names: Vec<_> = tables.iter().map(|t| t.name.as_str()).collect();
    assert_eq!(names, ["Order Items", "Returns", "customers", "nokey", "refs", "shipments"]);
    let oi = &tables[0];
    assert_eq!(oi.primary_key.as_deref(), Some("Order Items pk"));
    let keys: Vec<_> = oi.key_columns.iter().map(|k| (k.name.as_str(), k.data_type.as_str(), k.base_type.as_str())).collect();
    assert_eq!(keys, [("line", "smallint", "int2"), ("Order Id", "integer", "int4")]);
    assert!(tables[3].primary_key.is_none() && tables[3].key_columns.is_empty());
    assert!(list_tables_with_pk(client, None).await.unwrap().iter().any(|t| t.schema == SCHEMA));

    // Comprobaciones de datos
    let nokey = |kind: &str| -> DataCheck {
        serde_json::from_value(serde_json::json!({ "kind": kind, "schema": SCHEMA, "table": "nokey", "column": "x", "columns": ["x"] })).unwrap()
    };
    let r = run_check(client, &nokey("nulls"), CHECK_TIMEOUT_MS).await.unwrap();
    println!("nulls: {}", serde_json::to_string(&r).unwrap());
    assert_eq!((r.ok, r.count, r.more), (false, 2, false));
    let r = run_check(client, &nokey("duplicates"), CHECK_TIMEOUT_MS).await.unwrap();
    println!("duplicates: {}", serde_json::to_string(&r).unwrap());
    assert_eq!((r.ok, r.count), (false, 1));
    assert_eq!(r.samples[0].values, [Some("1".to_string())]);
    assert_eq!(r.samples[0].rows, 2);
    let r = run_check(client, &nokey("has_rows"), CHECK_TIMEOUT_MS).await.unwrap();
    assert_eq!((r.ok, r.count), (false, 1));

    let orphans: DataCheck = serde_json::from_value(serde_json::json!({
        "kind": "orphans", "schema": SCHEMA, "table": "Returns", "columns": ["order_id", "order_line"],
        "ref_schema": SCHEMA, "ref_table": "Order Items", "ref_columns": ["Order Id", "line"],
    })).unwrap();
    let r = run_check(client, &orphans, CHECK_TIMEOUT_MS).await.unwrap();
    println!("orphans: {}", serde_json::to_string(&r).unwrap());
    assert_eq!((r.ok, r.count), (false, 2));
    let mut found: Vec<_> = r.samples.iter().map(|s| (s.values.clone(), s.rows)).collect();
    found.sort();
    assert_eq!(found, [
        (vec![Some("2".to_string()), Some("7".to_string())], 1),
        (vec![Some("9".to_string()), Some("9".to_string())], 2),
    ]);

    let unique_sku: DataCheck = serde_json::from_value(serde_json::json!({
        "kind": "duplicates", "schema": SCHEMA, "table": "Order Items", "columns": ["sku"],
    })).unwrap();
    assert!(run_check(client, &unique_sku, CHECK_TIMEOUT_MS).await.unwrap().ok);

    // Con timeout de 1 ms y un pg_sleep el error es 57014 y la conexión queda usable
    let slow: DataCheck = serde_json::from_value(serde_json::json!({
        "kind": "nulls", "schema": SCHEMA, "table": "slow", "column": "x",
    })).unwrap();
    client.batch_execute(&format!(
        "CREATE VIEW \"{SCHEMA}\".slow AS SELECT pg_sleep(0.2)::text AS x FROM generate_series(1, 5)"
    )).await.unwrap();
    match run_check(client, &slow, 1).await {
        Err(CheckError::Db(e)) => assert_eq!(e.code().map(|c| c.code()), Some("57014"), "{e:?}"),
        other => panic!("expected timeout, got {other:?}"),
    }
    let timeout: String = client.query_one("SHOW statement_timeout", &[]).await.unwrap().get(0);
    assert_eq!(timeout, "0");

    // El timeout es local: no se queda en la sesión y la transacción no escribe
    let ro: DataCheck = serde_json::from_value(serde_json::json!({
        "kind": "has_rows", "schema": SCHEMA, "table": "customers",
    })).unwrap();
    assert!(!run_check(client, &ro, CHECK_TIMEOUT_MS).await.unwrap().ok);
}
