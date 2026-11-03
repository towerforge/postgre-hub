// Estado de las pestañas del editor SQL (/connections/:id): cuáles hay, cuál
// está activa, abrirlas, cerrarlas, renombrarlas y su SQL. Se recuperan de
// localStorage por conexión (ver `_sql-tabs-storage`) para que recargar no
// pierda el trabajo. Está aparte de `_sql-editor.jsx` para que el editor no
// crezca al añadir tipos de pestaña nuevos; lo que se ejecuta en cada una
// (resultado, error, inspector) es de `_use-query-runner`.
import { useCallback, useEffect, useState } from "react";
import { newTabId } from "./_query-utils";
import { loadTabs, saveTabs } from "./_sql-tabs-storage";

/**
 * Pestañas de la conexión `projectId`. Cada pestaña es
 * `{ id, label, sql, schema?, tableName?, savedId? }`; `schema` y `tableName`
 * la marcan como de una tabla y `savedId` la enlaza con una consulta guardada.
 */
export const useSqlTabs = (projectId) => {
  const [initialTabs] = useState(() => loadTabs(projectId));
  const [tabs, setTabs] = useState(initialTabs.tabs);
  const [activeTabId, setActiveTabId] = useState(initialTabs.activeId);
  // El router reutiliza el editor al pasar de una conexión a otra: al cambiar
  // `projectId` se cargan las pestañas de la nueva en el mismo render.
  const [tabsConnectionId, setTabsConnectionId] = useState(projectId);
  if (tabsConnectionId !== projectId) {
    const restored = loadTabs(projectId);
    setTabsConnectionId(projectId);
    setTabs(restored.tabs);
    setActiveTabId(restored.activeId);
  }

  useEffect(() => {
    if (tabsConnectionId === projectId) saveTabs(projectId, tabs, activeTabId);
  }, [projectId, tabsConnectionId, tabs, activeTabId]);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  const activeSql = activeTab?.sql ?? "";

  const setSql = useCallback(
    (sql) => {
      setTabs((ts) => ts.map((t) => (t.id === activeTabId ? { ...t, sql } : t)));
    },
    [activeTabId],
  );

  /** Abre una pestaña con esos campos, la activa y devuelve su id. */
  const openTab = (fields) => {
    const id = newTabId();
    setTabs((ts) => [...ts, { id, ...fields }]);
    setActiveTabId(id);
    return id;
  };

  const addTab = () => openTab({ label: `Query ${tabs.length + 1}`, sql: "" });

  // Cerrar la última deja una pestaña vacía: el editor nunca se queda sin ninguna.
  const closeTab = (id) => {
    setTabs((ts) => {
      const next = ts.filter((t) => t.id !== id);
      if (next.length === 0) {
        const newId = newTabId();
        setActiveTabId(newId);
        return [{ id: newId, label: "Query 1", sql: "" }];
      }
      if (id === activeTabId) {
        const idx = ts.findIndex((t) => t.id === id);
        setActiveTabId(next[Math.max(0, idx - 1)].id);
      }
      return next;
    });
  };

  const renameTab = (id, label) =>
    setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, label } : t)));

  /** Enlaza la pestaña con la consulta guardada que se acaba de crear. */
  const markSaved = (id, savedId) =>
    setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, savedId } : t)));

  // Una consulta guardada que ya está abierta se activa en vez de duplicarse.
  const openSaved = (q) => {
    const existing = tabs.find((t) => t.savedId === q.id);
    if (existing) {
      setActiveTabId(existing.id);
      return;
    }
    openTab({ label: q.name, sql: q.sql, savedId: q.id });
  };

  return {
    tabs,
    activeTabId,
    setActiveTabId,
    activeTab,
    activeSql,
    setSql,
    openTab,
    addTab,
    closeTab,
    renameTab,
    markSaved,
    openSaved,
  };
};
