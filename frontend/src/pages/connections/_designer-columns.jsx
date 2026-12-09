// Pestaña Columns del diseñador de tablas (/connections/:id, pestañas "New
// table" y "<tabla> · edit"), docs/table-designer.md §3 y §5: cada columna con
// sus cuatro datos (nombre, tipo, obligatoria y clave), la × para quitarla y
// "+ Add column". Al editar, cada fila cambiada lleva sus etiquetas y Undo, una
// columna nueva obligatoria pide el valor de las filas que ya hay, y marcar
// Required en una columna existente ofrece "Check now". Solo pinta y avisa: el
// borrador es de `_table-designer.jsx`.
import { Plus, X } from "lucide-react";
import { Button, Checkbox, Input, Select, Table, Text } from "@/components/ui";
import { COLUMN_TYPES, newColumn, snakeCaseSuggestion, typeLabel } from "@/lib/table-designer";
import {
  columnTags,
  keyCheck,
  needsDefault,
  removeColumn,
  requiredCheck,
  undoColumn,
} from "@/lib/table-designer-edit";
import { ChangeTags, CheckNow } from "./_designer-row-status";
import styles from "@/css/table-designer.module.css";

const TYPE_OPTIONS = COLUMN_TYPES.map((t) => ({ value: t.value, label: t.label }));
// Una columna que ya existe no puede pasar a número automático (el backend lo rechaza)
const EDIT_TYPE_OPTIONS = TYPE_OPTIONS.filter((t) => t.value !== "auto_number");

/**
 * - `draft` / `onChange(draft)`: el borrador entero; cada cambio devuelve uno nuevo.
 * - `disabled`: solo lectura (conexión de solo lectura o sin permiso sobre la tabla).
 * - `edit`: solo al editar una tabla existente, `{ projectId, hasRows, keyLock }`.
 *   `hasRows`: la tabla tiene filas (una columna nueva obligatoria necesita
 *   valor); `keyLock`: motivo por el que la clave no se puede cambiar, o null.
 */
export const DesignerColumns = ({ draft, onChange, disabled = false, edit = null }) => {
  const update = (key, patch) =>
    onChange({
      ...draft,
      columns: draft.columns.map((c) => (c.key === key ? { ...c, ...patch } : c)),
    });

  // Al crear, quitar una columna se lleva sus relaciones e índices; al editar,
  // una que ya existe queda tachada (y lo que depende de ella también)
  const remove = (key) => onChange(removeColumn(draft, key));

  const add = () => onChange({ ...draft, columns: [...draft.columns, newColumn()] });

  const keyLock = edit?.keyLock ?? null;

  const columns = [
    {
      key: "name",
      header: "Column",
      render: (c) => {
        if (c.deleted) {
          return (
            <div className={`${styles.cell} ${styles.nameCell}`}>
              <span className={styles.deletedName}>
                <del>{c.original.name}</del>
              </span>
              <ChangeTags
                tags={columnTags(c)}
                disabled={disabled}
                onUndo={() => onChange(undoColumn(draft, c.key))}
              />
            </div>
          );
        }
        // Al editar solo se sugiere snake_case para un nombre nuevo o cambiado
        const suggestion =
          c.original && c.name === c.original.name ? null : snakeCaseSuggestion(c.name);
        return (
          <div className={`${styles.cell} ${styles.nameCell}`}>
            <Input
              className={styles.mono}
              value={c.name}
              placeholder="column_name"
              aria-label="Column name"
              disabled={disabled}
              onChange={(e) => update(c.key, { name: e.target.value })}
              hint={suggestion ? `Use ${suggestion}?` : undefined}
            />
            {edit && (
              <ChangeTags
                tags={columnTags(c)}
                disabled={disabled}
                onUndo={() => onChange(undoColumn(draft, c.key))}
              />
            )}
          </div>
        );
      },
    },
    {
      key: "type",
      header: "Type",
      render: (c) => {
        if (c.deleted) {
          return (
            <span className={styles.deletedType}>
              <Text variant="hint">{typeLabel(c)}</Text>
            </span>
          );
        }
        // Un número automático que ya existe es una identidad o un serial: su tipo no se toca aquí
        const lockedAuto = !!c.original && c.original.type === "auto_number";
        const options = edit && c.original ? EDIT_TYPE_OPTIONS : TYPE_OPTIONS;
        return (
          <div className={`${styles.cell} ${styles.typeCell}`}>
            <Select
              id={`type-${c.key}`}
              options={lockedAuto ? TYPE_OPTIONS : options}
              value={c.type}
              disabled={disabled || lockedAuto}
              onChange={(e) => {
                const type = e.target.value;
                // Un número automático siempre está relleno
                update(c.key, type === "auto_number" ? { type, required: true } : { type });
              }}
            />
            {c.type === "other" && (
              <Input
                className={styles.mono}
                value={c.otherType}
                placeholder="varchar(20)"
                aria-label="PostgreSQL type"
                disabled={disabled}
                onChange={(e) => update(c.key, { otherType: e.target.value })}
              />
            )}
            {lockedAuto && (
              <Text variant="hint" as="div">
                Automatic numbers keep their type.
              </Text>
            )}
          </div>
        );
      },
    },
    {
      key: "required",
      header: "Required",
      shrink: true,
      render: (c) => {
        if (c.deleted) return null;
        // La clave y el número automático nunca pueden quedar vacíos
        const forced = c.isKey || c.type === "auto_number";
        const check = edit ? requiredCheck(draft, c) : null;
        const wantsDefault = needsDefault(c, edit?.hasRows);
        return (
          <div className={styles.checkCell}>
            <Checkbox
              checked={forced || c.required}
              disabled={disabled || forced}
              aria-label={`${c.name || "Column"} is required`}
              onChange={(v) => update(c.key, { required: v })}
            />
            {wantsDefault && (
              <div className={styles.defaultField}>
                <Input
                  value={c.default ?? ""}
                  placeholder="Value for existing rows"
                  aria-label={`Value of ${c.name || "the column"} for existing rows`}
                  disabled={disabled}
                  onChange={(e) => update(c.key, { default: e.target.value })}
                  hint={
                    c.default?.trim()
                      ? `Existing rows will get ${c.default}`
                      : "The table has rows: they need a value."
                  }
                />
              </div>
            )}
            {check && !disabled && (
              <CheckNow key={JSON.stringify(check)} projectId={edit.projectId} check={check} />
            )}
          </div>
        );
      },
    },
    {
      key: "key",
      header: "Key",
      shrink: true,
      render: (c) =>
        c.deleted ? null : (
          <div className={styles.checkCell}>
            <Checkbox
              checked={c.isKey}
              disabled={disabled || !!keyLock}
              aria-label={`${c.name || "Column"} is part of the key`}
              onChange={(v) =>
                update(c.key, v ? { isKey: true, required: true } : { isKey: false })
              }
            />
          </div>
        ),
    },
    {
      key: "actions",
      header: "",
      shrink: true,
      render: (c) => {
        if (c.deleted) return null;
        // Quitar una columna de la clave también cambia la clave
        const locked = !!keyLock && !!c.original?.isKey;
        return (
          <Button
            variant={8}
            label={locked ? keyLock : `Remove ${c.name || "this column"}`}
            disabled={disabled || locked}
            onClick={() => remove(c.key)}
          >
            <X size={14} />
          </Button>
        );
      },
    },
  ];

  const keyCount = draft.columns.filter((c) => c.isKey && !c.deleted).length;
  const newKeyCheck = edit ? keyCheck(draft) : null;

  // Tinte de la fila al editar: el color de su etiqueta
  const rowClassName = (c) => {
    if (!edit) return "";
    if (c.deleted) return styles.rowDeleted;
    if (!c.original) return styles.rowNew;
    return columnTags(c).length > 0 ? styles.rowChanged : "";
  };

  return (
    <>
      <Table
        variant={2}
        columns={columns}
        data={draft.columns}
        keyExtractor={(c) => c.key}
        rowClassName={rowClassName}
        emptyMessage="No columns yet."
      />
      <div className={styles.tableNotes}>
        {keyCount > 1 && (
          <Text variant="hint">
            The key is made of {keyCount} columns together: each combination must be unique.
          </Text>
        )}
        {keyLock && !disabled && <Text variant="hint">{keyLock}</Text>}
        {newKeyCheck && !disabled && (
          <div className={styles.check}>
            <Text variant="hint" as="span">
              The new key cannot have repeated values.
            </Text>
            <CheckNow
              key={JSON.stringify(newKeyCheck)}
              projectId={edit.projectId}
              check={newKeyCheck}
            />
          </div>
        )}
      </div>
      <Button variant={7} className={styles.addRow} onClick={add} disabled={disabled}>
        <Plus size={13} />
        Add column
      </Button>
    </>
  );
};
