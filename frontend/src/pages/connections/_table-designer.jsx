// Diseñador de tablas (/connections/:id, pestañas "New table" y "<tabla> ·
// edit" del editor), docs/table-designer.md §3 y §5: el nombre de la tabla en
// grande, "in <schema>", las pestañas Columns · Relationships · Indexes, el SQL
// plegado y, fijos abajo, Cancel y Create table (o Save N changes al editar).
// El borrador vive en la pestaña del editor (`tab.designer`, que se guarda en
// localStorage), así que cada cambio sube por `onChange` y recargar no pierde
// lo escrito.
//
// Al editar, el borrador sale de `/definition` y guarda su `version`: los
// cambios se calculan comparando con la tabla tal como se abrió
// (`lib/table-designer-edit.js`) y se envían como un `alter_table` con esa
// versión, de modo que si otra sesión cambió la tabla el backend responde 409 y
// aquí se ofrece recargarla.
import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Input,
  Select,
  Spinner,
  Tab,
  TabBar,
  TabPanel,
  Tabs,
} from "@/components/ui";
import {
  createTableOperations,
  draftFromDefinition,
  draftProblems,
  newTableDraft,
  READ_ONLY_REASON,
  restoreDraft,
  snakeCaseSuggestion,
} from "@/lib/table-designer";
import {
  alterTableOperations,
  changeCounts,
  changesLabel,
  editProblems,
  keyLockReason,
  undoRename,
} from "@/lib/table-designer-edit";
import { apiCheckDdl, apiGetTableDefinition, apiListDdlTables } from "@/services/connections";
import { DesignerColumns } from "./_designer-columns";
import { DesignerRelationships } from "./_designer-relationships";
import { DesignerIndexes } from "./_designer-indexes";
import { ChangeTags } from "./_designer-row-status";
import { DdlConfirmModal, DdlErrorAlert, FoldedSql } from "./_ddl-confirm-modal";
import { useDdlPreview } from "./_use-ddl-preview";
import { useDdlApply } from "./_use-ddl-apply";
import styles from "@/css/table-designer.module.css";

// Opción del desplegable de schema que abre el modal "New schema"
const NEW_SCHEMA = "\u0000new-schema";

const VERSION_CHANGED =
  "The table changed since you opened it. Reload it to see the current structure.";

/**
 * Definición de la tabla y si tiene filas (para pedir el valor de una columna
 * nueva obligatoria). Si la comprobación de filas falla (timeout, tabla
 * bloqueada) se supone que sí tiene: pedir un valor de más es inofensivo.
 */
const loadDefinition = async (projectId, schema, name) => {
  const [definition, rows] = await Promise.all([
    apiGetTableDefinition(projectId, name, schema),
    apiCheckDdl(projectId, { kind: "has_rows", schema, table: name }).catch(() => null),
  ]);
  return { definition, hasRows: rows ? !rows.ok : true };
};

const messageOf = (e, fallback) => (e instanceof Error ? e.message : fallback);

/**
 * - `tab`: la pestaña del editor; `tab.designer` es el borrador guardado.
 * - `onChange(designer)`: guarda el borrador en la pestaña.
 * - `schemas`: nombres de los schemas para "in <schema>".
 * - `onNewSchema()`: abre el modal "New schema".
 * - `onCancel()`: cierra la pestaña (pidiendo confirmación si hay cambios).
 * - `onApplied({ schema, name, mode, previousName? })`: tras crear o guardar
 *   la tabla (recargar el árbol, abrir sus datos o seguir un rename en las
 *   pestañas); `previousName` es el nombre que tenía al editarla.
 * - `onOpenInEditor(sql)`: abre el SQL en una pestaña de consulta.
 */
export const TableDesigner = ({
  projectId,
  project,
  tab,
  schemas = [],
  onChange,
  onNewSchema,
  onCancel,
  onApplied,
  onOpenInEditor,
}) => {
  const readOnly = project?.read_only ?? false;
  const production = project?.environment === "production";
  const draft = restoreDraft(tab.designer) ?? newTableDraft();
  const editMode = draft.mode === "edit";
  const [section, setSection] = useState("columns");
  // Aviso tras guardar, hasta el siguiente cambio
  const [saved, setSaved] = useState(null);

  // Tablas a las que se puede enlazar (y sus claves) para Relationships
  const [refTables, setRefTables] = useState([]);
  const [refTablesError, setRefTablesError] = useState(null);
  useEffect(() => {
    if (!projectId) return;
    apiListDdlTables(projectId)
      .then((r) => {
        setRefTables(r.tables ?? []);
        setRefTablesError(null);
      })
      .catch((e) => setRefTablesError(messageOf(e, "Could not load tables")));
  }, [projectId]);

  // ── Modo edición: definición actual (columnas, FK entrantes, version, permisos)
  const editSchema = editMode ? (draft.original?.schema ?? draft.schema) : null;
  const editName = editMode ? (draft.original?.name ?? draft.name) : null;
  const [definition, setDefinition] = useState(null);
  const [definitionError, setDefinitionError] = useState(null);
  const [hasRows, setHasRows] = useState(true);
  const [reloading, setReloading] = useState(false);
  useEffect(() => {
    if (!projectId || !editName) return undefined;
    let cancelled = false;
    setDefinitionError(null);
    loadDefinition(projectId, editSchema, editName)
      .then((r) => {
        if (cancelled) return;
        setDefinition(r.definition);
        setHasRows(r.hasRows);
      })
      .catch((e) => !cancelled && setDefinitionError(messageOf(e, "Could not load the table")));
    return () => {
      cancelled = true;
    };
  }, [projectId, editSchema, editName]);

  const counts = editMode ? changeCounts(draft) : null;
  // La tabla cambió por debajo desde que se abrió la pestaña (otra sesión, o
  // un borrador guardado en localStorage de hace días)
  const outdated =
    editMode && !!definition && !!draft.original && definition.version !== draft.original.version;
  // Un borrador sin `original` aún no se ha rellenado; uno desfasado y sin
  // cambios se pone al día sin preguntar, porque no hay nada que perder
  const needsFill = editMode && !!definition && (!draft.original || (outdated && !counts.total));
  useEffect(() => {
    if (needsFill) onChange(draftFromDefinition(definition));
  }, [needsFill]); // eslint-disable-line react-hooks/exhaustive-deps -- solo al llegar la definición

  // ── Qué se puede hacer
  const lockedReason = readOnly
    ? READ_ONLY_REASON
    : editMode && definition && !definition.can_edit
      ? (definition.read_only_reason ?? "You cannot change the structure of this table.")
      : null;
  const editable = !lockedReason && (!editMode || (!!definition && !!draft.original));
  const problems = editable
    ? editMode
      ? editProblems(draft, { hasRows })
      : draftProblems(draft)
    : [];
  const operations =
    editable && problems.length === 0
      ? editMode
        ? alterTableOperations(draft)
        : createTableOperations(draft)
      : null;
  const version = editMode ? draft.original?.version : undefined;
  const preview = useDdlPreview(projectId, operations, { enabled: !!operations, version });

  /** Vuelve a leer la tabla (con su nombre final) y descarta los cambios del borrador. */
  const reload = async (schema = editSchema, name = editName) => {
    setReloading(true);
    try {
      const r = await loadDefinition(projectId, schema, name);
      setDefinition(r.definition);
      setHasRows(r.hasRows);
      setDefinitionError(null);
      onChange(draftFromDefinition(r.definition));
      flow.close();
    } catch (e) {
      setDefinitionError(messageOf(e, "Could not load the table"));
    } finally {
      setReloading(false);
    }
  };

  const flow = useDdlApply({
    projectId,
    production,
    version,
    onApplied: (result) => {
      if (!editMode) {
        onApplied?.({ schema: draft.schema, name: draft.name.trim(), mode: draft.mode });
        return;
      }
      // Tras guardar se relee la tabla (con su nombre nuevo si se renombró) y
      // el borrador vuelve a no tener cambios
      const table = result?.tables?.[0] ?? {
        schema: draft.original.schema,
        name: draft.name.trim(),
      };
      setSaved(`Saved ${changesLabel(counts.total)} to ${table.name}.`);
      void reload(table.schema, table.name);
      // `previousName` deja a la pantalla seguir el rename en las demás pestañas
      onApplied?.({
        schema: table.schema,
        name: table.name,
        previousName: draft.original.name,
        mode: "edit",
      });
    },
  });

  const set = (next) => {
    flow.clearProblems();
    setSaved(null);
    onChange(next);
  };

  // Al editar solo se sugiere snake_case para un nombre que se ha cambiado
  const nameSuggestion =
    editMode && draft.name === draft.original?.name ? null : snakeCaseSuggestion(draft.name);
  const schemaOptions = [
    ...[...new Set([...schemas, draft.schema])]
      .filter(Boolean)
      .map((s) => ({ value: s, label: s })),
    ...(readOnly || editMode ? [] : [{ value: NEW_SCHEMA, label: "New schema…" }]),
  ];

  const canSave =
    editable && !!operations && preview.errors.length === 0 && !preview.error && !outdated;
  const tableName = draft.name.trim() || "the table";
  const versionChanged =
    preview.errorCode === "version_changed" ||
    flow.error?.code === "version_changed" ||
    (outdated && counts.total > 0);

  const openInEditor = onOpenInEditor
    ? (sql) => {
        flow.close();
        onOpenInEditor(sql);
      }
    : undefined;

  // Rótulo de cada pestaña: al crear, un contador; al editar, sus cambios
  const tabLabel = (label, changes) =>
    editMode && changes > 0 ? `${label} · ${changesLabel(changes)}` : label;
  const createBadge = (n) => (!editMode && n > 0 ? n : undefined);

  if (editMode && definitionError && !definition) {
    return (
      <div className={styles.state}>
        <Alert tone="error">{definitionError}</Alert>
        <Button variant={2} onClick={() => reload()} loading={reloading}>
          Try again
        </Button>
      </div>
    );
  }
  if (editMode && (!definition || !draft.original)) {
    return (
      <div className={`${styles.state} ${styles.center}`}>
        <Spinner />
      </div>
    );
  }

  const edit = editMode
    ? { projectId, hasRows, definition, keyLock: keyLockReason(definition) }
    : null;
  const renamed = editMode && draft.name.trim() !== draft.original.name;

  return (
    <div className={styles.designer}>
      <div className={styles.scroll}>
        <div className={styles.content}>
          <div className={styles.head}>
            <div className={styles.where}>
              <span>{editMode ? "Table in" : "New table in"}</span>
              {/* Mover una tabla de schema no entra en esta versión: al editar se lee */}
              {editMode ? (
                <span className={styles.schemaName}>{draft.schema}</span>
              ) : (
                <Select
                  id={`designer-schema-${tab.id}`}
                  className={styles.schemaSelect}
                  options={schemaOptions}
                  value={draft.schema}
                  disabled={!editable}
                  onChange={(e) => {
                    if (e.target.value === NEW_SCHEMA) onNewSchema?.();
                    else set({ ...draft, schema: e.target.value });
                  }}
                />
              )}
            </div>
            <div className={styles.nameRow}>
              <div className={styles.nameField}>
                <Input
                  size="xl"
                  variant={2}
                  value={draft.name}
                  placeholder="table_name"
                  aria-label="Table name"
                  autoFocus={!editMode && !draft.name}
                  disabled={!editable}
                  onChange={(e) => set({ ...draft, name: e.target.value })}
                />
              </div>
              {renamed && (
                <ChangeTags
                  tags={[{ tone: "warning", label: `Renamed (was ${draft.original.name})` }]}
                  disabled={!editable}
                  onUndo={() => set(undoRename(draft))}
                />
              )}
            </div>
            {editable && nameSuggestion && (
              <div className={styles.suggest}>
                <span>
                  Use <span className={styles.mono}>{nameSuggestion}</span>?
                </span>
                <Button variant={4} onClick={() => set({ ...draft, name: nameSuggestion })}>
                  Use it
                </Button>
              </div>
            )}
          </div>

          <div className={styles.notices}>
            {lockedReason && <Alert tone="info">{lockedReason}</Alert>}
            {saved && <Alert tone="success">{saved}</Alert>}
            {editMode && definitionError && <Alert tone="error">{definitionError}</Alert>}
            {versionChanged && (
              <Alert tone="warning">
                {VERSION_CHANGED} Your unsaved changes will be discarded.
                <div className={styles.alertAction}>
                  <Button variant={2} onClick={() => reload()} loading={reloading}>
                    Reload the table
                  </Button>
                </div>
              </Alert>
            )}
          </div>

          <Tabs value={section} onChange={setSection}>
            <TabBar className={styles.tabBar}>
              <Tab id="columns" badge={createBadge(draft.columns.length)}>
                {tabLabel("Columns", counts?.columns)}
              </Tab>
              <Tab id="relationships" badge={createBadge(draft.foreignKeys.length)}>
                {tabLabel("Relationships", counts?.relationships)}
              </Tab>
              <Tab id="indexes" badge={createBadge(draft.indexes.length)}>
                {tabLabel("Indexes", counts?.indexes)}
              </Tab>
            </TabBar>
            <TabPanel id="columns" className={styles.tabPanel}>
              <DesignerColumns draft={draft} onChange={set} disabled={!editable} edit={edit} />
            </TabPanel>
            <TabPanel id="relationships" className={styles.tabPanel}>
              <DesignerRelationships
                draft={draft}
                onChange={set}
                refTables={refTables}
                refTablesError={refTablesError}
                referencedBy={definition?.referenced_by ?? []}
                disabled={!editable}
                edit={edit}
              />
            </TabPanel>
            <TabPanel id="indexes" className={styles.tabPanel}>
              <DesignerIndexes draft={draft} onChange={set} disabled={!editable} edit={edit} />
            </TabPanel>
          </Tabs>

          {/* Lo que se ve sin servidor primero; lo del servidor (nombre en uso, permisos) después */}
          <div className={styles.notices}>
            {editable &&
              (editMode || draft.name.trim()) &&
              problems.map((p) => (
                <Alert key={p} tone="warning">
                  {p}
                </Alert>
              ))}
            {[...preview.errors, ...flow.problems].map((e) => (
              <Alert key={e} tone="error">
                {e}
              </Alert>
            ))}
            {preview.error && preview.errorCode !== "version_changed" && (
              <Alert tone="error">{preview.error}</Alert>
            )}
            {!flow.review && flow.error?.code !== "version_changed" && (
              <DdlErrorAlert error={flow.error} />
            )}
          </div>
          {editable && (!editMode || counts.total > 0) && (
            <FoldedSql sql={preview.sql} loading={preview.loading} onOpenInEditor={openInEditor} />
          )}
        </div>
      </div>

      {/* Pie fijo: Cancel y Create table / Save N changes */}
      <div className={styles.footer}>
        <div className={styles.footerInner}>
          <Button variant={2} size="xl" onClick={onCancel}>
            {editMode && !counts.total ? "Close" : "Cancel"}
          </Button>
          <Button
            variant={1}
            size="xl"
            disabled={!canSave}
            loading={flow.requesting}
            title={lockedReason ?? undefined}
            onClick={() => operations && flow.request(operations)}
          >
            {!editMode
              ? "Create table"
              : counts.total > 0
                ? `Save ${changesLabel(counts.total)}`
                : "No changes to save"}
          </Button>
        </div>
      </div>

      <DdlConfirmModal
        flow={flow}
        title={
          editMode
            ? `Save ${changesLabel(counts.total)} to ${draft.original.name}?`
            : `Create table ${tableName}?`
        }
        confirmLabel={editMode ? `Save ${changesLabel(counts.total)}` : "Create table"}
        connectionName={project?.name}
        onOpenInEditor={openInEditor}
        onReload={editMode ? () => reload() : undefined}
      />
    </div>
  );
};
