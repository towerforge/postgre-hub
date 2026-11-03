// Tabla de datos del kit. En escritorio es una tabla; en móvil cada fila pasa a
// ser una tarjeta con «cabecera: valor», porque una tabla ancha no cabe. La
// columna con cabecera vacía se trata como la de acciones y en la tarjeta va
// al pie. Dos aspectos: 1 en caja (borde y cabecera rellena, el de siempre) y
// 2 llano (sin caja, solo rayas entre filas), para formularios en rejilla como
// las columnas del diseñador de tablas.
import styles from "@/css/ui/table.module.css";

const VARIANT_CLASS = { 1: "", 2: styles.plain };

/**
 * `variant`: 1 en caja (por defecto) o 2 llano. `rowClassName(row)` añade una
 * clase a la fila (y a su tarjeta en móvil) para marcar su estado.
 * `columns` es una lista de `{ key, header, render(row), align?: "left" | "right", shrink? }`;
 * `shrink` ajusta la columna a su contenido. `keyExtractor(row)` da la clave de
 * cada fila y `onRowHover` recibe la fila o `null` al salir.
 */
export const Table = ({
  columns,
  data,
  keyExtractor,
  emptyMessage = "No results found.",
  onRowClick,
  onRowHover,
  rowStyle,
  rowClassName,
  variant = 1,
}) => {
  if (data.length === 0) {
    return <div className={styles.empty}>{emptyMessage}</div>;
  }

  const contentCols = columns.filter((col) => col.header !== "");
  const actionCol = columns.find((col) => col.header === "");

  return (
    <>
      <div className={`${styles.tableView} ${VARIANT_CLASS[variant] ?? ""}`}>
        <div className={styles.wrap}>
          <table className={styles.table}>
            <thead className={styles.thead}>
              <tr className={styles.tr}>
                {columns.map((col) => {
                  const cls = [
                    styles.th,
                    col.align === "right" ? styles.right : "",
                    col.shrink ? styles.shrink : "",
                  ]
                    .filter(Boolean)
                    .join(" ");
                  return (
                    <th key={col.key} className={cls}>
                      {col.header}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className={styles.tbody}>
              {data.map((row) => (
                <tr
                  key={keyExtractor(row)}
                  className={`${styles.tr} ${rowClassName?.(row) ?? ""}`}
                  style={{ cursor: onRowClick ? "pointer" : undefined, ...rowStyle?.(row) }}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  onMouseEnter={onRowHover ? () => onRowHover(row) : undefined}
                  onMouseLeave={onRowHover ? () => onRowHover(null) : undefined}
                >
                  {columns.map((col) => {
                    const cls = [
                      styles.td,
                      col.align === "right" ? styles.right : "",
                      col.shrink ? styles.shrink : "",
                    ]
                      .filter(Boolean)
                      .join(" ");
                    return (
                      <td key={col.key} className={cls}>
                        {col.render(row)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className={styles.cardView}>
        {data.map((row) => (
          <div
            key={keyExtractor(row)}
            className={`${styles.card} ${rowClassName?.(row) ?? ""}`}
            style={{ cursor: onRowClick ? "pointer" : undefined, ...rowStyle?.(row) }}
            onClick={onRowClick ? () => onRowClick(row) : undefined}
          >
            {contentCols.map((col) => (
              <div key={col.key} className={styles.cardRow}>
                <span className={styles.cardLabel}>{col.header}</span>
                <span className={styles.cardValue}>{col.render(row)}</span>
              </div>
            ))}
            {actionCol && <div className={styles.cardActions}>{actionCol.render(row)}</div>}
          </div>
        ))}
      </div>
    </>
  );
};

/** Celda con icono delante del contenido. */
export const TableCell = ({ icon, children }) => {
  return (
    <span className={styles.cell}>
      {icon && <span className={styles.icon}>{icon}</span>}
      {children}
    </span>
  );
};
