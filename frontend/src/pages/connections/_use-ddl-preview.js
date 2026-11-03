// Vista previa en vivo del DDL del diseñador de tablas y del modal "New
// schema" (/connections/:id): cada vez que cambian las operaciones, espera un
// momento y pide a `/ddl/preview` el SQL, las frases y los errores de
// validación. Es lo que alimenta el "Show SQL" plegado y los avisos del
// servidor (nombre ya en uso, permisos) mientras se escribe.
import { useEffect, useState } from "react";
import { apiPreviewDdl } from "@/services/connections";

// Lo bastante largo para no pedir una vista previa por cada tecla
const DEBOUNCE_MS = 350;

const EMPTY = {
  statements: [],
  sql: null,
  sqlHash: null,
  errors: [],
  loading: false,
  error: null,
  errorCode: null,
};

/**
 * Vista previa de `operations` en la conexión `projectId`: `{ statements, sql,
 * sqlHash, errors, loading, error, errorCode }`. `errors` son los de
 * validación (200); `error` es un fallo de la petición y `errorCode` su `code`
 * (`version_changed` si la tabla cambió desde que se abrió). Con `enabled` a
 * false no pide nada.
 */
export const useDdlPreview = (projectId, operations, { enabled = true, version } = {}) => {
  const [state, setState] = useState(EMPTY);
  // Las operaciones llegan como objeto nuevo en cada render: se compara su JSON
  const body = enabled && operations ? JSON.stringify(operations) : null;

  useEffect(() => {
    if (!projectId || !body) {
      setState(EMPTY);
      return undefined;
    }
    setState((s) => ({ ...s, loading: true }));
    const controller = new AbortController();
    const timer = setTimeout(() => {
      apiPreviewDdl(projectId, JSON.parse(body), version, controller.signal)
        .then((r) =>
          setState({
            statements: r.statements ?? [],
            sql: r.sql ?? null,
            sqlHash: r.sql_hash ?? null,
            errors: r.errors ?? [],
            loading: false,
            error: null,
            errorCode: null,
          }),
        )
        .catch((e) => {
          if (e?.name === "AbortError") return;
          setState({
            ...EMPTY,
            error: e instanceof Error ? e.message : "Preview failed",
            errorCode: e?.data?.code ?? null,
          });
        });
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [projectId, body, version]);

  return state;
};
