// Pastilla del kit: contador (cambios pendientes, número de elementos) o
// etiqueta corta de estado (New, Renamed, Will be deleted). El `tone` es
// semántico, no un tipo visual: accent y neutral para contar; success, warning
// y danger para decir qué le pasa a algo.
import styles from "@/css/ui/badge.module.css";

const TONES = ["accent", "neutral", "success", "warning", "danger"];

/** `tone`: accent (por defecto), neutral, success, warning o danger. */
export const Badge = ({ tone = "accent", className = "", children }) => {
  const toneClass = styles[TONES.includes(tone) ? tone : "accent"];
  return <span className={`${styles.badge} ${toneClass} ${className}`}>{children}</span>;
};
