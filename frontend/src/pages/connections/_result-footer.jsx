// Pie de la rejilla de resultados del editor SQL (/connections/:id): filas y
// tiempo, la celda o el rango seleccionado, los cambios pendientes, guardar a
// CSV o JSON y, en la pestaña de una tabla, Add row, Apply y Edit table. Está
// aparte de `_query-result-view.jsx` para que la rejilla no pase de tamaño; el
// guardado a fichero vive aquí porque solo lo usa el pie.
import { useEffect, useState } from "react";
import { ArrowUp, Download, Lock, Plus, Table2 } from "lucide-react";
import { Alert, Button, Badge, Text } from "@/components/ui";
import { useAuth } from "@/contexts/auth-context";
import { excelCol } from "./_query-utils";
import { saveResult } from "./_result-export";

/**
 * - `result`: el resultado que se enseña; `tableName` da nombre al fichero.
 * - `sel`: selección de la rejilla (`{ r0, c0, r1, c1 }`) o null.
 * - `pending`: recuentos `{ inserts, edits, deletes }` de cambios sin aplicar.
 * - `editable` / `readOnly`: si se puede editar la tabla o la conexión es de solo lectura.
 * - `onAddRow`, `onApply`: acciones de edición; `onEditTable` abre el diseñador.
 */
export const ResultFooter = ({
  result,
  tableName,
  sel,
  pending,
  readOnly,
  editable,
  onAddRow,
  onApply,
  onEditTable,
}) => {
  // Guardado a CSV/JSON. En escritorio la petición espera al diálogo nativo:
  // `saving` deshabilita los botones y `savedPath` avisa de dónde quedó.
  const { desktop } = useAuth();
  const [saving, setSaving] = useState(false);
  const [savedPath, setSavedPath] = useState(null);
  const [saveError, setSaveError] = useState(null);

  // El aviso de la ruta guardada se retira solo al cabo de unos segundos
  useEffect(() => {
    if (!savedPath) return;
    const t = setTimeout(() => setSavedPath(null), 6000);
    return () => clearTimeout(t);
  }, [savedPath]);

  const handleSave = async (format) => {
    setSaving(true);
    setSavedPath(null);
    setSaveError(null);
    try {
      const r = await saveResult(result, format, tableName, { desktop });
      if (r.saved && r.path) setSavedPath(r.path);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const selLabel = sel
    ? sel.r0 === sel.r1 && sel.c0 === sel.c1
      ? `${excelCol(sel.c0)}${sel.r0 + 1}`
      : `${excelCol(sel.c0)}${sel.r0 + 1}:${excelCol(sel.c1)}${sel.r1 + 1}`
    : "";
  const isRange = !!sel && (sel.r0 !== sel.r1 || sel.c0 !== sel.c1);
  const pendingCount = pending.inserts + pending.edits + pending.deletes;

  return (
    <div
      style={{
        height: 40,
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        gap: 20,
        padding: "0 12px 0 16px",
        borderTop: "1px solid var(--om-border)",
        background: "var(--om-bg)",
        fontFamily: "var(--font-mono)",
        fontSize: 11,
      }}
    >
      <span style={{ color: "var(--om-fg-muted)" }}>
        <span>rows </span>
        <span style={{ color: "var(--om-fg)" }}>{result.total ?? result.rows.length}</span>
      </span>
      {result.duration_ms !== undefined && (
        <span style={{ color: "var(--om-fg-muted)" }}>
          <span>time </span>
          <span style={{ color: "var(--om-fg)" }}>{(result.duration_ms / 1000).toFixed(2)}s</span>
        </span>
      )}
      <span style={{ color: sel ? "var(--om-accent)" : "var(--om-fg-muted)" }}>
        {selLabel || "—"}
      </span>
      {isRange && sel && (
        <span style={{ color: "var(--om-fg-muted)" }}>
          {sel.r1 - sel.r0 + 1}R × {sel.c1 - sel.c0 + 1}C
        </span>
      )}
      <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 4 }}>
        {pendingCount > 0 && (
          <span style={{ color: "var(--om-fg-muted)", marginRight: 12 }}>
            {[
              pending.inserts > 0 && `${pending.inserts} insert${pending.inserts === 1 ? "" : "s"}`,
              pending.edits > 0 && `${pending.edits} edit${pending.edits === 1 ? "" : "s"}`,
              pending.deletes > 0 && `${pending.deletes} delete${pending.deletes === 1 ? "" : "s"}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        )}
        {result.columns.length > 0 && (
          <>
            {saving && desktop && <Text variant="hint">Saving…</Text>}
            {savedPath && (
              <Text variant="hint" title={savedPath}>
                Saved to {savedPath.split(/[\\/]/).pop()}
              </Text>
            )}
            {saveError && <Alert tone="error">{saveError}</Alert>}
            <Button
              variant={7}
              onClick={() => handleSave("csv")}
              disabled={saving}
              title="Download all rows as CSV"
            >
              <Download size={13} />
              CSV
            </Button>
            <Button
              variant={7}
              onClick={() => handleSave("json")}
              disabled={saving}
              title="Download all rows as JSON"
            >
              <Download size={13} />
              JSON
            </Button>
          </>
        )}
        {onEditTable && (
          <Button variant={7} onClick={onEditTable} title="Open the structure of this table">
            <Table2 size={13} />
            {readOnly ? "View structure" : "Edit table"}
          </Button>
        )}
        {/* Editar solo tiene sentido en la pestaña de una tabla y fuera de solo lectura */}
        {readOnly && (
          <span
            title="This connection is read-only"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              marginLeft: 8,
              color: "var(--om-fg-muted)",
            }}
          >
            <Lock size={12} /> Read-only
          </span>
        )}
        {editable && (
          <>
            <span
              style={{
                width: 1,
                height: 16,
                background: "var(--om-border-focus)",
                margin: "0 4px",
              }}
            />
            <Button variant={7} onClick={onAddRow} title="Add a new empty row">
              <Plus size={13} />
              Add row
            </Button>
            {/* Apply solo destaca (azul + contador) cuando hay cambios pendientes */}
            <Button
              variant={7}
              disabled={pendingCount === 0}
              onClick={onApply}
              title="Preview and apply pending changes"
              style={pendingCount > 0 ? { color: "var(--om-accent)", fontWeight: 600 } : undefined}
            >
              <ArrowUp size={13} />
              Apply
              {pendingCount > 0 && <Badge>{pendingCount}</Badge>}
            </Button>
          </>
        )}
      </div>
    </div>
  );
};
