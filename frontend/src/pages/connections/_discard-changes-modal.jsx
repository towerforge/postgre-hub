// Confirmación al cerrar una pestaña del diseñador de tablas (/connections/:id)
// con cambios sin guardar: "Discard unsaved changes to <tabla>?". Cerrarla sin
// preguntar tiraría el borrador entero, que solo vive en esa pestaña.
import { Button, Modal } from "@/components/ui";
import styles from "@/css/connections.module.css";

/**
 * - `tableName`: tabla del borrador; null con el modal cerrado.
 * - `onCancel()`: sigue editando; `onDiscard()`: cierra la pestaña.
 */
export const DiscardChangesModal = ({ tableName, onCancel, onDiscard }) => (
  <Modal
    open={tableName != null}
    onClose={onCancel}
    title={`Discard unsaved changes to ${tableName ?? "the table"}?`}
    size="sm"
    footer={
      <>
        <Button variant={2} size="xl" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant={6} size="xl" onClick={onDiscard}>
          Discard
        </Button>
      </>
    }
  >
    <p className={styles.confirmMessage}>
      The changes in this tab have not been saved. If you close it, they will be lost.
    </p>
  </Modal>
);
