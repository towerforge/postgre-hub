// Confirmación del diseñador de tablas y del modal "New schema"
// (/connections/:id), docs/table-designer.md §6: un modal corto con una frase
// por cambio, lo que borra datos en rojo con su aviso, el SQL completo detrás
// de "Show SQL" (copiar o abrir en el editor) y, si aplicar falla, el error en
// llano con su SQLSTATE y la sentencia que falló. La confirmación de
// producción va encima, con el mismo `ProductionConfirmModal` del editor.
import { useState } from "react";
import { ChevronDown, ChevronRight, Copy, FileCode2 } from "lucide-react";
import { Alert, Button, InfoBox, Modal, Text } from "@/components/ui";
import { ProductionConfirmModal } from "./_production-confirm-modal";
import styles from "@/css/table-designer.module.css";

/**
 * Error de aplicar (de `ddlErrorOf`): frase llana, mensaje de PostgreSQL con
 * su SQLSTATE y, si la hay, la sentencia que falló. Se usa también en la
 * pantalla del diseñador.
 */
export const DdlErrorAlert = ({ error }) => {
  if (!error) return null;
  const failed = error.failedStatement;
  return (
    <Alert tone="error">
      <span className={styles.errorLines}>
        <strong>{error.plain ?? error.message}</strong>
        {error.plain && error.plain !== error.message && (
          <Text variant="hint" as="div" className={styles.errorDetail}>
            {error.message}
            {error.sqlstate && ` (SQLSTATE ${error.sqlstate})`}
          </Text>
        )}
        {!error.plain && error.sqlstate && (
          <Text variant="hint" as="div" className={styles.errorDetail}>
            SQLSTATE {error.sqlstate}
          </Text>
        )}
        {error.hint && (
          <Text variant="hint" as="div" className={styles.errorDetail}>
            Hint: {error.hint}
          </Text>
        )}
        {failed && (
          <Text variant="hint" as="div" className={styles.errorDetail}>
            Step {failed.index + 1} failed: {failed.sentence}. Nothing was changed.
          </Text>
        )}
      </span>
    </Alert>
  );
};

/** SQL plegado tras "Show SQL", con copiar y abrir en el editor. */
export const FoldedSql = ({ sql, loading = false, onOpenInEditor, label = "Show SQL" }) => {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(sql ?? "");
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Sin permiso de portapapeles: el SQL sigue a la vista para copiarlo a mano
    }
  };

  return (
    <div className={styles.sql}>
      <Button variant={7} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        {open ? "Hide SQL" : label}
      </Button>
      {open && (
        <>
          <InfoBox className={styles.sqlBox}>
            <pre className={styles.sqlPre}>
              {loading && !sql ? "Generating…" : (sql ?? "-- Nothing to run yet")}
            </pre>
          </InfoBox>
          {sql && (
            <div className={styles.sqlActions}>
              <Button variant={7} onClick={copy}>
                <Copy size={13} />
                {copied ? "Copied" : "Copy"}
              </Button>
              {onOpenInEditor && (
                <Button variant={7} onClick={() => onOpenInEditor(sql)}>
                  <FileCode2 size={13} />
                  Open in editor
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};

/**
 * - `flow`: el estado de `useDdlApply` (review, applying, error, notice,
 *   productionConfirm y sus acciones).
 * - `title`: pregunta del modal ("Create table orders?").
 * - `confirmLabel`: botón principal ("Create table").
 * - `onOpenInEditor(sql)`: abre el SQL en una pestaña de consulta.
 * - `onReload()`: al editar, recarga la tabla si cambió mientras se revisaba
 *   (409 `version_changed`).
 */
export const DdlConfirmModal = ({
  flow,
  title,
  confirmLabel,
  connectionName,
  onOpenInEditor,
  onReload,
}) => {
  const review = flow.review;
  const statements = review?.statements ?? [];
  const destructive = statements.some((s) => s.risk === "destructive");

  return (
    <>
      <Modal
        open={!!review}
        onClose={flow.close}
        title={title}
        size="md"
        footer={
          <>
            <Button variant={2} size="xl" onClick={flow.close} disabled={flow.applying}>
              Cancel
            </Button>
            <Button
              variant={destructive ? 6 : 1}
              size="xl"
              onClick={flow.confirm}
              loading={flow.applying}
            >
              {flow.applying ? "Saving…" : confirmLabel}
            </Button>
          </>
        }
      >
        <div className={styles.confirm}>
          {flow.notice && <Alert tone="warning">{flow.notice}</Alert>}
          <ul className={styles.steps}>
            {statements.map((s, i) => (
              <li
                key={i}
                className={`${styles.step} ${s.risk === "destructive" ? styles.stepDanger : ""}`}
              >
                <span>{s.sentence}</span>
                {s.risk === "destructive" && s.warning && (
                  <span className={styles.stepWarning}>{s.warning}</span>
                )}
                {s.risk === "locking" && (
                  <span className={styles.stepNote}>May briefly block the table.</span>
                )}
              </li>
            ))}
          </ul>
          <p className={styles.confirmHint}>
            Everything is saved at once: if one step fails, nothing changes.
          </p>
          <FoldedSql sql={review?.sql} onOpenInEditor={onOpenInEditor} />
          <DdlErrorAlert error={flow.error} />
          {onReload && flow.error?.code === "version_changed" && (
            <div>
              <Button variant={2} onClick={onReload}>
                Reload the table
              </Button>
            </div>
          )}
        </div>
      </Modal>
      <ProductionConfirmModal
        statements={flow.productionConfirm}
        connectionName={connectionName}
        message="This is a production connection and these changes delete data:"
        confirmLabel="Save on production"
        title={`Save on ${connectionName ?? "this connection"}?`}
        zIndex={10000}
        onCancel={flow.cancelProduction}
        onConfirm={flow.confirmProduction}
      />
    </>
  );
};
