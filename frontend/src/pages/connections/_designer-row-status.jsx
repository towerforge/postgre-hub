// Piezas de fila del diseñador de tablas al editar (/connections/:id, pestaña
// "<tabla> · edit"), docs/table-designer.md §5: las etiquetas de lo que cambió
// en cada fila (New, Renamed (was …), Will be deleted…) con su Undo, y el botón
// "Check now" que comprueba a petición si los datos actuales permiten un
// cambio (vacíos, duplicados, valores sin pareja) con `/ddl/check`.
import { useState } from "react";
import { Undo2 } from "lucide-react";
import { Alert, Badge, Button, Text } from "@/components/ui";
import { apiCheckDdl } from "@/services/connections";
import styles from "@/css/table-designer.module.css";

/**
 * Etiquetas de una fila y su Undo. `tags` viene de `columnTags`,
 * `foreignKeyTags` o `indexTags` (`[{ tone, label }]`); sin etiquetas no pinta
 * nada. `tone` es "success", "warning" o "danger".
 */
export const ChangeTags = ({ tags, onUndo, disabled = false }) => {
  if (!tags?.length) return null;
  return (
    <span className={styles.tags}>
      {tags.map((t) => (
        <Badge key={t.label} tone={t.tone}>
          {t.label}
        </Badge>
      ))}
      {onUndo && (
        <Button variant={7} onClick={onUndo} disabled={disabled} title="Undo this change">
          <Undo2 size={13} />
          Undo
        </Button>
      )}
    </span>
  );
};

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const sampleText = (samples) =>
  samples
    .slice(0, 3)
    .map(
      (s) => `${s.values.map((v) => v ?? "empty").join(", ")} (${plural(s.rows, "row", "rows")})`,
    )
    .join("; ");

/** Resultado de `/ddl/check` en una frase llana. */
const resultText = (check, r) => {
  const more = r.more ? " or more" : "";
  if (check.kind === "nulls") {
    return r.ok
      ? "Every row has a value, so it can be made required."
      : `${plural(r.count, "row is", "rows are")}${more} empty. Fill them first or the change will fail.`;
  }
  if (check.kind === "duplicates") {
    return r.ok
      ? "No repeated values, so it can be made unique."
      : `${plural(r.count, "value is", "values are")}${more} repeated: ${sampleText(r.samples ?? [])}.`;
  }
  if (check.kind === "orphans") {
    return r.ok
      ? `Every value exists in ${check.ref_table}, so the link can be added.`
      : `${plural(r.count, "value does", "values do")}${more} not exist in ${check.ref_table}: ${sampleText(r.samples ?? [])}.`;
  }
  return r.ok ? "The table is empty." : "The table has rows.";
};

/**
 * "Check now" para la comprobación `check` (cuerpo de `/ddl/check`). Guarda
 * su resultado mientras no cambie la comprobación: quien lo usa le pone
 * `key={JSON.stringify(check)}` para que un cambio empiece de cero.
 */
export const CheckNow = ({ projectId, check }) => {
  const [state, setState] = useState({ loading: false, result: null, error: null });

  const run = async () => {
    setState({ loading: true, result: null, error: null });
    try {
      const result = await apiCheckDdl(projectId, check);
      setState({ loading: false, result, error: null });
    } catch (e) {
      const message = e instanceof Error ? e.message : "The check failed";
      // El timeout ya trae su propia frase ("The check took longer than 5 s…")
      const plain = e?.data?.sqlstate === "57014" ? null : e?.data?.plain;
      setState({ loading: false, result: null, error: plain ?? message });
    }
  };

  return (
    <div className={styles.check}>
      <Button variant={7} onClick={run} loading={state.loading} title="Check the current data">
        Check now
      </Button>
      {state.result && (
        <Text variant={state.result.ok ? "hint" : "error"} as="span">
          {resultText(check, state.result)}
        </Text>
      )}
      {state.error && <Alert tone="error">{state.error}</Alert>}
    </div>
  );
};
