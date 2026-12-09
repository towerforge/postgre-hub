// Estado de las pestañas del editor SQL (/connections/:id): cuáles hay, cuál
// está activa, abrirlas, cerrarlas, renombrarlas y su SQL. Se recuperan de
// localStorage por conexión (ver `_sql-tabs-storage`) para que recargar no
// pierda el trabajo. Está aparte de `_sql-editor.jsx` para que el editor no
// crezca al añadir tipos de pestaña nuevos; lo que se ejecuta en cada una
// (resultado, error, inspector) es de `_use-query-runner`.
import { useCallback, useEffect, useState } from "react";
import { newTabId, qualifiedName, tableDataSql } from "./_query-utils";
import { loadTabs, saveTabs } from "./_sql-tabs-storage";

/**
 * Pestaña de consulta de la tabla `from` tras renombrarla a `to`. La consulta
 * de datos que se generó al abrirla se regenera; en una ya retocada se cambia
 * la referencia `"schema"."tabla"` si está tal cual y, si no, se avisa con un
 * comentario arriba: mejor que reescribir SQL ajeno a ciegas.
 */
const renamedQueryTab = (t, schema, from, to) => {
  let sql = t.sql ?? "";
  if (sql === tableDataSql(schema, from)) sql = tableDataSql(schema, to);
  else if (sql.includes(qualifiedName(schema, from)))
    sql = sql.replaceAll(qualifiedName(schema, from), qualifiedName(schema, to));
  else sql = `-- ${schema}.${from} was renamed to ${schema}.${to}\n${sql}`;
  return {
    ...t,
    tableName: to,
    label: t.label === `${from}.sql` ? `${to}.sql` : t.label,
    sql,
  };
};

/**
 * Borrador del diseñador tras renombrar `from` a `to`: las relaciones que
 * apuntan a ella cambian de destino (PostgreSQL ya las ha seguido) y una
 * pestaña de edición que aún no ha cargado la definición busca el nombre nuevo.
 */
const renamedDesigner = (d, schema, from, to) => {
  if (!d) return d;
  const foreignKeys = d.foreignKeys?.map((fk) =>
    fk.refSchema === schema && fk.refTable === from ? { ...fk, refTable: to } : fk,
  );
  const pending = d.mode === "edit" && !d.original && d.schema === schema && d.name === from;
  return { ...d, foreignKeys, ...(pending ? { name: to } : {}) };
};

/**
 * Pestañas de la conexión `projectId`. Una pestaña de consulta es
 * `{ id, label, sql, schema?, tableName?, savedId? }`; `schema` y `tableName`
 * la marcan como de una tabla y `savedId` la enlaza con una consulta guardada.
 * Una del diseñador de tablas es `{ id, kind: "designer", label, designer }`,
 * con el borrador de `lib/table-designer` en `designer`.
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
      // El historial puede cargar SQL con el diseñador delante: no le afecta
      setTabs((ts) =>
        ts.map((t) => (t.id === activeTabId && t.kind !== "designer" ? { ...t, sql } : t)),
      );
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

  /** Cambia campos de una pestaña (el borrador del diseñador, por ejemplo). */
  const updateTab = (id, patch) =>
    setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));

  /**
   * Abre el diseñador con el borrador `designer`. Editar una tabla que ya
   * tiene su pestaña abierta la activa en vez de duplicarla.
   */
  const openDesigner = (designer, label) => {
    if (designer.mode === "edit") {
      const existing = tabs.find(
        (t) =>
          t.kind === "designer" &&
          t.designer?.mode === "edit" &&
          (t.designer.original?.schema ?? t.designer.schema) === designer.schema &&
          (t.designer.original?.name ?? t.designer.name) === designer.name,
      );
      if (existing) {
        setActiveTabId(existing.id);
        return existing.id;
      }
    }
    return openTab({ kind: "designer", label, designer });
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

  /**
   * Tras renombrar la tabla `schema.from` a `to` en el diseñador: las
   * pestañas de sus datos y los borradores que la enlazan pasan al nombre
   * nuevo, para no seguir consultando una tabla que ya no existe.
   */
  const renameTableTabs = (schema, from, to) => {
    if (!from || !to || from === to) return;
    setTabs((ts) =>
      ts.map((t) => {
        if (t.kind === "designer") {
          const d = t.designer;
          const same = d?.mode === "edit" && (d.original?.schema ?? d.schema) === schema;
          // El rótulo "<tabla> · edit" de la tabla renombrada sigue al nombre nuevo
          const label =
            same && (d.original?.name ?? d.name) === from && t.label.startsWith(`${from} · `)
              ? `${to}${t.label.slice(from.length)}`
              : t.label;
          return { ...t, label, designer: renamedDesigner(d, schema, from, to) };
        }
        if (t.schema === schema && t.tableName === from)
          return renamedQueryTab(t, schema, from, to);
        return t;
      }),
    );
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
    openDesigner,
    updateTab,
    addTab,
    closeTab,
    renameTab,
    renameTableTabs,
    markSaved,
    openSaved,
  };
};
