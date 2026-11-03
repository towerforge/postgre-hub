// Fila del árbol del esquema de /connections/:id con su menú de acciones
// (docs/table-designer.md §2). El clic derecho no se descubre solo ni existe
// en táctil, así que el mismo menú se abre de tres formas: clic derecho (o la
// tecla de menú contextual), el botón `⋯` de la fila y el teclado (Tab hasta
// `⋯`, o Shift+F10 sobre la fila). El menú es el `Menu` del kit anclado a `⋯`;
// el clic derecho solo lo pulsa, para no tener un segundo menú flotante.
import { MoreHorizontal } from "lucide-react";
import { Button, Menu } from "@/components/ui";
import styles from "@/css/schema-tree.module.css";

// Lo que pasa dentro del menú no debe llegar a la fila: un Enter en una opción
// abriría además los datos de la tabla, y un clic la seleccionaría.
const stop = (e) => e.stopPropagation();

/**
 * - `selected`: fila elegida; `onSelect` la elige (clic, clic derecho).
 * - `onToggle`: en las filas de schema, plegar o desplegar. Va aparte de
 *   `onSelect` porque el clic derecho elige la fila pero no debe plegarla.
 * - `onActivate`: doble clic o Enter (abrir los datos, plegar el schema).
 * - `glyph`, `glyphColor`, `name`, `meta`, `indent`: lo que se pinta.
 * - `menu`: opciones del menú (`MenuItem`…); sin él la fila no tiene menú.
 * - `menuLabel`: nombre accesible del menú y del botón `⋯`.
 * - `expanded`: en las filas de schema, si está desplegado (para lectores de pantalla).
 */
export const TreeRow = ({
  selected = false,
  onSelect,
  onToggle,
  onActivate,
  glyph,
  glyphColor,
  name,
  meta,
  indent,
  menu,
  menuLabel,
  expanded,
}) => {
  const openMenu = (e) => {
    if (!menu) return;
    // El menú del navegador no aporta nada aquí y taparía el nuestro
    e.preventDefault();
    onSelect?.();
    const trigger = e.currentTarget.querySelector("[aria-haspopup=menu]");
    if (trigger && trigger.getAttribute("aria-expanded") !== "true") trigger.click();
  };

  // Clic, Espacio o Enter sin `onActivate`: elegir y, si es un schema, plegar
  const choose = () => {
    onSelect?.();
    onToggle?.();
  };

  const onKeyDown = (e) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") {
      e.preventDefault();
      if (onActivate) onActivate();
      else choose();
    } else if (e.key === " ") {
      e.preventDefault();
      choose();
    } else if (e.key === "F10" && e.shiftKey) {
      openMenu(e);
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      aria-expanded={expanded}
      className={`row${selected ? " sel" : ""}${menu ? ` ${styles.hasMenu}` : ""}`}
      onClick={choose}
      onDoubleClick={() => {
        onSelect?.();
        onActivate?.();
      }}
      onKeyDown={onKeyDown}
      onContextMenu={openMenu}
      style={indent ? { paddingLeft: indent } : undefined}
    >
      <span className="glyph" style={glyphColor ? { color: glyphColor } : undefined}>
        {glyph}
      </span>
      <span className="name">{name}</span>
      {meta != null && <span className="meta">{meta}</span>}
      {menu && (
        <span
          className={styles.menuSlot}
          onClick={stop}
          onDoubleClick={stop}
          onKeyDown={stop}
          onContextMenu={(e) => {
            e.preventDefault();
            stop(e);
          }}
        >
          <Menu
            align="end"
            portal
            label={menuLabel}
            minWidth={180}
            trigger={(props, { open }) => (
              <Button variant={8} label={menuLabel} active={open} {...props}>
                <MoreHorizontal size={14} />
              </Button>
            )}
          >
            {menu}
          </Menu>
        </span>
      )}
    </div>
  );
};
