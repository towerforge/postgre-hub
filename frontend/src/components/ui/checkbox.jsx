// Casilla del kit: caja con tilde y etiqueta opcional, operable con teclado.
import { Check } from "lucide-react";
import styles from "@/css/ui/checkbox.module.css";

/**
 * Casilla controlada (`checked` + `onChange(next)`), operable con teclado.
 * `description` es el texto secundario bajo la etiqueta. Sin `label` visible
 * (una columna de tabla ya rotulada), `aria-label` le da nombre.
 */
export const Checkbox = ({
  checked,
  onChange,
  label,
  description,
  disabled,
  "aria-label": ariaLabel,
}) => {
  return (
    <div
      className={`${styles.root} ${description ? styles.withDescription : ""} ${disabled ? styles.disabled : ""}`}
      onClick={() => !disabled && onChange(!checked)}
      role="checkbox"
      aria-checked={checked}
      aria-disabled={disabled || undefined}
      aria-label={ariaLabel}
      tabIndex={disabled ? -1 : 0}
      onKeyDown={(e) => {
        if (!disabled && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onChange(!checked);
        }
      }}
    >
      <div className={`${styles.box} ${checked ? styles.checked : ""}`}>
        <span className={styles.tick}>
          <Check size={9} strokeWidth={3} />
        </span>
      </div>
      {(label || description) && (
        <span className={styles.text}>
          {label && <span className={styles.label}>{label}</span>}
          {description && <span className={styles.description}>{description}</span>}
        </span>
      )}
    </div>
  );
};
