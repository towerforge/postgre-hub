// Barra superior del editor SQL (/connections/:id): las pestañas (activar,
// cerrar con la X o el botón central, renombrar con doble clic) y las acciones
// de la derecha (nueva pestaña, guardar, expandir, Run / Stop). Solo pinta y
// avisa: el estado de las pestañas es de `_use-sql-tabs` y la ejecución de
// `_use-query-runner`. Está aparte para que `_sql-editor.jsx` no crezca.
import { useState } from "react";
import { FileCode2, Maximize2, Table2, Minimize2, Play, Plus, Save, Square, X } from "lucide-react";
import { Button, useSpinner } from "@/components/ui";
import { readableOn } from "@/lib/environments";
import styles from "@/css/connections.module.css";

/**
 * - `tabs` / `activeTabId`: pestañas y la activa; `onSelect`, `onClose`,
 *   `onRename(id, label)` y `onAdd` las gestionan.
 * - `onSave` / `canSave` / `saved`: guardar la consulta de la pestaña activa
 *   (`saved` si ya venía de una guardada, para el título del botón).
 * - `loading`: hay una consulta en marcha; cambia Run por Stop (`onCancel`).
 * - `accent`: color de la conexión para el botón Run; null sin color.
 * - `queryActions`: con el diseñador de tablas delante no hay SQL que guardar,
 *   expandir ni ejecutar, así que esas acciones se ocultan.
 */
export const SqlTabsBar = ({
  tabs,
  activeTabId,
  onSelect,
  onClose,
  onRename,
  onAdd,
  onSave,
  canSave,
  saved,
  expanded,
  onToggleExpand,
  loading,
  onRun,
  onCancel,
  accent,
  queryActions = true,
}) => {
  const [renamingTabId, setRenamingTabId] = useState(null);
  const runSpinner = useSpinner(loading);

  // La X y el botón central no deben activar además la pestaña que se cierra.
  const close = (id, e) => {
    e.stopPropagation();
    onClose(id);
  };

  return (
    <div className="vsc-tabs">
      {/* Solo las pestañas se estrechan o desplazan: Nueva y las acciones quedan fijas */}
      <div className={styles.tabStrip}>
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const isRenaming = renamingTabId === tab.id;
          const isDesigner = tab.kind === "designer";
          const isDirty = !isDesigner && !!tab.sql && !tab.tableName;
          return (
            <div
              key={tab.id}
              onClick={() => onSelect(tab.id)}
              onAuxClick={(e) => {
                if (e.button === 1) close(tab.id, e);
              }}
              className={`vsc-tab${isActive ? " active" : ""}`}
            >
              <span className="ico">
                {isDesigner ? <Table2 size={14} /> : <FileCode2 size={14} />}
              </span>
              {isRenaming ? (
                <input
                  autoFocus
                  defaultValue={tab.label}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (v) onRename(tab.id, v);
                    setRenamingTabId(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.target.blur();
                    if (e.key === "Escape") setRenamingTabId(null);
                  }}
                  onClick={(e) => e.stopPropagation()}
                  className={styles.tabRename}
                />
              ) : (
                <span
                  title={tab.label}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onSelect(tab.id);
                    setRenamingTabId(tab.id);
                  }}
                >
                  {tab.label.replace(/\.sql$/i, "")}
                </span>
              )}
              {!isRenaming &&
                (isDirty ? (
                  <span className="dirty" />
                ) : (
                  <span className="x" onClick={(e) => close(tab.id, e)}>
                    <X size={12} />
                  </span>
                ))}
            </div>
          );
        })}
      </div>
      <Button variant={7} iconOnly onClick={onAdd} title="New tab">
        <Plus size={15} />
      </Button>
      <div style={{ flex: 1 }} />
      {queryActions && (
        <>
          <Button
            variant={7}
            iconOnly
            onClick={onSave}
            disabled={!canSave}
            title={saved ? "Update saved query" : "Save query (uses the tab name)"}
          >
            <Save size={14} />
          </Button>
          <Button
            variant={7}
            iconOnly
            onClick={onToggleExpand}
            title={expanded ? "Collapse editor" : "Expand editor"}
          >
            {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </Button>
          {loading ? (
            <Button
              variant={7}
              onClick={onCancel}
              title="Cancel the running query"
              className={styles.runButton}
            >
              <span className={styles.runSpinner}>{runSpinner}</span>
              <Square size={11} fill="var(--om-red)" color="var(--om-red)" />
              Stop
            </Button>
          ) : (
            <Button
              variant={7}
              onClick={() => onRun()}
              title="Run (⌘⏎)"
              className={styles.runButton}
              style={accent ? { background: accent, color: readableOn(accent) } : undefined}
            >
              <Play size={13} fill="currentColor" />
              Run
            </Button>
          )}
        </>
      )}
    </div>
  );
};
