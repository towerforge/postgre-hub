// Edición de una tabla existente en el diseñador (docs/table-designer.md §5):
// el borrador de `draftFromDefinition` guarda en cada columna, relación e
// índice cómo estaba (`original`), y aquí se compara con lo que hay en
// pantalla para sacar las etiquetas de cada fila (New, Renamed, Will be
// deleted…), el recuento de cambios por pestaña y las operaciones
// `alter_table` que entiende `/ddl/preview` y `/ddl/apply`.
//
// Quitar algo que ya existe no lo borra del borrador: lo marca con
// `deleted: true`, para poder enseñarlo tachado con su Undo. Lo nuevo sí se
// quita sin más. Es JavaScript puro, sin React ni red.
import { apiType, COLUMN_TYPES, nameIssues, onDeleteLabel } from "@/lib/table-designer";

const TYPE_LABEL = Object.fromEntries(COLUMN_TYPES.map((t) => [t.value, t.label]));

/** Nombre final (recortado) de una columna del borrador. */
const finalName = (c) => c.name.trim();

/** Columnas que seguirán existiendo después de guardar. */
export const liveColumns = (draft) => draft.columns.filter((c) => !c.deleted);

const liveNamesOf = (draft, keys) =>
  keys.map((k) => draft.columns.find((c) => c.key === k)).filter(Boolean);

// ── Estado de cada pieza ─────────────────────────────────────────────────────

/** ¿Cambió el tipo de una columna existente? */
const typeChanged = (c) =>
  !!c.original &&
  (c.type !== c.original.type ||
    (c.type === "other" && c.otherType.trim() !== (c.original.dataType ?? "")));

/** Nombre llano del tipo original, para "Type changed (was Text)". */
const originalTypeLabel = (o) => (o.type === "other" ? o.dataType : (TYPE_LABEL[o.type] ?? o.type));

/**
 * Etiquetas de una columna: `[{ tone, label }]`. `tone` es "success" (nueva),
 * "warning" (cambiada) o "danger" (se borra). Vacío si no cambió.
 */
export const columnTags = (c) => {
  if (!c.original) return [{ tone: "success", label: "New" }];
  if (c.deleted) return [{ tone: "danger", label: "Will be deleted" }];
  const o = c.original;
  const tags = [];
  if (finalName(c) !== o.name) tags.push({ tone: "warning", label: `Renamed (was ${o.name})` });
  if (typeChanged(c)) {
    tags.push({ tone: "warning", label: `Type changed (was ${originalTypeLabel(o)})` });
  }
  if (c.required !== o.required) {
    tags.push({ tone: "warning", label: c.required ? "Now required" : "Now optional" });
  }
  if (c.isKey !== o.isKey) {
    tags.push({ tone: "warning", label: c.isKey ? "Now part of the key" : "No longer the key" });
  }
  return tags;
};

/** Etiquetas de una relación. */
export const foreignKeyTags = (fk, table) => {
  if (!fk.original) return [{ tone: "success", label: "New" }];
  if (fk.deleted) return [{ tone: "danger", label: "Will be deleted" }];
  if (fk.onDelete !== fk.original.onDelete) {
    return [
      { tone: "warning", label: `Changed (was "${onDeleteLabel(fk.original.onDelete, table)}")` },
    ];
  }
  return [];
};

/** Etiquetas de un índice manual. */
export const indexTags = (ix) => {
  if (!ix.original) return [{ tone: "success", label: "New" }];
  if (ix.deleted) return [{ tone: "danger", label: "Will be deleted" }];
  return [];
};

const isSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

/** Claves internas de las columnas que forman la clave ahora y al abrir. */
const keySets = (draft) => ({
  now: liveColumns(draft)
    .filter((c) => c.isKey)
    .map((c) => c.key),
  before: draft.columns.filter((c) => c.original?.isKey).map((c) => c.key),
});

/** ¿Cambia la clave? El orden no cuenta: la clave va siempre en el orden de las columnas. */
export const keyChanged = (draft) => {
  const { now, before } = keySets(draft);
  return !isSet(now, before);
};

/** Cambios por pestaña y en total: `{ table, columns, relationships, indexes, total }`. */
export const changeCounts = (draft) => {
  const table = draft.original && draft.name.trim() !== draft.original.name ? 1 : 0;
  const columns = draft.columns.filter((c) => columnTags(c).length > 0).length;
  const relationships = draft.foreignKeys.filter((fk) => foreignKeyTags(fk).length > 0).length;
  const indexes = draft.indexes.filter((ix) => indexTags(ix).length > 0).length;
  return {
    table,
    columns,
    relationships,
    indexes,
    total: table + columns + relationships + indexes,
  };
};

/**
 * ¿Perdería algo cerrar la pestaña de este borrador? Al editar, si tiene
 * cambios; al crear, si se aparta de la tabla con la que empieza (`id` como
 * clave automática y nada más). Un borrador de edición sin cargar no tiene nada.
 */
export const hasUnsavedChanges = (draft) => {
  if (!draft) return false;
  if (draft.mode === "edit") return !!draft.original && changeCounts(draft).total > 0;
  if (draft.name?.trim() || draft.foreignKeys?.length || draft.indexes?.length) return true;
  const cols = draft.columns ?? [];
  if (cols.length !== 1) return cols.length > 0;
  const [c] = cols;
  return !(c.name === "id" && c.type === "auto_number" && c.required && c.isKey && !c.default);
};

/** "3 changes" / "1 change". */
export const changesLabel = (n) => `${n} change${n === 1 ? "" : "s"}`;

// ── Avisos y bloqueos ────────────────────────────────────────────────────────

/**
 * Tablas que enlazan a la clave actual (FK entrantes sobre las columnas de la
 * PK). Mientras haya alguna, la clave no se puede cambiar (fase 3).
 */
export const incomingKeyLinks = (definition) => {
  const pk = definition?.primary_key?.columns ?? [];
  if (!pk.length) return [];
  const tables = (definition.referenced_by ?? [])
    .filter((fk) => isSet(fk.columns, pk))
    .map((fk) =>
      fk.from_schema === definition.schema ? fk.from_table : `${fk.from_schema}.${fk.from_table}`,
    );
  return [...new Set(tables)];
};

/** Motivo por el que la clave está bloqueada, o null. */
export const keyLockReason = (definition) => {
  const links = incomingKeyLinks(definition);
  if (!links.length) return null;
  return `Other tables link to the key of ${definition.name} (${links.join(", ")}), so the key cannot be changed yet.`;
};

/** ¿Hace falta un valor para las filas que ya hay? Columna nueva y obligatoria. */
export const needsDefault = (c, hasRows) =>
  !c.original && !c.deleted && hasRows && c.required && !c.isKey && c.type !== "auto_number";

/**
 * Errores que se ven sin preguntar al servidor al editar, en frases llanas.
 * `hasRows`: la tabla tiene filas (o no se sabe), así que una columna nueva
 * obligatoria necesita un valor por defecto.
 */
export const editProblems = (draft, { hasRows = true } = {}) => {
  const problems = [];
  const tableIssue = nameIssues(draft.name, "table").error;
  if (tableIssue) problems.push(tableIssue);
  const table = draft.name.trim() || draft.original?.name || "the table";

  const seen = new Set();
  for (const c of liveColumns(draft)) {
    const issue = nameIssues(c.name, "column").error;
    if (issue) {
      problems.push(c.name ? issue : "Every column needs a name.");
      continue;
    }
    const name = finalName(c);
    if (seen.has(name)) problems.push(`There are two columns named ${name}.`);
    seen.add(name);
    if (c.type === "other" && !c.otherType.trim()) {
      problems.push(`Write the type of ${name}, for example varchar(20).`);
    }
    if (needsDefault(c, hasRows) && !c.default?.trim()) {
      problems.push(
        `${name} is required and ${table} already has rows: give it a value for the existing rows.`,
      );
    }
  }
  if (liveColumns(draft).length === 0) problems.push("A table needs at least one column.");

  const deletedKeys = new Set(draft.columns.filter((c) => c.deleted).map((c) => c.key));
  for (const fk of draft.foreignKeys.filter((f) => !f.deleted)) {
    const cols = liveNamesOf(draft, fk.columnKeys);
    if (cols.length !== fk.columnKeys.length || fk.columnKeys.some((k) => deletedKeys.has(k))) {
      problems.push(`The link to ${fk.refTable} uses a column that will be deleted.`);
      continue;
    }
    if (fk.onDelete === "set_null" && cols.some((c) => c.required || c.isKey)) {
      problems.push(
        `${cols.map(finalName).join(" and ")} is required, so it cannot be left empty when the linked row in ${fk.refTable} is deleted.`,
      );
    }
  }
  for (const ix of draft.indexes.filter((i) => !i.deleted)) {
    if (ix.columnKeys.some((k) => deletedKeys.has(k))) {
      const names = liveNamesOf(draft, ix.columnKeys).map(finalName).join(" + ");
      problems.push(`The index on ${names} uses a column that will be deleted.`);
    }
  }
  return [...new Set(problems)];
};

// ── Operaciones ──────────────────────────────────────────────────────────────

const fkSpec = (draft, fk, name) => ({
  ...(name ? { name } : {}),
  columns: liveNamesOf(draft, fk.columnKeys).map(finalName),
  ref_schema: fk.refSchema,
  ref_table: fk.refTable,
  ref_columns: fk.refColumns,
  on_delete: fk.onDelete,
});

/**
 * Lista de cambios `alter_table` del borrador. Según el contrato del backend,
 * `drop_column` y `rename_column.from` usan el nombre actual y todo lo demás
 * el nombre final. El orden de ejecución lo decide el backend.
 */
export const alterTableChanges = (draft) => {
  const changes = [];
  const o = draft.original;
  if (o && draft.name.trim() !== o.name)
    changes.push({ action: "rename_table", to: draft.name.trim() });

  for (const c of draft.columns) {
    if (!c.original) {
      if (c.deleted) continue;
      changes.push({
        action: "add_column",
        name: finalName(c),
        type: apiType(c),
        required: c.isKey || c.type === "auto_number" ? true : c.required,
        default: c.type !== "auto_number" && c.default?.trim() ? c.default : null,
      });
      continue;
    }
    if (c.deleted) {
      changes.push({ action: "drop_column", name: c.original.name });
      continue;
    }
    const name = finalName(c);
    if (name !== c.original.name) {
      changes.push({ action: "rename_column", from: c.original.name, to: name });
    }
    const alter = {};
    if (typeChanged(c)) alter.type = apiType(c);
    if (c.required !== c.original.required) alter.required = c.required;
    if (Object.keys(alter).length) changes.push({ action: "alter_column", name, ...alter });
  }

  if (keyChanged(draft)) {
    changes.push({
      action: "set_primary_key",
      columns: liveColumns(draft)
        .filter((c) => c.isKey)
        .map(finalName),
    });
  }

  for (const fk of draft.foreignKeys) {
    if (!fk.original) {
      if (!fk.deleted) changes.push({ action: "add_foreign_key", ...fkSpec(draft, fk) });
      continue;
    }
    if (fk.deleted) {
      changes.push({ action: "drop_constraint", name: fk.original.name });
    } else if (fk.onDelete !== fk.original.onDelete) {
      // PostgreSQL no cambia el ON DELETE de una FK: se quita y se vuelve a
      // crear con el mismo nombre, en la misma transacción
      changes.push({ action: "drop_constraint", name: fk.original.name });
      changes.push({ action: "add_foreign_key", ...fkSpec(draft, fk, fk.original.name) });
    }
  }

  for (const ix of draft.indexes) {
    if (!ix.original) {
      if (!ix.deleted) {
        changes.push({
          action: "create_index",
          columns: liveNamesOf(draft, ix.columnKeys).map(finalName),
          unique: ix.unique,
        });
      }
    } else if (ix.deleted) {
      changes.push({ action: "drop_index", name: ix.original.name });
    }
  }
  return changes;
};

/** Operaciones de `/ddl/preview` y `/ddl/apply`, o null si no hay nada que guardar. */
export const alterTableOperations = (draft) => {
  if (!draft.original) return null;
  const changes = alterTableChanges(draft);
  if (!changes.length) return null;
  return [
    { op: "alter_table", schema: draft.original.schema, table: draft.original.name, changes },
  ];
};

// ── Quitar y deshacer ────────────────────────────────────────────────────────

/**
 * Quita una columna. Si ya existía se marca para borrar, y sus relaciones e
 * índices con ella (PostgreSQL se los llevaría igualmente); si era nueva
 * desaparece del borrador con lo que dependía de ella.
 */
export const removeColumn = (draft, key) => {
  const column = draft.columns.find((c) => c.key === key);
  if (!column) return draft;
  const uses = (item) => item.columnKeys.includes(key);
  const dropDependent = (items) =>
    items
      .filter((it) => it.original || !uses(it))
      .map((it) => (it.original && uses(it) ? { ...it, deleted: true } : it));
  return {
    ...draft,
    columns: column.original
      ? draft.columns.map((c) => (c.key === key ? { ...c, deleted: true } : c))
      : draft.columns.filter((c) => c.key !== key),
    foreignKeys: dropDependent(draft.foreignKeys),
    indexes: dropDependent(draft.indexes),
  };
};

/** Deja una columna como estaba al abrir (una nueva se quita). */
export const undoColumn = (draft, key) => {
  const column = draft.columns.find((c) => c.key === key);
  if (!column?.original) return removeColumn(draft, key);
  const o = column.original;
  return {
    ...draft,
    columns: draft.columns.map((c) =>
      c.key === key
        ? {
            ...c,
            name: o.name,
            type: o.type,
            otherType: o.type === "other" ? o.dataType : "",
            required: o.required,
            isKey: o.isKey,
            default: "",
            deleted: false,
          }
        : c,
    ),
  };
};

/** Quita una relación (las existentes se marcan para borrar). */
export const removeForeignKey = (draft, key) => ({
  ...draft,
  foreignKeys: draft.foreignKeys
    .filter((fk) => fk.key !== key || fk.original)
    .map((fk) => (fk.key === key ? { ...fk, deleted: true } : fk)),
});

/** Deja una relación como estaba (una nueva se quita). */
export const undoForeignKey = (draft, key) => ({
  ...draft,
  foreignKeys: draft.foreignKeys
    .filter((fk) => fk.key !== key || fk.original)
    .map((fk) => (fk.key === key ? { ...fk, deleted: false, onDelete: fk.original.onDelete } : fk)),
});

/** Quita un índice manual (los existentes se marcan para borrar). */
export const removeIndex = (draft, key) => ({
  ...draft,
  indexes: draft.indexes
    .filter((ix) => ix.key !== key || ix.original)
    .map((ix) => (ix.key === key ? { ...ix, deleted: true } : ix)),
});

/** Deja un índice como estaba (uno nuevo se quita). */
export const undoIndex = (draft, key) => ({
  ...draft,
  indexes: draft.indexes
    .filter((ix) => ix.key !== key || ix.original)
    .map((ix) => (ix.key === key ? { ...ix, deleted: false } : ix)),
});

/** Deja el nombre de la tabla como estaba. */
export const undoRename = (draft) => ({ ...draft, name: draft.original?.name ?? draft.name });

// ── Comprobaciones de datos ("Check now") ────────────────────────────────────

/**
 * Comprobación de `/ddl/check` para una columna existente que pasa a ser
 * obligatoria: cuenta las filas vacías. null si no hace falta.
 */
export const requiredCheck = (draft, c) =>
  c.original && !c.deleted && c.required && !c.original.required
    ? {
        kind: "nulls",
        schema: draft.original.schema,
        table: draft.original.name,
        column: c.original.name,
      }
    : null;

/** Nombres actuales (antes de guardar) de unas columnas, o null si alguna es nueva. */
const currentNames = (draft, keys) => {
  const cols = keys.map((k) => draft.columns.find((c) => c.key === k));
  return cols.every((c) => c?.original) ? cols.map((c) => c.original.name) : null;
};

/** Comprobación de duplicados para un índice "No duplicates" nuevo sobre columnas existentes. */
export const uniqueCheck = (draft, ix) => {
  if (ix.original || ix.deleted || !ix.unique) return null;
  const columns = currentNames(draft, ix.columnKeys);
  return columns
    ? { kind: "duplicates", schema: draft.original.schema, table: draft.original.name, columns }
    : null;
};

/** Comprobación de duplicados para una clave nueva hecha solo de columnas existentes. */
export const keyCheck = (draft) => {
  if (!draft.original || !keyChanged(draft)) return null;
  const keys = keySets(draft).now;
  const columns = keys.length ? currentNames(draft, keys) : null;
  return columns
    ? { kind: "duplicates", schema: draft.original.schema, table: draft.original.name, columns }
    : null;
};

/** Comprobación de huérfanos para una relación nueva sobre columnas existentes. */
export const linkCheck = (draft, fk) => {
  if (fk.original || fk.deleted) return null;
  const columns = currentNames(draft, fk.columnKeys);
  return columns
    ? {
        kind: "orphans",
        schema: draft.original.schema,
        table: draft.original.name,
        columns,
        ref_schema: fk.refSchema,
        ref_table: fk.refTable,
        ref_columns: fk.refColumns,
      }
    : null;
};

// ── Índices automáticos al editar ────────────────────────────────────────────

/**
 * Nombre que tiene ahora en el borrador una columna que en la tabla se llama
 * `originalName`: lo que viene de la definición (índices, FK entrantes) usa
 * los nombres de la tabla, pero un rename pendiente debe verse ya. Una columna
 * borrada (o con el nombre a medio escribir) conserva el nombre original.
 */
export const currentColumnName = (draft, originalName) => {
  const column = draft.columns.find((c) => c.original?.name === originalName);
  if (!column || column.deleted) return originalName;
  return column.name.trim() || originalName;
};

const AUTOMATIC_LABEL = {
  key: "Automatic · key",
  unique: "Automatic · no duplicates",
  relationship: "Automatic · relationship",
};

/**
 * Índices que el usuario no quita desde aquí: los automáticos que ya existen
 * (clave, UNIQUE, relaciones), los avanzados (solo lectura, con su
 * definición) y los que se crearán solos por una clave o relación nueva.
 * `[{ key, label, columns, isNew, gone }]`; `gone` si se va con un cambio.
 */
export const editAutomaticIndexes = (draft, definition) => {
  const deletedNames = new Set(draft.columns.filter((c) => c.deleted).map((c) => c.original.name));
  const current = (name) => currentColumnName(draft, name);
  const pkChanged = keyChanged(draft);
  const result = [];
  for (const ix of definition?.indexes ?? []) {
    if (!ix.automatic && !ix.advanced && !ix.primary) continue;
    const isKey = ix.primary || ix.automatic === "key";
    result.push({
      key: `def:${ix.name}`,
      label: ix.advanced
        ? `Advanced · ${ix.definition}`
        : (AUTOMATIC_LABEL[ix.automatic] ?? "Automatic"),
      columns: ix.columns.map(current).join(" + "),
      isNew: false,
      gone: (isKey && pkChanged) || ix.columns.some((c) => deletedNames.has(c)),
    });
  }
  const live = liveColumns(draft);
  const nameOf = (k) => live.find((c) => c.key === k)?.name.trim();
  const keyNow = keySets(draft).now;
  if (pkChanged && keyNow.length) {
    result.push({
      key: "auto:key",
      label: AUTOMATIC_LABEL.key,
      columns: keyNow.map(nameOf).join(" + "),
      isNew: true,
      gone: false,
    });
  }
  // Una relación nueva crea su índice si nada lo cubre ya (mismo criterio que el backend)
  const covers = (cols, fkCols) => fkCols.every((c, i) => cols[i] === c);
  const indexed = [
    keyNow.map(nameOf),
    ...(definition?.indexes ?? [])
      .filter((ix) => !ix.advanced && !ix.primary && !ix.columns.some((c) => deletedNames.has(c)))
      .map((ix) => ix.columns.map(current)),
    ...draft.indexes.filter((ix) => !ix.deleted).map((ix) => ix.columnKeys.map(nameOf)),
  ];
  for (const fk of draft.foreignKeys) {
    if (fk.original || fk.deleted || !fk.columnKeys.length) continue;
    const cols = fk.columnKeys.map(nameOf);
    if (indexed.some((ix) => covers(ix, cols))) continue;
    indexed.push(cols);
    result.push({
      key: `auto:${fk.key}`,
      label: AUTOMATIC_LABEL.relationship,
      columns: cols.join(" + "),
      isNew: true,
      gone: false,
    });
  }
  return result;
};
