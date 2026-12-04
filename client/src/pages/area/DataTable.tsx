import { useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

// Tabla con orden al pulsar la cabecera y un filtro bajo cada columna.
//   · filter "text":   busca dentro del texto de la columna (sin tildes ni mayúsculas).
//   · filter "select": desplegable con los valores que hay en la columna.
//   · filter "range":  mínimo y máximo (números o importes).

type SortValue = string | number | null | undefined;

export interface Column<T> {
  key: string;
  header: string;
  cell: (row: T) => ReactNode;
  align?: "right";
  // Valor para ordenar (por defecto, el del filtro).
  sortValue?: (row: T) => SortValue;
  filter?:
    | { type: "text"; value: (row: T) => string }
    | { type: "select"; value: (row: T) => string; order?: string[] }
    | { type: "range"; value: (row: T) => number; scale?: number }; // scale: 100 para importes en céntimos
}

const ANY = "__todos__";
const normalize = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function DataTable<T>({
  rows,
  columns,
  rowKey,
  defaultSort,
  empty = "No hay resultados.",
}: {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  defaultSort?: { key: string; dir: "asc" | "desc" };
  empty?: string;
}) {
  const [sort, setSort] = useState(defaultSort ?? null);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [ranges, setRanges] = useState<Record<string, { min: string; max: string }>>({});

  const options = useMemo(() => {
    const out: Record<string, string[]> = {};
    for (const c of columns) {
      if (c.filter?.type !== "select") continue;
      const get = c.filter.value;
      const values = Array.from(new Set(rows.map((r) => get(r))));
      const order = c.filter.order;
      values.sort((a, b) =>
        order ? (order.indexOf(a) + 1 || 999) - (order.indexOf(b) + 1 || 999) || a.localeCompare(b, "es") : a.localeCompare(b, "es")
      );
      out[c.key] = values;
    }
    return out;
  }, [rows, columns]);

  const visible = useMemo(() => {
    const filtered = rows.filter((r) =>
      columns.every((c) => {
        const f = c.filter;
        if (!f) return true;
        if (f.type === "text") {
          const q = normalize((filters[c.key] ?? "").trim());
          return !q || normalize(f.value(r)).includes(q);
        }
        if (f.type === "select") {
          const v = filters[c.key];
          return !v || v === ANY || f.value(r) === v;
        }
        const rg = ranges[c.key];
        if (!rg) return true;
        const scale = f.scale ?? 1;
        const n = f.value(r);
        const min = rg.min.trim() === "" ? null : Number(rg.min.replace(",", ".")) * scale;
        const max = rg.max.trim() === "" ? null : Number(rg.max.replace(",", ".")) * scale;
        return (min === null || Number.isNaN(min) || n >= min) && (max === null || Number.isNaN(max) || n <= max);
      })
    );
    if (!sort) return filtered;
    const col = columns.find((c) => c.key === sort.key);
    if (!col) return filtered;
    const get: (r: T) => SortValue =
      col.sortValue ?? (col.filter ? (r) => col.filter!.value(r) as SortValue : () => null);
    const dir = sort.dir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const va = get(a);
      const vb = get(b);
      // Los vacíos siempre al final.
      if (va == null || va === "") return vb == null || vb === "" ? 0 : 1;
      if (vb == null || vb === "") return -1;
      if (typeof va === "number" && typeof vb === "number") return (va - vb) * dir;
      return String(va).localeCompare(String(vb), "es", { numeric: true }) * dir;
    });
  }, [rows, columns, filters, ranges, sort]);

  const toggleSort = (key: string) =>
    setSort((s) => (s?.key !== key ? { key, dir: "asc" } : s.dir === "asc" ? { key, dir: "desc" } : null));

  const active =
    Object.values(filters).some((v) => v && v !== ANY) ||
    Object.values(ranges).some((r) => r.min.trim() || r.max.trim());

  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-2 text-sm text-muted-foreground">
        <span>{visible.length === rows.length ? `${rows.length} filas` : `${visible.length} de ${rows.length} filas`}</span>
        {active && (
          <Button variant="ghost" size="sm" onClick={() => { setFilters({}); setRanges({}); }}>
            <X className="size-4" /> Quitar filtros
          </Button>
        )}
      </div>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              {columns.map((c) => {
                const sortable = Boolean(c.sortValue || c.filter);
                const Icon = sort?.key !== c.key ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
                return (
                  <TableHead key={c.key} className={c.align === "right" ? "text-right" : undefined}
                    aria-sort={sort?.key === c.key ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}>
                    {sortable ? (
                      <button type="button" onClick={() => toggleSort(c.key)}
                        className={`inline-flex items-center gap-1 hover:text-primary ${sort?.key === c.key ? "text-primary" : ""}`}>
                        {c.header}
                        <Icon className={`size-3.5 ${sort?.key === c.key ? "" : "opacity-40"}`} />
                      </button>
                    ) : (
                      c.header
                    )}
                  </TableHead>
                );
              })}
            </TableRow>
            <TableRow className="hover:bg-transparent">
              {columns.map((c) => (
                <TableHead key={c.key} className="pb-2 align-top font-normal">
                  {c.filter?.type === "text" && (
                    <Input className="h-8 min-w-28" placeholder="Filtrar…" value={filters[c.key] ?? ""}
                      onChange={(e) => setFilters((f) => ({ ...f, [c.key]: e.target.value }))} />
                  )}
                  {c.filter?.type === "select" && (
                    <Select value={filters[c.key] ?? ANY} onValueChange={(v) => setFilters((f) => ({ ...f, [c.key]: v }))}>
                      <SelectTrigger size="sm" className="h-8 min-w-28"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value={ANY}>Todos</SelectItem>
                        {(options[c.key] ?? []).map((v) => (
                          <SelectItem key={v} value={v}>{v}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  {c.filter?.type === "range" && (
                    <div className="flex min-w-32 gap-1">
                      {(["min", "max"] as const).map((k) => (
                        <Input key={k} className="h-8 w-16 px-2" inputMode="decimal" placeholder={k === "min" ? "Mín" : "Máx"}
                          value={ranges[c.key]?.[k] ?? ""}
                          onChange={(e) =>
                            setRanges((r) => ({ ...r, [c.key]: { ...(r[c.key] ?? { min: "", max: "" }), [k]: e.target.value } }))
                          } />
                      ))}
                    </div>
                  )}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.length === 0 ? (
              <TableRow>
                <TableCell colSpan={columns.length} className="py-6 text-center text-muted-foreground">{empty}</TableCell>
              </TableRow>
            ) : (
              visible.map((r) => (
                <TableRow key={rowKey(r)}>
                  {columns.map((c) => (
                    <TableCell key={c.key} className={c.align === "right" ? "text-right" : undefined}>{c.cell(r)}</TableCell>
                  ))}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
