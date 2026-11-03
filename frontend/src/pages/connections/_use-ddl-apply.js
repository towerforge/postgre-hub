// Flujo de guardar del diseñador de tablas y del modal "New schema"
// (/connections/:id), docs/table-designer.md §6: pedir la vista previa que se
// va a revisar, enseñar la confirmación con una frase por cambio, pasar por la
// confirmación de producción si algo borra datos y, al final, aplicar con el
// `sql_hash` revisado. Está aparte para que la pantalla del diseñador y el
// modal de schema compartan exactamente las mismas reglas.
import { useState } from "react";
import { apiApplyDdl, apiPreviewDdl } from "@/services/connections";
import { newQueryId } from "./_query-utils";

/**
 * Error de `/ddl/apply` o `/ddl/preview` en un objeto listo para pintar:
 * `{ message, plain, sqlstate, detail, hint, failedStatement, code }`.
 */
export const ddlErrorOf = (e) => {
  const data = e?.data ?? {};
  return {
    message: e instanceof Error ? e.message : String(e ?? "The change failed"),
    plain: data.plain ?? null,
    sqlstate: data.sqlstate ?? null,
    detail: data.detail ?? null,
    hint: data.hint ?? null,
    failedStatement: data.failed_statement ?? null,
    code: data.code ?? null,
    errors: Array.isArray(data.errors) ? data.errors : null,
  };
};

/**
 * - `review`: vista previa en revisión (`{ statements, sql, sqlHash }`) o null
 *   con la confirmación cerrada.
 * - `productionConfirm`: sentencias destructivas por confirmar en producción.
 * - `request(operations)` abre la confirmación; `confirm()` aplica.
 * - `onApplied(result, operations)` se llama tras aplicar bien.
 */
export const useDdlApply = ({ projectId, production, version, onApplied }) => {
  const [review, setReview] = useState(null);
  const [operations, setOperations] = useState(null);
  const [requesting, setRequesting] = useState(false);
  const [applying, setApplying] = useState(false);
  // Errores de validación de la vista previa (no abren la confirmación)
  const [problems, setProblems] = useState([]);
  const [error, setError] = useState(null);
  const [productionConfirm, setProductionConfirm] = useState(null);
  // Aviso de que la vista previa se ha renovado porque cambió por debajo
  const [notice, setNotice] = useState(null);

  const preview = async (ops) => {
    const r = await apiPreviewDdl(projectId, ops, version);
    return {
      statements: r.statements ?? [],
      sql: r.sql ?? "",
      sqlHash: r.sql_hash ?? null,
      errors: r.errors ?? [],
    };
  };

  /** Pide la vista previa de `ops` y, si no hay errores, abre la confirmación. */
  const request = async (ops) => {
    if (!projectId || requesting) return;
    setRequesting(true);
    setProblems([]);
    setError(null);
    setNotice(null);
    try {
      const r = await preview(ops);
      if (r.errors.length > 0 || !r.sqlHash) {
        setProblems(r.errors.length ? r.errors : ["There is nothing to change."]);
        return;
      }
      setOperations(ops);
      setReview(r);
    } catch (e) {
      setError(ddlErrorOf(e));
    } finally {
      setRequesting(false);
    }
  };

  const run = async () => {
    if (!review || !operations) return;
    setApplying(true);
    setError(null);
    setNotice(null);
    try {
      const result = await apiApplyDdl(projectId, {
        operations,
        sqlHash: review.sqlHash,
        version,
        queryId: newQueryId(),
      });
      setReview(null);
      onApplied?.(result, operations);
    } catch (e) {
      const err = ddlErrorOf(e);
      // Lo revisado ya no coincide con lo que se aplicaría: se renueva la
      // vista previa y se pide revisarla otra vez en vez de aplicar a ciegas.
      if (err.code === "sql_hash_mismatch") {
        try {
          const r = await preview(operations);
          if (r.errors.length > 0 || !r.sqlHash) {
            setReview(null);
            setProblems(r.errors);
          } else {
            setReview(r);
            setNotice(err.message);
          }
        } catch (e2) {
          setError(ddlErrorOf(e2));
        }
      } else {
        setError(err);
      }
    } finally {
      setApplying(false);
    }
  };

  // En producción, lo que borra datos pasa antes por la confirmación de
  // siempre. Se decide por el riesgo que calcula el backend, no por el texto.
  const confirm = () => {
    if (!review) return;
    if (production) {
      const destructive = review.statements
        .filter((s) => s.risk === "destructive")
        .map((s) => s.sql.replace(/\s+/g, " ").slice(0, 80));
      if (destructive.length > 0) {
        setProductionConfirm(destructive);
        return;
      }
    }
    void run();
  };

  const confirmProduction = () => {
    setProductionConfirm(null);
    void run();
  };

  const cancelProduction = () => setProductionConfirm(null);

  // Mientras se confirma en producción, Escape llega a los dos modales: solo
  // debe cerrar el de encima.
  const close = () => {
    if (productionConfirm || applying) return;
    setReview(null);
    setError(null);
    setNotice(null);
  };

  const clearProblems = () => {
    setProblems([]);
    setError(null);
  };

  return {
    review,
    requesting,
    applying,
    problems,
    error,
    notice,
    productionConfirm,
    request,
    confirm,
    confirmProduction,
    cancelProduction,
    close,
    clearProblems,
  };
};
