// Pestaña Relationships del diseñador de tablas (/connections/:id),
// docs/table-designer.md §3: una línea por relación ("customer_id →
// customers") con qué pasa al borrar la fila enlazada, la frase para añadir
// una ("[columna] links to [tabla] · Add") y, en solo lectura, las tablas que
// enlazan a esta. Cada relación apunta a la clave de la tabla destino, que da
// `/ddl/tables`; solo se ofrecen tablas con una clave de una columna. Al editar
// (§5), las relaciones que ya existen se pueden cambiar o quitar con Undo, y
// una nueva sobre una columna con datos ofrece "Check now".
import { useState } from "react";
import { ArrowRight, X } from "lucide-react";
import { Alert, Button, Select, Text } from "@/components/ui";
import {
  ON_DELETE,
  columnNames,
  newForeignKey,
  onDeleteLabel,
  singular,
  typeMismatch,
} from "@/lib/table-designer";
import {
  currentColumnName,
  foreignKeyTags,
  linkCheck,
  removeForeignKey,
  undoForeignKey,
} from "@/lib/table-designer-edit";
import { ChangeTags, CheckNow } from "./_designer-row-status";
import styles from "@/css/table-designer.module.css";

// Valor de una tabla destino en el desplegable: schema y nombre sin ambigüedad
// aunque lleven puntos.
const refValue = (schema, name) => JSON.stringify([schema, name]);

/**
 * - `draft` / `onChange(draft)`: el borrador entero.
 * - `refTables`: tablas de `/ddl/tables` (`{ schema, name, key_columns, can_reference }`).
 * - `referencedBy`: FK entrantes de la definición (edición); vacío al crear.
 * - `disabled`: solo lectura.
 * - `edit`: solo al editar una tabla existente, `{ projectId }`.
 */
export const DesignerRelationships = ({
  draft,
  onChange,
  refTables = [],
  refTablesError,
  referencedBy = [],
  disabled = false,
  edit = null,
}) => {
  const [columnKey, setColumnKey] = useState("");
  const [target, setTarget] = useState("");

  // Una relación de una columna necesita una clave de una columna en el destino
  const linkable = refTables.filter((t) => t.can_reference && t.key_columns?.length === 1);
  const tableLabel = (t) => (t.schema === draft.schema ? t.name : `${t.schema}.${t.name}`);
  const findTable = (schema, name) => refTables.find((t) => t.schema === schema && t.name === name);
  const columnOf = (key) => draft.columns.find((c) => c.key === key);
  const thisTable = draft.name || "this table";

  const pendingTable = target ? JSON.parse(target) : null;
  const pendingRef = pendingTable && findTable(pendingTable[0], pendingTable[1]);
  const pendingWarning =
    columnKey && pendingRef
      ? typeMismatch(columnOf(columnKey), pendingRef.key_columns[0], pendingRef.name)
      : null;

  const add = () => {
    if (!columnKey || !pendingRef) return;
    onChange({
      ...draft,
      foreignKeys: [
        ...draft.foreignKeys,
        newForeignKey({
          columnKeys: [columnKey],
          refSchema: pendingRef.schema,
          refTable: pendingRef.name,
          refColumns: pendingRef.key_columns.map((k) => k.name),
        }),
      ],
    });
    setColumnKey("");
    setTarget("");
  };

  const update = (key, patch) =>
    onChange({
      ...draft,
      foreignKeys: draft.foreignKeys.map((fk) => (fk.key === key ? { ...fk, ...patch } : fk)),
    });

  // Una relación que ya existe queda tachada hasta guardar; una nueva se quita
  const remove = (key) => onChange(removeForeignKey(draft, key));

  // Columnas que se pueden enlazar: las que seguirán existiendo
  const linkColumns = draft.columns.filter((c) => !c.deleted && c.name.trim());

  // Tinte de la línea al editar: el color de su etiqueta
  const lineClass = (fk, tags) => {
    if (!edit) return styles.line;
    if (fk.deleted) return `${styles.line} ${styles.rowDeleted}`;
    if (!fk.original) return `${styles.line} ${styles.rowNew}`;
    return tags.length > 0 ? `${styles.line} ${styles.rowChanged}` : styles.line;
  };

  return (
    <>
      <p className={styles.lead}>
        {draft.foreignKeys.length === 0
          ? "No links yet. Link a column to another table to keep their rows connected."
          : "A linked column can only hold values that exist in the other table."}
      </p>
      <div className={styles.list}>
        {draft.foreignKeys.map((fk) => {
          const cols = fk.columnKeys.map(columnOf).filter(Boolean);
          // "Leave it empty" solo vale si todas las columnas pueden quedar vacías
          const anyRequired = cols.some((c) => c.required || c.isKey || c.type === "auto_number");
          // Se ve deshabilitada (con el porqué debajo) en vez de desaparecer
          const options = ON_DELETE.map((v) => ({
            value: v,
            label: onDeleteLabel(v, thisTable),
            disabled: v === "set_null" && anyRequired && fk.onDelete !== "set_null",
          }));
          const ref = findTable(fk.refSchema, fk.refTable);
          const warning =
            cols.length === 1 && ref && !fk.original
              ? typeMismatch(cols[0], ref.key_columns[0], ref.name)
              : null;
          const target =
            fk.refSchema === draft.schema ? fk.refTable : `${fk.refSchema}.${fk.refTable}`;
          // Las de una partición vienen de la tabla padre: se cambian allí
          const inherited = !!fk.original?.inherited;
          const tags = edit ? foreignKeyTags(fk, thisTable) : [];
          const undo = () => onChange(undoForeignKey(draft, fk.key));
          if (fk.deleted) {
            return (
              <div key={fk.key} className={lineClass(fk, tags)}>
                <span className={styles.path}>
                  <del>
                    {columnNames(draft, fk.columnKeys)} → {target}
                  </del>
                </span>
                <ChangeTags tags={tags} disabled={disabled} onUndo={undo} />
              </div>
            );
          }
          const check = edit ? linkCheck(draft, fk) : null;
          return (
            <div key={fk.key} className={lineClass(fk, tags)}>
              <span className={styles.path}>
                <span>{columnNames(draft, fk.columnKeys)}</span>
                <ArrowRight size={14} aria-label="links to" />
                <span>{target}</span>
              </span>
              <span className={styles.onDelete}>
                If a {singular(fk.refTable)} is deleted
                <Select
                  id={`on-delete-${fk.key}`}
                  className={styles.onDeleteSelect}
                  options={options}
                  value={fk.onDelete}
                  disabled={disabled || inherited}
                  onChange={(e) => update(fk.key, { onDelete: e.target.value })}
                />
              </span>
              <ChangeTags tags={tags} disabled={disabled} onUndo={undo} />
              <Button
                variant={8}
                label={
                  inherited
                    ? "This link comes from the parent table and must be changed there."
                    : `Remove the link to ${fk.refTable}`
                }
                disabled={disabled || inherited}
                onClick={() => remove(fk.key)}
              >
                <X size={14} />
              </Button>
              <div className={styles.lineNotes}>
                {check && !disabled && (
                  <CheckNow key={JSON.stringify(check)} projectId={edit.projectId} check={check} />
                )}
                {anyRequired && fk.onDelete === "set_null" && (
                  <Alert tone="error">
                    {columnNames(draft, fk.columnKeys)} is required, so it cannot be left empty.
                    Choose another option or make it optional.
                  </Alert>
                )}
                {anyRequired && fk.onDelete !== "set_null" && (
                  <Text variant="hint" as="div">
                    &quot;Leave it empty&quot; needs an optional column.
                  </Text>
                )}
                {warning && <Alert tone="warning">{warning}</Alert>}
              </div>
            </div>
          );
        })}
      </div>

      {!disabled && (
        <div className={styles.composer}>
          <Select
            id="link-column"
            className={styles.composerSelect}
            placeholder="column"
            options={linkColumns.map((c) => ({ value: c.key, label: c.name }))}
            value={columnKey}
            onChange={(e) => setColumnKey(e.target.value)}
          />
          <span>links to</span>
          <Select
            id="link-table"
            className={styles.composerSelect}
            placeholder="table"
            searchable
            options={linkable.map((t) => ({
              value: refValue(t.schema, t.name),
              label: tableLabel(t),
            }))}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          />
          <Button
            variant={2}
            className={styles.composerPush}
            onClick={add}
            disabled={!columnKey || !pendingRef}
          >
            Add
          </Button>
          <div className={styles.composerNotes}>
            {pendingWarning && <Alert tone="warning">{pendingWarning}</Alert>}
            {refTablesError && <Alert tone="error">{refTablesError}</Alert>}
            {!refTablesError && linkable.length === 0 && (
              <Text variant="hint" as="div">
                There are no tables with a single-column key to link to yet.
              </Text>
            )}
          </div>
        </div>
      )}

      <div className={styles.section}>
        <p className={styles.sectionTitle}>Tables that link to {thisTable}</p>
        {referencedBy.length === 0 ? (
          <Text variant="hint">No tables link to {thisTable}.</Text>
        ) : (
          <ul className={styles.refList}>
            {referencedBy.map((r) => (
              <li key={`${r.from_schema}.${r.from_table}.${r.name}`}>
                {r.from_schema === draft.schema ? r.from_table : `${r.from_schema}.${r.from_table}`}
                .{r.from_columns.join(" + ")} →{" "}
                {r.columns.map((c) => currentColumnName(draft, c)).join(" + ")}
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
};
