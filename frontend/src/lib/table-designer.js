// Modelo del diseñador de tablas (docs/table-designer.md): el borrador que se
// edita en pantalla (columnas, relaciones e índices), los tipos con nombre
// llano, las validaciones que se pueden hacer sin preguntar al servidor y la
// traducción del borrador a las operaciones que entiende `/ddl/preview` y
// `/ddl/apply`. Es JavaScript puro, sin React ni red, para que la pantalla, el
// modal de schema y la edición de tablas (`table-designer-edit.js`) usen las
// mismas reglas.
//
// Las relaciones y los índices apuntan a las columnas por su `key` interna, no
// por su nombre: así renombrar una columna en el borrador no rompe lo que
// depende de ella. El nombre solo se resuelve al generar las operaciones.

/** Motivo que se enseña junto a crear o editar en una conexión de solo lectura. */
export const READ_ONLY_REASON =
  "Read-only connection: you can view the structure but not change it.";

// PostgreSQL corta los identificadores a 63 bytes (NAMEDATALEN - 1).
export const MAX_NAME_BYTES = 63;

/**
 * Tipos que ofrece el diseñador. `value` es el nombre que espera la API en
 * `ColumnSpec.type` (el mismo que `simple_type` de /definition), `base` el
 * `base_type` de PostgreSQL con el que se comparan las claves de una relación.
 */
export const COLUMN_TYPES = [
  { value: "text", label: "Text", base: "text", sql: "text" },
  { value: "number", label: "Number", base: "int8", sql: "bigint" },
  { value: "decimal", label: "Decimal", base: "numeric", sql: "numeric" },
  { value: "yes_no", label: "Yes / No", base: "bool", sql: "boolean" },
  { value: "date_time", label: "Date and time", base: "timestamptz", sql: "timestamptz" },
  { value: "date", label: "Date", base: "date", sql: "date" },
  { value: "unique_id", label: "Unique ID", base: "uuid", sql: "uuid" },
  { value: "json", label: "JSON", base: "jsonb", sql: "jsonb" },
  { value: "auto_number", label: "Automatic number", base: "int8", sql: "bigint" },
  { value: "other", label: "Other types…", base: null, sql: null },
];

const TYPE_BY_VALUE = Object.fromEntries(COLUMN_TYPES.map((t) => [t.value, t]));

/** Nombre llano de un tipo del diseñador ("Other types…" se enseña con su texto). */
export const typeLabel = (column) =>
  column.type === "other"
    ? column.otherType || "Other type"
    : (TYPE_BY_VALUE[column.type]?.label ?? column.type);

/** Qué pasa con las filas que enlazan cuando se borra la fila a la que apuntan. */
export const ON_DELETE = ["no_action", "cascade", "set_null"];

/**
 * Texto de cada opción de "If a <singular> is deleted", con el nombre de la
 * tabla que enlaza (`table`) y la columna para "Leave it empty".
 */
export const onDeleteLabel = (value, table) => {
  if (value === "cascade") return `Delete their ${table || "rows"} too`;
  if (value === "set_null") return "Leave it empty";
  return "Don't allow it";
};

// Contador de claves internas: solo identifican filas del borrador en memoria
// y en localStorage, nunca llegan a la API.
let keyCounter = 0;
const newKey = (prefix) => `${prefix}${Date.now().toString(36)}_${++keyCounter}`;

/** Columna nueva del borrador. */
export const newColumn = (fields = {}) => ({
  key: newKey("c"),
  name: "",
  type: "text",
  otherType: "",
  required: false,
  isKey: false,
  default: "",
  ...fields,
});

/**
 * Borrador de una tabla nueva en `schema`. Nunca empieza en blanco: ya trae
 * `id` como número automático, obligatorio y clave.
 */
export const newTableDraft = (schema = "public") => ({
  mode: "create",
  schema,
  name: "",
  columns: [newColumn({ name: "id", type: "auto_number", required: true, isKey: true })],
  foreignKeys: [],
  indexes: [],
});

/** Relación nueva: `columnKeys` del borrador → clave de `refSchema.refTable`. */
export const newForeignKey = (fields) => ({
  key: newKey("f"),
  columnKeys: [],
  refSchema: "",
  refTable: "",
  refColumns: [],
  onDelete: "no_action",
  ...fields,
});

/** Índice manual nuevo sobre `columnKeys`; `unique` es "No duplicates". */
export const newIndex = (fields) => ({
  key: newKey("i"),
  columnKeys: [],
  unique: false,
  ...fields,
});

const byteLength = (s) => new TextEncoder().encode(s).length;

/**
 * Sugerencia en snake_case para un nombre con espacios, mayúsculas o
 * símbolos ("Sales 2024" → "sales_2024"). Devuelve null si ya lo es o si no
 * queda nada útil. Es solo una sugerencia: los nombres raros se permiten.
 */
export const snakeCaseSuggestion = (name) => {
  const trimmed = (name ?? "").trim();
  if (!trimmed) return null;
  const suggestion = trimmed
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  if (!suggestion || suggestion === trimmed) return null;
  // Un nombre que empieza por cifra obligaría a entrecomillarlo siempre
  return /^[0-9]/.test(suggestion) ? `t_${suggestion}` : suggestion;
};

/**
 * Problemas de un nombre nuevo (`what`: "schema", "table" o "column"):
 * `{ error, suggestion }`. `error` impide guardar; `suggestion` solo se ofrece.
 */
export const nameIssues = (name, what = "table") => {
  const value = name ?? "";
  if (!value.trim()) return { error: `The ${what} name cannot be empty.`, suggestion: null };
  if (value.includes("\0")) return { error: `The ${what} name cannot contain NUL.` };
  if (byteLength(value) > MAX_NAME_BYTES) {
    return {
      error: `The ${what} name is too long: PostgreSQL allows at most ${MAX_NAME_BYTES} bytes.`,
      suggestion: null,
    };
  }
  if (what === "schema" && value.startsWith("pg_")) {
    return {
      error: "Schema names starting with pg_ are reserved for PostgreSQL.",
      suggestion: null,
    };
  }
  return { error: null, suggestion: snakeCaseSuggestion(value) };
};

/** Singular aproximado de un nombre de tabla en inglés ("customers" → "customer"). */
export const singular = (name) => {
  const n = name ?? "";
  if (/ies$/i.test(n)) return `${n.slice(0, -3)}y`;
  if (/(ss|us|is)$/i.test(n)) return n;
  if (/(sses|xes|ches|shes)$/i.test(n)) return n.slice(0, -2);
  if (/s$/i.test(n)) return n.slice(0, -1);
  return n;
};

/** Columnas del borrador que forman la clave, en su orden. */
export const keyColumns = (draft) => draft.columns.filter((c) => c.isKey);

/** Nombre de cada columna por su `key` interna. */
export const namesOf = (draft, keys) =>
  keys.map((k) => draft.columns.find((c) => c.key === k)?.name).filter(Boolean);

/** `ColumnSpec.type` de la API para una columna del borrador. */
export const apiType = (column) =>
  column.type === "other" ? { other: column.otherType.trim() } : column.type;

/**
 * Errores que se ven sin preguntar al servidor, en frases llanas. El servidor
 * vuelve a validarlo todo; esto solo evita pedir una vista previa inútil.
 */
export const draftProblems = (draft) => {
  const problems = [];
  const tableIssue = nameIssues(draft.name, "table").error;
  if (tableIssue) problems.push(tableIssue);
  if (!draft.schema) problems.push("Choose the schema of the table.");

  const seen = new Set();
  for (const c of draft.columns) {
    const issue = nameIssues(c.name, "column").error;
    if (issue) {
      problems.push(c.name ? issue : "Every column needs a name.");
      continue;
    }
    if (seen.has(c.name)) problems.push(`There are two columns named ${c.name}.`);
    seen.add(c.name);
    if (c.type === "other" && !c.otherType.trim()) {
      problems.push(`Write the type of ${c.name}, for example varchar(20).`);
    }
  }
  if (draft.columns.length === 0) problems.push("Add at least one column.");
  else if (keyColumns(draft).length === 0) {
    problems.push(
      `Choose the key of ${draft.name || "the table"}: mark at least one column as Key.`,
    );
  }
  for (const fk of draft.foreignKeys) {
    if (namesOf(draft, fk.columnKeys).length !== fk.columnKeys.length) {
      problems.push(`The link to ${fk.refTable} uses a column that was removed.`);
      continue;
    }
    const cols = fk.columnKeys.map((k) => draft.columns.find((c) => c.key === k));
    if (fk.onDelete === "set_null" && cols.some((c) => c.required || c.isKey)) {
      problems.push(
        `${namesOf(draft, fk.columnKeys).join(" and ")} is required, so it cannot be left empty when the linked row in ${fk.refTable} is deleted.`,
      );
    }
  }
  return [...new Set(problems)];
};

/** Clave de una relación: si no se dice, `NO ACTION`. */
export const foreignKeySpec = (draft, fk) => ({
  columns: namesOf(draft, fk.columnKeys),
  ref_schema: fk.refSchema,
  ref_table: fk.refTable,
  ref_columns: fk.refColumns,
  on_delete: fk.onDelete,
});

/**
 * Operaciones de `/ddl/preview` y `/ddl/apply` para crear la tabla del
 * borrador. El nombre de cada columna se recorta; los valores por defecto
 * vacíos no se envían.
 */
export const createTableOperations = (draft) => [
  {
    op: "create_table",
    schema: draft.schema,
    name: draft.name.trim(),
    columns: draft.columns.map((c) => ({
      name: c.name.trim(),
      type: apiType(c),
      required: c.isKey || c.type === "auto_number" ? true : c.required,
      default: c.default?.trim() ? c.default : null,
    })),
    primary_key: keyColumns(draft).map((c) => c.name.trim()),
    foreign_keys: draft.foreignKeys.map((fk) => foreignKeySpec(draft, fk)),
    indexes: draft.indexes.map((ix) => ({
      columns: namesOf(draft, ix.columnKeys),
      unique: ix.unique,
    })),
  },
];

/**
 * Aviso si el tipo de la columna no coincide con el de la clave a la que
 * enlaza (`keyColumn` de `/ddl/tables`: `{ name, data_type, base_type }`).
 * PostgreSQL acepta algunos cruces (bigint → integer), pero mezclar tipos suele
 * ser un error. Con "Other types…" no se sabe el tipo y no se avisa.
 */
export const typeMismatch = (column, keyColumn, refTable) => {
  if (!column || !keyColumn) return null;
  const base = TYPE_BY_VALUE[column.type]?.base;
  if (!base || base === keyColumn.base_type) return null;
  return `${column.name || "This column"} is ${typeLabel(column)} but ${refTable}.${keyColumn.name} is ${keyColumn.data_type}. Use the same type so the link works.`;
};

/** Tipo del diseñador que corresponde a una clave existente (para sugerirlo al enlazar). */
export const typeForKey = (keyColumn) =>
  COLUMN_TYPES.find((t) => t.value !== "auto_number" && t.base === keyColumn?.base_type)?.value ??
  null;

/**
 * Índices que se crean solos: el de la clave y uno por relación cuyas columnas
 * no estén ya al principio de la clave o de un índice manual (el mismo
 * criterio que el backend). `{ key, label, columnKeys }`.
 */
export const automaticIndexes = (draft) => {
  const pk = keyColumns(draft).map((c) => c.key);
  const result = [];
  if (pk.length) result.push({ key: "auto:key", label: "Automatic · key", columnKeys: pk });
  const covers = (keys, cols) => cols.every((k, i) => keys[i] === k);
  for (const fk of draft.foreignKeys) {
    if (!fk.columnKeys.length) continue;
    const covered =
      covers(pk, fk.columnKeys) || draft.indexes.some((ix) => covers(ix.columnKeys, fk.columnKeys));
    if (!covered) {
      result.push({
        key: `auto:${fk.key}`,
        label: "Automatic · relationship",
        columnKeys: fk.columnKeys,
      });
    }
  }
  return result;
};

/** Nombres de las columnas de `keys` unidos con " + " para enseñarlos. */
export const columnNames = (draft, keys) => namesOf(draft, keys).join(" + ");

/**
 * Lee un borrador guardado en localStorage. Si no tiene la forma esperada
 * (versión antigua, datos corruptos) devuelve null y la pestaña empieza de cero.
 */
export const restoreDraft = (data) => {
  if (!data || typeof data !== "object" || !Array.isArray(data.columns)) return null;
  const cols = data.columns.filter((c) => c && typeof c.key === "string");
  return {
    mode: data.mode === "edit" ? "edit" : "create",
    schema: typeof data.schema === "string" ? data.schema : "public",
    name: typeof data.name === "string" ? data.name : "",
    columns: cols.map((c) => newColumn({ ...c, key: c.key })),
    foreignKeys: Array.isArray(data.foreignKeys) ? data.foreignKeys.filter(Boolean) : [],
    indexes: Array.isArray(data.indexes) ? data.indexes.filter(Boolean) : [],
    original: data.original ?? undefined,
  };
};

/**
 * Borrador a partir de la definición de una tabla existente (`/definition`).
 * Cada pieza guarda en `original` cómo estaba, para que la edición
 * (`lib/table-designer-edit.js`) calcule los cambios comparando. Los índices automáticos y los avanzados no
 * entran como manuales.
 */
export const draftFromDefinition = (def) => {
  const pk = def.primary_key?.columns ?? [];
  const columns = def.columns.map((c) => {
    const auto = c.identity || c.serial;
    const type = auto ? "auto_number" : (c.simple_type ?? "other");
    return newColumn({
      name: c.name,
      type,
      otherType: type === "other" ? c.data_type : "",
      required: !c.nullable,
      isKey: pk.includes(c.name),
      original: {
        name: c.name,
        type,
        dataType: c.data_type,
        required: !c.nullable,
        isKey: pk.includes(c.name),
        default: c.default,
      },
    });
  });
  const keyOf = (name) => columns.find((c) => c.name === name)?.key;
  return {
    mode: "edit",
    schema: def.schema,
    name: def.name,
    columns,
    foreignKeys: def.foreign_keys.map((fk) =>
      newForeignKey({
        columnKeys: fk.columns.map(keyOf).filter(Boolean),
        refSchema: fk.ref_schema,
        refTable: fk.ref_table,
        refColumns: fk.ref_columns,
        onDelete: ON_DELETE.includes(fk.on_delete) ? fk.on_delete : "no_action",
        original: {
          name: fk.name,
          inherited: fk.inherited,
          onDelete: ON_DELETE.includes(fk.on_delete) ? fk.on_delete : "no_action",
        },
      }),
    ),
    indexes: def.indexes
      .filter((ix) => !ix.automatic && !ix.advanced && !ix.primary)
      .map((ix) =>
        newIndex({
          columnKeys: ix.columns.map(keyOf).filter(Boolean),
          unique: ix.unique,
          original: { name: ix.name, constraint: ix.constraint, unique: ix.unique },
        }),
      ),
    original: { schema: def.schema, name: def.name, version: def.version },
  };
};
