// Pestaña Indexes del diseñador de tablas (/connections/:id),
// docs/table-designer.md §3: los índices automáticos en gris (clave y
// relaciones, que se crean solos), los manuales con su ×, y la frase para
// añadir uno ("Search faster by [columna] + column ☐ No duplicates · Add").
// Lo avanzado (método, WHERE, DESC) queda fuera de esta versión: al editar,
// los índices avanzados que ya existen se enseñan en gris con su definición.
// Al editar (§5), los manuales que ya existen se quitan con Undo y un "No
// duplicates" nuevo sobre columnas con datos ofrece "Check now".
import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Button, Checkbox, Select } from "@/components/ui";
import { automaticIndexes, columnNames, newIndex } from "@/lib/table-designer";
import {
  editAutomaticIndexes,
  indexTags,
  removeIndex,
  undoIndex,
  uniqueCheck,
} from "@/lib/table-designer-edit";
import { ChangeTags, CheckNow } from "./_designer-row-status";
import styles from "@/css/table-designer.module.css";

/**
 * - `draft` / `onChange(draft)`: el borrador entero.
 * - `disabled`: solo lectura.
 * - `edit`: solo al editar una tabla existente, `{ projectId, definition }`.
 */
export const DesignerIndexes = ({ draft, onChange, disabled = false, edit = null }) => {
  // Columnas de la frase de añadir: empieza con un hueco y "+ column" añade otro
  const [pending, setPending] = useState([""]);
  const [unique, setUnique] = useState(false);

  // Al crear salen del borrador; al editar, de la tabla más lo que añadan los cambios
  const automatic = edit
    ? editAutomaticIndexes(draft, edit.definition)
    : automaticIndexes(draft).map((ix) => ({
        key: ix.key,
        label: ix.label,
        columns: columnNames(draft, ix.columnKeys),
        isNew: false,
        gone: false,
      }));
  const columnOptions = draft.columns
    .filter((c) => !c.deleted && c.name.trim())
    .map((c) => ({ value: c.key, label: c.name }));
  const chosen = pending.filter(Boolean);

  const add = () => {
    if (chosen.length === 0) return;
    onChange({
      ...draft,
      indexes: [...draft.indexes, newIndex({ columnKeys: [...new Set(chosen)], unique })],
    });
    setPending([""]);
    setUnique(false);
  };

  // Uno que ya existe queda tachado hasta guardar; uno nuevo se quita
  const remove = (key) => onChange(removeIndex(draft, key));

  const autoClass = (ix) =>
    `${styles.line} ${styles.muted} ${ix.gone ? styles.rowDeleted : ix.isNew ? styles.rowNew : ""}`;
  const manualClass = (ix, tags) => {
    if (!edit) return styles.line;
    if (ix.deleted) return `${styles.line} ${styles.rowDeleted}`;
    if (!ix.original) return `${styles.line} ${styles.rowNew}`;
    return tags.length > 0 ? `${styles.line} ${styles.rowChanged}` : styles.line;
  };

  return (
    <>
      <p className={styles.lead}>
        Indexes make searching by a column faster. The automatic ones are created for you.
      </p>

      <div className={styles.list}>
        {automatic.map((ix) => (
          <div key={ix.key} className={autoClass(ix)}>
            <span className={styles.path}>
              {ix.gone ? (
                <del>{ix.columns}</del>
              ) : (
                <span className={styles.definition} title={ix.columns}>
                  {ix.columns}
                </span>
              )}
            </span>
            {ix.isNew && <ChangeTags tags={[{ tone: "success", label: "New" }]} />}
            {ix.gone && <ChangeTags tags={[{ tone: "danger", label: "Will be removed" }]} />}
            <span className={`${styles.lineMeta} ${styles.definition}`} title={ix.label}>
              {ix.label}
            </span>
          </div>
        ))}

        {draft.indexes.map((ix) => {
          const tags = edit ? indexTags(ix) : [];
          const undo = () => onChange(undoIndex(draft, ix.key));
          const check = edit ? uniqueCheck(draft, ix) : null;
          return (
            <div key={ix.key} className={manualClass(ix, tags)}>
              <span className={styles.path}>
                {ix.deleted ? (
                  <del>{columnNames(draft, ix.columnKeys)}</del>
                ) : (
                  columnNames(draft, ix.columnKeys)
                )}
              </span>
              {ix.unique && <span className={styles.lineMeta}>No duplicates</span>}
              <ChangeTags tags={tags} disabled={disabled} onUndo={undo} />
              {!ix.deleted && (
                <Button
                  variant={8}
                  label={`Remove the index on ${columnNames(draft, ix.columnKeys)}`}
                  disabled={disabled}
                  onClick={() => remove(ix.key)}
                >
                  <X size={14} />
                </Button>
              )}
              <div className={styles.lineNotes}>
                {check && !disabled && (
                  <CheckNow key={JSON.stringify(check)} projectId={edit.projectId} check={check} />
                )}
              </div>
            </div>
          );
        })}
      </div>

      {!disabled && (
        <div className={styles.composer}>
          <span>Search faster by</span>
          {pending.map((value, i) => (
            <Select
              key={i}
              id={`index-column-${i}`}
              className={styles.composerSelect}
              placeholder="column"
              options={columnOptions}
              value={value}
              onChange={(e) => setPending((p) => p.map((v, j) => (j === i ? e.target.value : v)))}
            />
          ))}
          <Button
            variant={7}
            onClick={() => setPending((p) => [...p, ""])}
            disabled={pending.some((v) => !v)}
          >
            <Plus size={13} />
            column
          </Button>
          <Checkbox checked={unique} onChange={setUnique} label="No duplicates" />
          <Button
            variant={2}
            className={styles.composerPush}
            onClick={add}
            disabled={chosen.length === 0}
          >
            Add
          </Button>
        </div>
      )}
    </>
  );
};
