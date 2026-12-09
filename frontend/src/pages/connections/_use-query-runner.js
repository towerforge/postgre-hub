// Ejecución de consultas del editor SQL (/connections/:id): lanzar y cancelar,
// el resultado, el error y los datos del inspector de cada pestaña, y la
// confirmación de producción antes de ejecutar algo destructivo. Está aparte de
// `_sql-editor.jsx` para que el editor solo componga piezas; las pestañas son
// de `_use-sql-tabs`.
import { useCallback, useRef, useState } from "react";
import { destructiveStatements } from "@/lib/environments";
import { apiCancelQuery, apiRunQuery } from "@/services/connections";
import { newQueryId, parseTablesFromSQL } from "./_query-utils";

// Si la cancelación en el servidor no responde en este tiempo, se corta la petición.
const CANCEL_ABORT_MS = 3000;

// Traduce los errores de cancelación de Postgres a un mensaje claro.
const queryErrorMessage = (msg, timeoutSecs) => {
  if (msg.includes("canceling statement due to user request")) return "Query cancelled.";
  if (msg.includes("canceling statement due to statement timeout"))
    return `Query cancelled: it exceeded the ${timeoutSecs}s timeout set for this connection.`;
  return msg;
};

/**
 * Ejecuta el SQL de la pestaña activa (o el que se pase) en `projectId`.
 * `requestRun` es la entrada normal: en producción pide confirmación si hay
 * sentencias destructivas (`confirm`, que se resuelve con `confirmRun` o
 * `cancelConfirm`). `runRef` apunta siempre a `requestRun` para el atajo de
 * CodeMirror y las pestañas que se abren ejecutándose. `onSettled` se llama al
 * terminar cada ejecución, haya ido bien o mal.
 */
export const useQueryRunner = ({ projectId, project, activeSql, activeTabId, onSettled }) => {
  const [results, setResults] = useState({});
  const [errors, setErrors] = useState({});
  const [inspectors, setInspectors] = useState({});
  const [loading, setLoading] = useState(false);
  // Sentencias destructivas pendientes de confirmar en una conexión de producción
  const [confirm, setConfirm] = useState(null);
  const loadingRef = useRef(false);
  const runningRef = useRef(null);
  const runRef = useRef(undefined);
  const readOnly = project?.read_only ?? false;

  const setTabError = (tabId, msg) => setErrors((er) => ({ ...er, [tabId]: msg }));

  const runQuery = useCallback(
    async (overrideSql, overrideTabId) => {
      const q = (overrideSql ?? activeSql).trim();
      const tid = overrideTabId ?? activeTabId;
      if (!q || loadingRef.current) return;
      loadingRef.current = true;
      setLoading(true);
      setErrors((er) => ({ ...er, [tid]: "" }));
      const start = Date.now();
      const running = { queryId: newQueryId(), abort: new AbortController() };
      runningRef.current = running;
      try {
        const r = await apiRunQuery(projectId, q, running.queryId, running.abort.signal);
        setResults((rs) => ({ ...rs, [tid]: r }));
        const duration = r.duration_ms ?? Date.now() - start;
        setInspectors((ins) => ({
          ...ins,
          [tid]: {
            database: project?.database ?? "",
            duration,
            rows: r.affected !== undefined ? r.affected : r.rows.length,
            total: r.total,
            tables: parseTablesFromSQL(q),
            columns: r.columns,
          },
        }));
      } catch (e) {
        const msg =
          e instanceof DOMException && e.name === "AbortError"
            ? "Query cancelled."
            : queryErrorMessage(
                e instanceof Error ? e.message : "Query failed",
                project?.query_timeout ?? 0,
              );
        setErrors((er) => ({ ...er, [tid]: msg }));
        setResults((rs) => ({ ...rs, [tid]: null }));
        setInspectors((ins) => ({ ...ins, [tid]: null }));
      } finally {
        runningRef.current = null;
        loadingRef.current = false;
        setLoading(false);
        onSettled?.();
      }
    },
    [activeSql, activeTabId, projectId, project, onSettled],
  );

  // En producción, UPDATE o DELETE sin WHERE, TRUNCATE, DROP y los ALTER TABLE
  // que quitan columnas o constraints piden confirmación
  const requestRun = useCallback(
    (overrideSql, overrideTabId) => {
      const q = (overrideSql ?? activeSql).trim();
      if (project?.environment === "production" && !readOnly) {
        const statements = destructiveStatements(q);
        if (statements.length > 0) {
          setConfirm({ sql: q, tabId: overrideTabId ?? activeTabId, statements });
          return;
        }
      }
      return runQuery(overrideSql, overrideTabId);
    },
    [activeSql, activeTabId, project, readOnly, runQuery],
  );

  runRef.current = requestRun;

  const confirmRun = () => {
    const { sql, tabId } = confirm;
    setConfirm(null);
    void runQuery(sql, tabId);
  };

  const cancelConfirm = () => setConfirm(null);

  // Pide a Postgres que cancele; si no contesta a tiempo se corta la petición,
  // y el backend cancela igualmente al ver la conexión cerrada.
  const cancelQuery = () => {
    const running = runningRef.current;
    if (!running) return;
    apiCancelQuery(projectId, running.queryId).catch(() => running.abort.abort());
    setTimeout(() => {
      if (runningRef.current === running) running.abort.abort();
    }, CANCEL_ABORT_MS);
  };

  return {
    loading,
    result: results[activeTabId] ?? null,
    error: errors[activeTabId] ?? "",
    inspector: inspectors[activeTabId] ?? null,
    setTabError,
    requestRun,
    runRef,
    cancelQuery,
    confirm,
    confirmRun,
    cancelConfirm,
  };
};
