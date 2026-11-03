# Diseñador de tablas (propuesta)

Estado: **fases 0, 1 y 2 implementadas** (2026-11-03); la fase 3 queda pendiente.
Decisiones de §10 tomadas: `snake_case` solo se sugiere; borrar tablas y schemas se queda en la fase 3.
Diseño visual: https://claude.ai/artifact/QYGqByQwPoCbicy6gKBSWc (filas "Simplified version").

Funcionalidad para crear schemas, crear tablas y editar tablas existentes (columnas, primary key,
foreign keys e índices) desde la interfaz, sin escribir SQL. El requisito principal es que sea
**extremadamente fácil de entender**.

## 1. Principios

1. **Una sola pantalla para crear y editar**, con tres pestañas: Columns · Relationships · Indexes.
2. **Poco por pantalla.** Cada columna tiene solo cuatro datos: nombre, tipo, obligatoria y key.
3. **Nunca se empieza en blanco.** Una tabla nueva ya trae `id` como clave automática.
4. **Lo habitual sale solo.** La clave, el índice de cada relación y el de cada UNIQUE se crean
   sin que el usuario haga nada.
5. **Palabras llanas.** Tipos como "Text", "Number" o "Date and time", sin el nombre técnico.
   El SQL siempre está disponible, pero plegado.
6. **Nada se aplica hasta confirmar,** y todo se aplica a la vez: si algo falla, no cambia nada.
7. **Textos en inglés,** como el resto de la app.

## 2. Cómo se abre

El clic derecho no se descubre solo y no funciona en táctil, así que el mismo menú se abre de
varias formas.

| Dónde | Acción | Opciones |
|---|---|---|
| Tabla en el árbol | Botón derecho, o botón `⋯` al pasar el ratón | View data · Edit table · Delete table… (fase posterior) |
| Schema en el árbol | Botón derecho, o `⋯` | New table here · New schema… |
| Cabecera del árbol | Botón "+ New table" | Crea la tabla en el schema seleccionado |
| Schema vacío | Enlace "Create the first table" | Igual que "+ New table" |
| Vista de datos de una tabla | Botón "Edit table" | Abre su estructura |

- El diseñador se abre como **una pestaña más del editor** ("customers · edit", "New table").
  Así se pueden tener abiertas a la vez los datos y la estructura.
- El doble clic sobre una tabla sigue abriendo sus datos, como ahora.
- En una conexión de solo lectura, "Edit table" sale deshabilitado con el motivo:
  "Read-only connection: you can view the structure but not change it."
- Hoy el árbol (`_schema-sidebar.jsx`) no tiene menú por fila, así que hay que añadirlo.

## 3. La pantalla

Arriba va el nombre de la tabla (editable, en grande) y "in public ▾" para elegir el schema.
Debajo están las tres pestañas y, abajo del todo y fijos, **Cancel** y **Create table** (o
**Save N changes** al editar).

### Columns

| Column | Type | Required | Key | |
|---|---|---|---|---|
| `id` | Automatic number | Yes | KEY | |
| `customer_id` | Number | Yes | | × |
| `total` | Decimal | Yes | | × |

- **Tipos ofrecidos:** Text, Number, Decimal, Yes / No, Date and time, Date, Unique ID, JSON.
  Detrás van `text`, `bigint`, `numeric`, `boolean`, `timestamptz`, `date`, `uuid` y `jsonb`.
  El resto de tipos queda en "Other types…".
- **Key** es la primary key. Si se marca en varias columnas, la clave es compuesta.
- "+ Add column" añade una fila al final.

### Relationships

- Cada relación ocupa una línea: `customer_id → customers`.
- Junto a cada una, un desplegable: "If a customer is deleted: [Don't allow it ▾]".
  - Opciones: Don't allow it (por defecto, `NO ACTION`), Delete their orders too (`CASCADE`) y
    Leave it empty (`SET NULL`).
  - Leave it empty sale deshabilitada si la columna es obligatoria.
- **Para añadir una se completa una frase:** "[columna] links to [tabla] · Add". Apunta a la PK de
  la tabla elegida, y si los tipos no coinciden se avisa en la misma línea.
- **Debajo, en solo lectura:** "Tables that link to orders", que lista las FK que apuntan a esta
  tabla.
- Cada relación crea su índice automáticamente.

### Indexes

- Línea de ayuda: "Indexes make searching by a column faster. The automatic ones are created for you."
- **Automáticos** (gris, sin borrar): "Automatic · key", "Automatic · relationship".
- **Manuales:** una línea con sus columnas y una × para quitarlo.
- **Para añadir uno:** "Search faster by [columna] + column ☐ No duplicates · Add".
  "No duplicates" crea un índice UNIQUE.
- Lo avanzado (método, condición WHERE, orden DESC) queda fuera de la primera versión.

## 4. Crear schema

Modal pequeño con un solo campo:

- **Explicación:** "A schema is a folder that groups tables."
- **Validación en vivo:**
  - con espacios o mayúsculas sugiere `snake_case` ("Use sales_2024?");
  - avisa de que `pg_` está reservado;
  - avisa si el nombre ya existe.
- **SQL plegado:** `CREATE SCHEMA ...`.

## 5. Editar una tabla

La pantalla es la misma, con los datos actuales. Cada fila cambiada lleva una etiqueta y un
**Undo**:

- *New* (verde);
- *Renamed (was telephone)* (amarillo);
- *Will be deleted* (rojo, tachada).

La pestaña con cambios lo indica, por ejemplo "Columns · 3 changes".

Casos que deben avisar en la propia fila:

- **Añadir una columna obligatoria a una tabla con filas:** hay que dar un valor por defecto
  ("Existing rows will get ES").
- **Marcar Required o No duplicates en una columna existente:** botón "Check now", que comprueba
  los datos a petición, con `LIMIT` y timeout corto.
- **Cambiar la key con FK entrantes:** deshabilitado en la primera versión.

## 6. Confirmación

Al pulsar Save sale un modal corto: "Save 3 changes to customers?"

- Una frase por cambio ("Rename telephone to phone", "Add the column country").
- Solo lo que borra datos va en rojo: "The data in this column will be lost."
- El SQL completo queda detrás de "Show SQL", con opción de copiarlo o abrirlo en el editor.
- En conexiones de producción se reutiliza la confirmación que ya existe.

## 7. Backend

El navegador **nunca envía SQL**. Envía una lista de operaciones, y el backend genera el DDL,
lo valida y lo ejecuta.

| Método | Ruta | Uso |
|---|---|---|
| GET | `/api/projects/{id}/tables/{table}/definition?schema=` | Columnas, PK, FK salientes y entrantes, índices, `version`, filas estimadas, permisos |
| POST | `/api/projects/{id}/ddl/preview` | Operaciones → SQL + una frase y un riesgo (`safe` / `locking` / `destructive`) por sentencia |
| POST | `/api/projects/{id}/ddl/check` | Comprobaciones de datos a petición (nulos, duplicados, huérfanos) |
| POST | `/api/projects/{id}/ddl/apply` | Mismas operaciones + `sql_hash`; ejecuta en una transacción |

**Operaciones:**

- `create_schema` y `create_table`;
- `alter_table`, que agrupa `add_column`, `rename_column`, `drop_column`, `alter_column`,
  `set_primary_key`, `add_foreign_key`, `drop_constraint`, `create_index`, `drop_index` y
  `rename_table`.

**Generación y ejecución:**

- Una sola transacción, con `SET LOCAL lock_timeout`, sentencia a sentencia para poder decir cuál
  ha fallado.
- Errores de PostgreSQL devueltos con su SQLSTATE y un mensaje llano.
- 403 en solo lectura y 409 si la tabla cambió desde que se abrió (`version`).
- Identificadores siempre con una única función de quoting: unificar `q_ident` (`query.rs`) y `qi`
  (`dump.rs`).
- Orden de las sentencias: quitar FK → quitar índices/constraints → quitar PK → renombrados →
  `ALTER TABLE` de columnas → PK → FK → índices.
- **Sin `CASCADE`** y sin `CREATE INDEX CONCURRENTLY` en la primera versión.
- Cada aplicación queda registrada en el historial.

## 8. Requisitos previos (bugs encontrados en el análisis)

1. `list_types` (`backend/src/database/query.rs:665`) devuelve el tipo fila de cada tabla como si
   fuera un tipo compuesto. Falta filtrar `relkind = 'c'`, como ya hace `dump.rs`.
2. `sanitize_ident` (`query.rs:502`) borra caracteres de los nombres, así que la tabla
   `"Order Items"` se busca como `OrderItems`.
3. `destructiveStatements` (`frontend/src/lib/environments.js:49`) no detecta
   `ALTER TABLE ... DROP COLUMN`, y el Apply de la rejilla de datos no pasa por la confirmación
   de producción.
4. `services/connections.js:30,33` mete schema y tabla en la URL sin `encodeURIComponent`.
5. `_sql-editor.jsx` y `_query-result-view.jsx` rondan las 600 líneas. Hay que partir el
   primero antes de añadir un nuevo tipo de pestaña.

## 9. Fases

En cada fase se trabaja en el orden database → backend → frontend → visual.

| Fase | Contenido |
|---|---|
| 0 | Arreglar los requisitos previos |
| 1 | Crear schema y crear tabla, con sus tres pestañas, la confirmación y los puntos de entrada del árbol |
| 2 | Editar tabla: `definition`, `alter_table`, estados por fila, `check` y control de versión |
| 3 | Avanzado: cambiar la PK con FK entrantes, borrar tabla o schema, índices avanzados, `CONCURRENTLY`, CHECK, enums |

Verificación en cada fase:

- `make check` (no ejecuta tests);
- los tests del backend con `docker compose run --rm --no-deps -e PH_TEST_PG_HOST=sandbox app cargo test`;
- probar las consultas de catálogo contra el sandbox;
- `react-structure-checker` sobre el frontend tocado.

## 10. Preguntas abiertas

- **Tabla grande:** a partir de qué tamaño se avisa de bloqueos y se pasa a `NOT VALID` +
  `VALIDATE`.
- **Nombres nuevos:** si se exige `snake_case` o solo se sugiere.
- **Borrado:** si borrar tablas y schemas entra antes de la fase 3.
- **Validación con usuarios:** probar un prototipo clicable con 3 o 4 personas antes de la fase 2.
