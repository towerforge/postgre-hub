// Zona central del editor SQL (/connections/:id): compone las pestañas de
// consulta con CodeMirror, el resultado de cada una y el inspector, y rellena la
// barra de estado y el panel inferior de historial, que son de la aplicación.
// El estado se reparte en piezas de al lado: las pestañas en `_use-sql-tabs`,
// la ejecución en `_use-query-runner` y la barra de pestañas en
// `_sql-tabs-bar`. Aquí queda lo que las une (guardar, el atajo de teclado y
// las pestañas que llegan de fuera). Las pestañas del diseñador de tablas
// (`kind: "designer"`) comparten la barra pero en vez del editor y el
// resultado pintan `_table-designer`.
import { useState, useEffect, useCallback, useMemo } from "react";
import { Terminal, Lock } from "lucide-react";
import CodeMirror from "@uiw/react-codemirror";
import { sql as sqlLang, PostgreSQL } from "@codemirror/lang-sql";
import { keymap } from "@codemirror/view";
import { editorTheme } from "./_editor-theme";
import { useSetStatusBar } from "@/contexts/status-bar-context";
import { useSetHistoryBar } from "@/contexts/history-bar-context";
import { Alert, Spinner, Splitter, useResizable } from "@/components/ui";
import { avatarColor } from "@/components/connections-shell";
import { apiCreateSavedQuery, apiUpdateSavedQuery } from "@/services/connections";
import { QueryInspector } from "./_query-inspector";
import { QueryResultView } from "./_query-result-view";
import { QueryHistoryPanel } from "./_query-history-panel";
import { ShortcutsButton } from "./_keyboard-shortcuts";
import { ProductionConfirmModal } from "./_production-confirm-modal";
import { SqlTabsBar } from "./_sql-tabs-bar";
import { completionSchema } from "./_query-utils";
import { useSqlTabs } from "./_use-sql-tabs";
import { useQueryRunner } from "./_use-query-runner";
import { TableDesigner } from "./_table-designer";
import { DiscardChangesModal } from "./_discard-changes-modal";
import { hasUnsavedChanges } from "@/lib/table-designer-edit";

// Altura mínima del editor al expandirlo con el botón
const EDITOR_HEIGHT_EXPANDED = 480;

/**
 * Pestañas de consulta con su editor, su resultado y su inspector. Las
 * pestañas nuevas llegan por `newTabReq` (`{ key, sql, label, autoRun?,
 * schema?, tableName?, savedId? }`): cada `key` distinta abre una. `schema` y
 * `tableName` marcan la pestaña como de una tabla, lo que permite editar el
 * resultado; `structure` alimenta el autocompletado. Con `designer` (un
 * borrador de `lib/table-designer`) la petición abre el diseñador de tablas.
 * - `schemas`: nombres de schema para el diseñador; `onNewSchema` abre su modal.
 * - `onTableSaved({ schema, name, mode })`: el diseñador creó o cambió una tabla.
 * - `onEditTable({ schema, name })`: "Edit table" desde los datos de una tabla.
 */
export const SqlEditor = ({
  projectId,
  project,
  newTabReq,
  tables,
  structure,
  showInspector = true,
  schemas = [],
  onNewSchema,
  onTableSaved,
  onEditTable,
}) => {
  const {
    tabs,
    activeTabId,
    setActiveTabId,
    activeTab,
    activeSql,
    setSql,
    openTab,
    openDesigner,
    updateTab,
    addTab,
    closeTab,
    renameTab,
    renameTableTabs,
    markSaved,
    openSaved,
  } = useSqlTabs(projectId);
  const [expanded, setExpanded] = useState(false);
  // Altura del editor: se arrastra con el separador y se recuerda entre sesiones
  const editorSize = useResizable({ key: "editor", initial: 200, min: 80, max: 900, axis: "y" });
  // Cambia tras cada ejecución o guardado para que el panel inferior recargue.
  const [historyVersion, setHistoryVersion] = useState(0);
  const bumpHistory = useCallback(() => setHistoryVersion((v) => v + 1), []);
  const [saving, setSaving] = useState(false);
  const readOnly = project?.read_only ?? false;
  const production = project?.environment === "production";
  const accent = project ? avatarColor(project.id, project.color) : null;
  const runner = useQueryRunner({
    projectId,
    project,
    activeSql,
    activeTabId,
    onSettled: bumpHistory,
  });
  const { runRef } = runner;

  useEffect(() => {
    if (!newTabReq) return;
    if (newTabReq.designer) {
      openDesigner(newTabReq.designer, newTabReq.label);
      return;
    }
    const id = openTab({
      label: newTabReq.label,
      sql: newTabReq.sql,
      schema: newTabReq.schema,
      tableName: newTabReq.tableName,
      savedId: newTabReq.savedId,
    });
    if (newTabReq.autoRun) {
      setTimeout(() => runRef.current?.(newTabReq.sql, id), 0);
    }
  }, [newTabReq?.key]); // eslint-disable-line react-hooks/exhaustive-deps -- solo una pestaña por petición

  // Guarda la pestaña activa con su nombre; si ya venía de una guardada, la actualiza.
  const saveActiveTab = async () => {
    const tab = activeTab;
    if (!tab?.sql.trim() || saving) return;
    const name = tab.label.replace(/\.sql$/i, "");
    setSaving(true);
    try {
      if (tab.savedId) {
        await apiUpdateSavedQuery(projectId, tab.savedId, name, tab.sql);
      } else {
        const r = await apiCreateSavedQuery(projectId, name, tab.sql);
        markSaved(tab.id, r.id);
      }
      bumpHistory();
    } catch (e) {
      runner.setTabError(tab.id, e instanceof Error ? e.message : "Failed to save query");
    } finally {
      setSaving(false);
    }
  };

  // Memorizadas: si cambian en cada render, CodeMirror se reconfigura entero.
  const extensions = useMemo(
    () => [
      sqlLang({
        dialect: PostgreSQL,
        schema: completionSchema(structure),
        defaultSchema: "public",
        upperCaseKeywords: true,
      }),
      keymap.of([
        {
          key: "Ctrl-Enter",
          run: () => {
            void runRef.current?.();
            return true;
          },
        },
        {
          key: "Mod-Enter",
          run: () => {
            void runRef.current?.();
            return true;
          },
        },
      ]),
    ],
    [structure, runRef],
  );

  const designerTab = activeTab?.kind === "designer" ? activeTab : null;

  // Cerrar un diseñador con cambios sin guardar pide confirmación antes
  const [closingTabId, setClosingTabId] = useState(null);
  const closingTab = tabs.find((t) => t.id === closingTabId);
  const requestCloseTab = (id) => {
    const tab = tabs.find((t) => t.id === id);
    if (tab?.kind === "designer" && hasUnsavedChanges(tab.designer)) setClosingTabId(id);
    else closeTab(id);
  };
  const closingName = closingTab
    ? closingTab.designer?.name?.trim() || closingTab.designer?.original?.name || "the new table"
    : null;

  // El rótulo "<tabla> · edit" o "· structure" se fija al abrir el diseñador;
  // se pinta según el modo actual por si la conexión cambió de solo lectura.
  // Mientras no llega la conexión se deja el guardado.
  const tabsForBar = project
    ? tabs.map((t) =>
        t.kind === "designer" && t.designer?.mode === "edit"
          ? {
              ...t,
              label: t.label.replace(/ · (edit|structure)$/, readOnly ? " · structure" : " · edit"),
            }
          : t,
      )
    : tabs;

  // SQL del diseñador o del modal de schema abierto como consulta normal
  const openSqlInEditor = (sql) => openTab({ label: "DDL.sql", sql });

  const editorH = expanded ? Math.max(editorSize.size, EDITOR_HEIGHT_EXPANDED) : editorSize.size;
  const { loading, result: activeResult, error: activeError, inspector: activeInspector } = runner;

  useSetHistoryBar(
    <QueryHistoryPanel
      projectId={projectId}
      activeSql={activeSql}
      version={historyVersion}
      onLoad={setSql}
      onOpenSaved={openSaved}
    />,
    [projectId, activeSql, historyVersion, setSql, tabs],
  );

  useSetStatusBar(
    <>
      <ShortcutsButton />
      {readOnly && (
        <span className="statusbar-section" title="Every transaction starts as READ ONLY">
          <span
            className="v yellow"
            style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
          >
            <Lock size={11} /> read-only
          </span>
        </span>
      )}
      {tabs.length > 0 && (
        <span className="statusbar-section">
          <span className="k">tabs</span>
          <span className="v">
            {tabs.findIndex((t) => t.id === activeTabId) + 1}/{tabs.length}
          </span>
        </span>
      )}
      {activeError && (
        <span className="statusbar-section">
          <span className="v red">● error</span>
        </span>
      )}
      {loading && (
        <span className="statusbar-section">
          <span className="v yellow">⟳ running…</span>
        </span>
      )}
    </>,
    [tabs, activeTabId, activeError, loading, readOnly],
  );

  return (
    <div style={{ display: "flex", height: "100%", minWidth: 0, gap: 10 }}>
      {/* ── Columna izquierda: pestañas, editor y resultados ── */}
      <div style={{ display: "flex", flexDirection: "column", flex: 1, minWidth: 0 }}>
        {/* ── Editor ───────────────────────────────────── */}
        <div className="tile" style={{ flexShrink: 0 }}>
          <SqlTabsBar
            tabs={tabsForBar}
            activeTabId={activeTabId}
            onSelect={setActiveTabId}
            onClose={requestCloseTab}
            onRename={renameTab}
            onAdd={addTab}
            onSave={saveActiveTab}
            canSave={!!activeSql.trim() && !saving}
            saved={!!activeTab?.savedId}
            expanded={expanded}
            onToggleExpand={() => setExpanded((e) => !e)}
            loading={loading}
            onRun={runner.requestRun}
            onCancel={runner.cancelQuery}
            accent={accent}
            queryActions={!designerTab}
          />
          {!designerTab && (
            <div
              style={{
                height: editorH,
                overflow: "hidden",
              }}
            >
              <CodeMirror
                key={activeTabId}
                value={activeSql}
                onChange={setSql}
                theme={editorTheme}
                extensions={extensions}
                height={`${editorH}px`}
                basicSetup={{
                  lineNumbers: true,
                  foldGutter: false,
                  highlightActiveLineGutter: false,
                }}
                style={{ fontSize: 13, height: "100%" }}
              />
            </div>
          )}
        </div>

        {designerTab ? (
          <div className="tile" style={{ flex: 1, minHeight: 0 }}>
            <TableDesigner
              key={designerTab.id}
              projectId={projectId}
              project={project}
              tab={designerTab}
              schemas={schemas}
              onChange={(designer) => updateTab(designerTab.id, { designer })}
              onNewSchema={onNewSchema}
              onCancel={() => requestCloseTab(designerTab.id)}
              onApplied={(table) => {
                // Al crear se cierra el diseñador y se abren los datos; al
                // editar sigue abierto y, si se renombró, esta pestaña y las
                // de sus datos pasan al nombre nuevo
                if (table.mode === "edit") {
                  renameTableTabs(table.schema, table.previousName, table.name);
                } else {
                  closeTab(designerTab.id);
                }
                onTableSaved?.(table);
              }}
              onOpenInEditor={openSqlInEditor}
            />
          </div>
        ) : (
          <>
            <Splitter
              orientation="horizontal"
              dragging={editorSize.dragging}
              handleProps={editorSize.handleProps}
            />

            {/* ── Resultados ───────────────────────────────── */}
            <div className="tile" style={{ flex: 1, minHeight: 0 }}>
              <div
                style={{
                  flex: 1,
                  display: "flex",
                  flexDirection: "column",
                  minHeight: 0,
                  background: "var(--vsc-bg-panel)",
                }}
              >
                {loading ? (
                  <div style={{ padding: 32, display: "flex", justifyContent: "center" }}>
                    <Spinner />
                  </div>
                ) : activeError ? (
                  <div style={{ margin: 12 }}>
                    <Alert tone="error">{activeError}</Alert>
                  </div>
                ) : activeResult ? (
                  <QueryResultView
                    result={activeResult}
                    projectId={projectId}
                    schema={activeTab?.schema}
                    tableName={activeTab?.tableName}
                    readOnly={readOnly}
                    production={production}
                    connectionName={project?.name}
                    onApplied={() => runRef.current?.(undefined, activeTabId)}
                    onEditTable={
                      activeTab?.tableName && onEditTable
                        ? () => onEditTable({ schema: activeTab.schema, name: activeTab.tableName })
                        : undefined
                    }
                  />
                ) : (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      height: "100%",
                      gap: 8,
                      color: "var(--vsc-fg-muted)",
                      fontSize: 13,
                      padding: 32,
                    }}
                  >
                    <Terminal size={32} style={{ opacity: 0.3 }} />
                    <span>Write a query and press Run</span>
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {showInspector && !designerTab && (
        <QueryInspector data={activeInspector} project={project} tables={tables} />
      )}

      <DiscardChangesModal
        tableName={closingName}
        onCancel={() => setClosingTabId(null)}
        onDiscard={() => {
          closeTab(closingTabId);
          setClosingTabId(null);
        }}
      />

      <ProductionConfirmModal
        statements={runner.confirm?.statements}
        connectionName={project?.name}
        onCancel={runner.cancelConfirm}
        onConfirm={runner.confirmRun}
      />
    </div>
  );
};
