// Árbol del esquema de la conexión abierta: tablas y vistas, tipos,
// secuencias y rutinas agrupados por esquema. Solo pinta y avisa: los datos y
// lo que pasa al abrir un objeto los decide la pantalla /connections/:id.
// Las tablas y los schemas tienen su menú (View data · Edit table, New table
// here · New schema…), la cabecera "+ New table" y un schema vacío ofrece
// "Create the first table": son las entradas al diseñador de tablas.
import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  ChevronRight,
  Table2,
  Eye,
  Shapes,
  ListOrdered,
  SquareFunction,
  Plus,
} from "lucide-react";
import {
  Spinner,
  Splitter,
  Button,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  useResizable,
} from "@/components/ui";
import { TreeRow } from "./_schema-tree-row";
import treeStyles from "@/css/schema-tree.module.css";
import { READ_ONLY_REASON } from "@/lib/table-designer";
import { fmtRows, fmtSize, groupBy } from "./_query-utils";

// Color del icono de cada tipo de objeto en el árbol.
const ROW_ICON_COLOR = {
  tables: "var(--om-accent)",
  types: "var(--om-magenta)",
  sequences: "var(--om-cyan)",
  routines: "var(--om-orange)",
};

const rowIcon = (tab, meta) => {
  if (tab === "tables") return meta === "view" ? <Eye size={13} /> : <Table2 size={13} />;
  if (tab === "types") return <Shapes size={13} />;
  if (tab === "sequences") return <ListOrdered size={13} />;
  return <SquareFunction size={13} />;
};

const SIDEBAR_TABS = [
  { id: "tables", label: "tables" },
  { id: "types", label: "types" },
  { id: "sequences", label: "sequences" },
  { id: "routines", label: "routines" },
];

const Empty = () => (
  <div style={{ padding: "24px 14px", textAlign: "center", fontSize: 12, color: "var(--text-3)" }}>
    No items
  </div>
);

/**
 * Árbol del esquema en la barra lateral izquierda (por portal en
 * `#left-sidebar-slot`). Un clic selecciona; doble clic llama a `onOpen*` con
 * el objeto para abrirlo en una pestaña.
 * - `schemas`: todos los schemas de usuario, para enseñar también los vacíos.
 * - `readOnly`: deshabilita crear y editar, con el motivo.
 * - `onNewTable(schema)`, `onEditTable(table)`, `onNewSchema()`: el diseñador.
 */
export const SchemaSidebar = ({
  tables,
  types,
  sequences,
  routines,
  loading,
  onOpenTable,
  onOpenType,
  onOpenSequence,
  onOpenRoutine,
  schemas = [],
  readOnly = false,
  onNewTable,
  onEditTable,
  onNewSchema,
}) => {
  const [sidebarTab, setSidebarTab] = useState("tables");
  const panel = useResizable({ key: "schema", initial: 280, min: 200, max: 600, axis: "x" });
  const [search, setSearch] = useState("");
  const q = search.toLowerCase();
  const filteredTables = tables.filter(
    (t) => t.name.toLowerCase().includes(q) || t.schema.toLowerCase().includes(q),
  );
  const filteredTypes = types.filter(
    (t) => t.name.toLowerCase().includes(q) || t.schema.toLowerCase().includes(q),
  );
  const filteredSequences = sequences.filter(
    (s) => s.name.toLowerCase().includes(q) || s.schema.toLowerCase().includes(q),
  );
  const filteredRoutines = routines.filter(
    (r) => r.name.toLowerCase().includes(q) || r.schema.toLowerCase().includes(q),
  );

  const groupedTables = groupBy(filteredTables);
  const groupedTypes = groupBy(filteredTypes);
  const groupedSequences = groupBy(filteredSequences);
  const groupedRoutines = groupBy(filteredRoutines);

  const [expandedSchemas, setExpandedSchemas] = useState(() => new Set());
  const [activeKey, setActiveKey] = useState(null);
  // Schema de la última fila elegida: ahí crea la tabla "+ New table"
  const [selectedSchema, setSelectedSchema] = useState(null);
  const newTableSchema = selectedSchema ?? schemas[0] ?? tables[0]?.schema ?? "public";

  useEffect(() => {
    const all = new Set([
      ...schemas,
      ...tables.map((t) => t.schema),
      ...types.map((t) => t.schema),
      ...sequences.map((s) => s.schema),
      ...routines.map((r) => r.schema),
    ]);
    setExpandedSchemas(all);
    // Solo se vuelve a desplegar todo cuando cambia el número de objetos, no
    // en cada render en que llegan listas nuevas con el mismo contenido.
  }, [schemas.length, tables.length, types.length, sequences.length, routines.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleSchema = (schema) =>
    setExpandedSchemas((prev) => {
      const next = new Set(prev);
      next.has(schema) ? next.delete(schema) : next.add(schema);
      return next;
    });

  // `menu`: opciones del menú de la fila (solo las tablas lo tienen)
  const itemRow = (key, name, meta, onClick, { schema, menu, menuLabel } = {}) => (
    <TreeRow
      key={key}
      selected={activeKey === key}
      onSelect={() => {
        setActiveKey(key);
        if (schema) setSelectedSchema(schema);
      }}
      onActivate={onClick}
      indent={28}
      glyph={rowIcon(sidebarTab, meta)}
      glyphColor={ROW_ICON_COLOR[sidebarTab]}
      name={name}
      meta={meta}
      menu={menu}
      menuLabel={menuLabel}
    />
  );

  // El motivo del solo lectura va como rótulo bajo las opciones deshabilitadas
  const readOnlyNote = readOnly && <MenuLabel>{READ_ONLY_REASON}</MenuLabel>;

  const tableMenu = (t) => {
    const view = t.type === "VIEW";
    return (
      <>
        <MenuItem onSelect={() => onOpenTable(t)}>View data</MenuItem>
        <MenuItem disabled={readOnly || view || !onEditTable} onSelect={() => onEditTable?.(t)}>
          Edit table
        </MenuItem>
        {/* En solo lectura la estructura se puede ver, aunque no cambiar */}
        {readOnly && !view && onEditTable && (
          <MenuItem onSelect={() => onEditTable(t)}>View structure</MenuItem>
        )}
        {view && !readOnly && <MenuLabel>Views cannot be edited here.</MenuLabel>}
        {readOnlyNote}
      </>
    );
  };

  const schemaMenu = (schema) => (
    <>
      <MenuItem disabled={readOnly || !onNewTable} onSelect={() => onNewTable?.(schema)}>
        New table here
      </MenuItem>
      <MenuSeparator />
      <MenuItem disabled={readOnly || !onNewSchema} onSelect={() => onNewSchema?.()}>
        New schema…
      </MenuItem>
      {readOnlyNote}
    </>
  );

  // Solo los schemas del árbol de tablas tienen menú: crear tablas y schemas
  const schemaGroup = (schema, count, children, { withMenu = false } = {}) => {
    const expanded = expandedSchemas.has(schema);
    return (
      <div key={schema}>
        <TreeRow
          expanded={expanded}
          onSelect={() => setSelectedSchema(schema)}
          onToggle={() => toggleSchema(schema)}
          glyph={expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          name={schema}
          meta={count}
          menu={withMenu ? schemaMenu(schema) : undefined}
          menuLabel={`Actions for schema ${schema}`}
        />
        {expanded && children}
      </div>
    );
  };

  // Un schema sin tablas invita a crear la primera
  const firstTableLink = (schema) => (
    <div key={`first:${schema}`} className={treeStyles.firstTable}>
      <Button
        variant={4}
        disabled={readOnly || !onNewTable}
        title={readOnly ? READ_ONLY_REASON : undefined}
        onClick={() => onNewTable?.(schema)}
      >
        <Plus size={13} />
        Create the first table
      </Button>
    </div>
  );

  // Schemas del árbol de tablas: los que tienen tablas y, sin búsqueda, los vacíos
  const tableSchemas = [
    ...Object.keys(groupedTables),
    ...(q ? [] : schemas.filter((s) => !groupedTables[s])),
  ];

  const [slot, setSlot] = useState(null);
  useEffect(() => {
    setSlot(document.getElementById("left-sidebar-slot"));
  }, []);

  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  if (!slot) return null;

  const currentTab = SIDEBAR_TABS.find((t) => t.id === sidebarTab);
  const currentTotal =
    sidebarTab === "tables"
      ? filteredTables.length
      : sidebarTab === "types"
        ? filteredTypes.length
        : sidebarTab === "sequences"
          ? filteredSequences.length
          : filteredRoutines.length;

  return createPortal(
    <>
      <aside className="tile" style={{ width: panel.size, flexShrink: 0 }}>
        <div className="tile-head">
          <span className="name">Database</span>
          <span className="badge">{currentTotal}</span>
          <span style={{ marginLeft: "auto" }} />
          {sidebarTab === "tables" && (
            <Button
              variant={7}
              disabled={readOnly || !onNewTable}
              title={readOnly ? READ_ONLY_REASON : `Create a table in ${newTableSchema}`}
              onClick={() => onNewTable?.(newTableSchema)}
            >
              <Plus size={13} />
              New table
            </Button>
          )}
          <div ref={menuRef} style={{ position: "relative" }}>
            <Button variant={7} active={menuOpen} onClick={() => setMenuOpen((v) => !v)}>
              {currentTab.label}
              <ChevronDown size={13} />
            </Button>
            {menuOpen && (
              <div className="pos-menu">
                {SIDEBAR_TABS.map(({ id: tid, label }) => (
                  <button
                    key={tid}
                    className={sidebarTab === tid ? "active" : ""}
                    onClick={() => {
                      setSidebarTab(tid);
                      setSearch("");
                      setMenuOpen(false);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="tree" style={{ flex: 1, overflowY: "auto", minHeight: 0 }}>
          {loading ? (
            <div style={{ padding: 16, textAlign: "center" }}>
              <Spinner />
            </div>
          ) : sidebarTab === "tables" ? (
            tableSchemas.length === 0 ? (
              <Empty />
            ) : (
              tableSchemas.map((schema) => {
                const tbls = groupedTables[schema] ?? [];
                return schemaGroup(
                  schema,
                  tbls.length,
                  tbls.length === 0
                    ? firstTableLink(schema)
                    : tbls.map((t) =>
                        itemRow(
                          `t:${t.schema}.${t.name}`,
                          t.name,
                          t.type === "VIEW"
                            ? "view"
                            : fmtSize(t.size_bytes) || fmtRows(t.row_count) || undefined,
                          () => onOpenTable(t),
                          {
                            schema: t.schema,
                            menu: tableMenu(t),
                            menuLabel: `Actions for ${t.name}`,
                          },
                        ),
                      ),
                  { withMenu: true },
                );
              })
            )
          ) : sidebarTab === "types" ? (
            Object.keys(groupedTypes).length === 0 ? (
              <Empty />
            ) : (
              Object.entries(groupedTypes).map(([schema, typs]) =>
                schemaGroup(
                  schema,
                  typs.length,
                  typs.map((t) =>
                    itemRow(`y:${t.schema}.${t.name}`, t.name, t.kind, () => onOpenType(t)),
                  ),
                ),
              )
            )
          ) : sidebarTab === "sequences" ? (
            Object.keys(groupedSequences).length === 0 ? (
              <Empty />
            ) : (
              Object.entries(groupedSequences).map(([schema, seqs]) =>
                schemaGroup(
                  schema,
                  seqs.length,
                  seqs.map((s) =>
                    itemRow(`s:${s.schema}.${s.name}`, s.name, undefined, () => onOpenSequence(s)),
                  ),
                ),
              )
            )
          ) : Object.keys(groupedRoutines).length === 0 ? (
            <Empty />
          ) : (
            Object.entries(groupedRoutines).map(([schema, ruts]) =>
              schemaGroup(
                schema,
                ruts.length,
                ruts.map((r) =>
                  itemRow(`r:${r.schema}.${r.name}`, r.name, r.kind, () => onOpenRoutine(r)),
                ),
              ),
            )
          )}
        </div>
      </aside>
      <Splitter
        orientation="vertical"
        dragging={panel.dragging}
        handleProps={panel.handleProps}
        style={{ marginRight: -10 }}
      />
    </>,
    slot,
  );
};
