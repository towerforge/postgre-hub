// Flujo de «Apply» de la rejilla de resultados (/connections/:id): pedir al
// servidor el SQL de los cambios pendientes, enseñarlo, y ejecutarlo al
// confirmar; en producción, pasando antes por la misma confirmación que el
// editor SQL. Está aparte de `_query-result-view.jsx` para que la rejilla no
// pase de tamaño; los cambios pendientes siguen siendo de la rejilla y llegan
// aquí ya convertidos en el cuerpo de `build-changes` por `buildPayload`.
import { useState } from "react";
import { destructiveStatements } from "@/lib/environments";
import { apiBuildChanges, apiRunQuery } from "@/services/connections";

/**
 * Estado del modal de Apply (`modalOpen`, `builtSQL`, `error`, `applying`) y
 * de la confirmación de producción (`confirm`: sentencias por confirmar o
 * null). `onApplied` se llama cuando los cambios se han ejecutado bien.
 */
export const useApplyChanges = ({
  projectId,
  schema,
  tableName,
  production,
  buildPayload,
  onApplied,
}) => {
  const [modalOpen, setModalOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState(null);
  const [builtSQL, setBuiltSQL] = useState(null);
  // Sentencias destructivas del Apply pendientes de confirmar en producción
  const [confirm, setConfirm] = useState(null);

  const open = async () => {
    if (!projectId || !schema || !tableName) return;
    setError(null);
    setBuiltSQL(null);
    setModalOpen(true);
    try {
      const { sql } = await apiBuildChanges(projectId, {
        schema,
        table: tableName,
        ...buildPayload(),
      });
      setBuiltSQL(sql);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to build SQL");
    }
  };

  const run = async () => {
    if (!projectId || !builtSQL) return;
    setApplying(true);
    setError(null);
    try {
      await apiRunQuery(projectId, builtSQL);
      setModalOpen(false);
      onApplied?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Apply failed");
    } finally {
      setApplying(false);
    }
  };

  // En producción pasa por la misma confirmación que el editor. Las sentencias
  // de la rejilla siempre llevan WHERE por la clave primaria, así que cuentan
  // también los DELETE de filas: son datos que se pierden.
  const execute = () => {
    if (production && builtSQL) {
      const statements = destructiveStatements(builtSQL, { rowDeletes: true });
      if (statements.length > 0) {
        setConfirm(statements);
        return;
      }
    }
    void run();
  };

  // Mientras se confirma, Escape llega a los dos modales: solo debe cerrar la
  // confirmación, no el de Apply que queda debajo.
  const close = () => {
    if (!confirm && !applying) setModalOpen(false);
  };

  const confirmExecute = () => {
    setConfirm(null);
    void run();
  };

  const cancelConfirm = () => setConfirm(null);

  return {
    modalOpen,
    builtSQL,
    error,
    applying,
    confirm,
    open,
    execute,
    close,
    confirmExecute,
    cancelConfirm,
  };
};
