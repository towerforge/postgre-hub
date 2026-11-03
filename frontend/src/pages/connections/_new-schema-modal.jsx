// Modal "New schema" del árbol de /connections/:id (docs/table-designer.md
// §4): un solo campo con su explicación, validación en vivo (sugerir
// snake_case, `pg_` reservado, nombre ya en uso) y el SQL plegado. Crear pasa
// por la misma confirmación que el diseñador de tablas (`useDdlApply`).
import { useState } from "react";
import { Alert, Button, Input, Modal } from "@/components/ui";
import { nameIssues } from "@/lib/table-designer";
import { useDdlPreview } from "./_use-ddl-preview";
import { useDdlApply } from "./_use-ddl-apply";
import { DdlConfirmModal, DdlErrorAlert, FoldedSql } from "./_ddl-confirm-modal";
import styles from "@/css/table-designer.module.css";

/**
 * - `schemas`: nombres de los schemas que ya existen, para avisar en vivo.
 * - `readOnly`: conexión de solo lectura; el campo se ve pero no se crea nada.
 * - `onCreated(name)`: se llama tras crearlo (recargar el árbol, abrir el diseñador…).
 * - `onOpenInEditor(sql)`: abre el SQL en una pestaña de consulta.
 */
export const NewSchemaModal = ({
  open,
  onClose,
  projectId,
  schemas = [],
  readOnly = false,
  production = false,
  connectionName,
  onCreated,
  onOpenInEditor,
}) => {
  const [name, setName] = useState("");
  const trimmed = name.trim();
  const issues = nameIssues(name, "schema");
  const exists = schemas.includes(trimmed);
  const localError = name ? issues.error : null;
  const valid = !issues.error && !exists;
  const operations = valid ? [{ op: "create_schema", name: trimmed }] : null;
  const preview = useDdlPreview(projectId, operations, { enabled: open && valid });

  const flow = useDdlApply({
    projectId,
    production,
    onApplied: () => {
      setName("");
      onClose();
      onCreated?.(trimmed);
    },
  });

  const close = () => {
    if (flow.applying) return;
    setName("");
    flow.clearProblems();
    onClose();
  };

  // Abrir el SQL en el editor cierra los modales: el usuario se va a otra pestaña
  const openInEditor = onOpenInEditor
    ? (sql) => {
        flow.close();
        close();
        onOpenInEditor(sql);
      }
    : undefined;

  const serverErrors = [...preview.errors, ...flow.problems];

  return (
    <>
      <Modal
        open={open && !flow.review}
        onClose={close}
        title="New schema"
        size="sm"
        footer={
          <>
            <Button variant={2} size="xl" onClick={close}>
              Cancel
            </Button>
            <Button
              variant={1}
              size="xl"
              onClick={() => operations && flow.request(operations)}
              disabled={!valid || readOnly || serverErrors.length > 0}
              loading={flow.requesting}
            >
              Create schema
            </Button>
          </>
        }
      >
        <div className={styles.schemaForm}>
          <p className={styles.schemaLead}>A schema is a folder that groups tables.</p>
          <Input
            className={styles.mono}
            size="xl"
            label="Name"
            autoFocus
            value={name}
            placeholder="sales"
            onChange={(e) => {
              setName(e.target.value);
              flow.clearProblems();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && valid && !readOnly) flow.request(operations);
            }}
            error={localError ?? (exists ? `There is already a schema named ${trimmed}.` : null)}
          />
          {!localError && !exists && issues.suggestion && (
            <div className={styles.suggestBox}>
              <span>
                Names in snake_case need no quotes in queries. Use{" "}
                <span className={styles.mono}>{issues.suggestion}</span>?
              </span>
              <Button variant={2} onClick={() => setName(issues.suggestion)}>
                Use it
              </Button>
            </div>
          )}
          {readOnly && (
            <Alert tone="info">
              Read-only connection: you can view the structure but not change it.
            </Alert>
          )}
          {serverErrors.map((e) => (
            <Alert key={e} tone="error">
              {e}
            </Alert>
          ))}
          {preview.error && <Alert tone="error">{preview.error}</Alert>}
          <DdlErrorAlert error={flow.error} />
          <FoldedSql sql={preview.sql} loading={preview.loading} onOpenInEditor={openInEditor} />
        </div>
      </Modal>
      <DdlConfirmModal
        flow={flow}
        title={`Create schema ${trimmed}?`}
        confirmLabel="Create schema"
        connectionName={connectionName}
        onOpenInEditor={openInEditor}
      />
    </>
  );
};
