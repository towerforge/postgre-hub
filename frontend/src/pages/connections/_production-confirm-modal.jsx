// Confirmación de producción de /connections/:id: antes de ejecutar en una
// conexión de producción algo que borra datos u objetos, enseña las sentencias
// afectadas y pide confirmarlo. Es la misma para el editor SQL y para el Apply
// de la rejilla (y la reutilizará el diseñador de tablas), por eso está aparte;
// qué sentencias cuentan lo decide `destructiveStatements` de `lib/environments`.
import { Button, Modal } from "@/components/ui";
import styles from "@/css/connections.module.css";

/**
 * - `statements`: comienzo de cada sentencia destructiva; con una lista vacía
 *   o null el modal está cerrado.
 * - `message`: frase sobre la lista; `confirmLabel`: texto del botón rojo.
 * - `title`: pregunta de la cabecera; por defecto "Run on <conexión>?". Quien
 *   cambia el verbo del botón ("Apply on production") pasa el mismo aquí.
 * - `zIndex`: para pintarlo encima de otro modal (el de Apply de la rejilla).
 */
export const ProductionConfirmModal = ({
  statements,
  connectionName,
  message = "This is a production connection and the query changes every row or removes objects:",
  confirmLabel = "Run on production",
  title,
  onCancel,
  onConfirm,
  zIndex,
}) => (
  <Modal
    open={!!statements?.length}
    onClose={onCancel}
    title={title ?? `Run on ${connectionName ?? "this connection"}?`}
    size="sm"
    zIndex={zIndex}
    footer={
      <>
        <Button variant={2} size="xl" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant={6} size="xl" onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </>
    }
  >
    <p className={styles.confirmMessage}>{message}</p>
    <pre className={styles.confirmSql}>{statements?.join(";\n")}</pre>
  </Modal>
);
