// Modal del kit: superposición con desenfoque y panel centrado con cabecera
// (título + cerrar), cuerpo con scroll y pie opcional. Se pinta en un portal
// sobre `body`, bloquea el scroll de la página mientras está abierto y se
// cierra con Escape. Entra y sale animado (motion), por eso decide `open` y no
// quien lo usa montándolo o desmontándolo. Si aun así se monta condicionalmente,
// basta envolverlo en `<AnimatePresence>`: la salida se propaga hasta aquí.
//
// Foco: al abrir entra en el panel (en el campo con `autoFocus` si lo hay, si
// no en el propio panel), Tab no sale de él y al cerrar vuelve a donde estaba.
// Con modales apilados (la confirmación de producción sobre otro) solo el de
// arriba atiende Escape y Tab, así que el de debajo no recibe nada.
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { X } from "lucide-react";
import { Button } from "./button";
import styles from "@/css/ui/modal.module.css";

// Modales abiertos, del de abajo al de arriba
const stack = [];
const isTop = (id) => stack[stack.length - 1] === id;

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])';

const SIZE_CLASS = {
  sm: styles.sizeSm,
  md: styles.sizeMd,
  lg: styles.sizeLg,
  xl: styles.sizeXl,
};

/**
 * - `title`: título de la cabecera; si se omite, no hay cabecera.
 * - `footer`: zona fija inferior, normalmente las acciones.
 * - `size`: ancho predefinido (sm, md = 520px, lg, xl); se ignora si hay `width`.
 * - `width` / `height`: fuerzan el tamaño del panel (`"90vw"`, `560`…).
 * - `closeOnOverlayClick`: cerrar al pulsar fuera (por defecto sí).
 * - `hideClose`: oculta la X (p. ej. en confirmaciones).
 * - `bodyFlush`: quita el relleno del cuerpo cuando el contenido gestiona su propio layout.
 * - `zIndex`: orden de apilado; súbelo para pintar encima de otro modal (por defecto 9999).
 */
export const Modal = ({
  open,
  onClose,
  title,
  children,
  footer,
  size = "md",
  width,
  height,
  closeOnOverlayClick = true,
  hideClose = false,
  bodyFlush = false,
  zIndex,
}) => {
  useEffect(() => {
    if (!open) return;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, [open]);

  const id = useId();
  const titleId = `${id}-title`;
  const panelRef = useRef(null);

  // Apilado y foco: entrar al abrir, volver al cerrar
  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement;
    stack.push(id);
    // Tras montar: si un campo con autoFocus ya tiene el foco, se respeta
    const t = setTimeout(() => {
      const panel = panelRef.current;
      if (panel && !panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
    }, 0);
    return () => {
      clearTimeout(t);
      const at = stack.indexOf(id);
      if (at >= 0) stack.splice(at, 1);
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [open, id]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (!isTop(id)) return;
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      // Trampa de foco: Tab da la vuelta dentro del panel
      const panel = panelRef.current;
      if (!panel) return;
      const items = [...panel.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent);
      if (items.length === 0) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const inside = panel.contains(document.activeElement);
      if (
        e.shiftKey &&
        (document.activeElement === first || !inside || document.activeElement === panel)
      ) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose, id]);

  // Montado mientras está abierto o saliendo. Un modal cerrado no deja un
  // AnimatePresence vacío que, con `propagate`, bloquearía la salida del padre.
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);

  const widthOverride = width !== undefined ? { width, maxWidth: "none" } : undefined;
  const heightOverride = height !== undefined ? { height, maxHeight: "none" } : undefined;

  if (!present) return null;

  return createPortal(
    // `propagate`: un AnimatePresence de fuera que retire el modal también
    // dispara esta salida
    <AnimatePresence propagate onExitComplete={() => setPresent(false)}>
      {open && (
        <motion.div
          className={styles.overlay}
          style={zIndex !== undefined ? { zIndex } : undefined}
          onClick={(e) => {
            if (closeOnOverlayClick && e.target === e.currentTarget) onClose();
          }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          // La salida es más corta que la entrada: cerrar no debe hacer esperar
          exit={{ opacity: 0, transition: { duration: 0.18, ease: "easeIn" } }}
          transition={{ duration: 0.22, ease: "easeOut" }}
        >
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={title !== undefined ? titleId : undefined}
            tabIndex={-1}
            className={`${styles.panel} ${widthOverride ? "" : SIZE_CLASS[size]}`}
            style={{ ...widthOverride, ...heightOverride }}
            initial={{ opacity: 0, scale: 0.92, y: 16 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{
              opacity: 0,
              scale: 0.96,
              y: 8,
              transition: { duration: 0.16, ease: [0.4, 0, 1, 1] },
            }}
            transition={{ duration: 0.28, ease: [0.22, 0.9, 0.36, 1] }}
          >
            {title !== undefined && (
              <div className={styles.header}>
                <span id={titleId} className={styles.title}>
                  {title}
                </span>
                {!hideClose && (
                  <Button variant={8} label="Close" onClick={onClose}>
                    <X size={16} />
                  </Button>
                )}
              </div>
            )}
            <div className={`${styles.body} ${bodyFlush ? styles.bodyFlush : ""}`}>{children}</div>
            {footer && <div className={styles.footer}>{footer}</div>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
};
