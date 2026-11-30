// Imitación en memoria del cliente de Supabase (solo lo que usa
// server/contenido) para probar la generación y la publicación sin red.
type Fila = Record<string, unknown>;
type Filtro = (f: Fila) => boolean;

export interface FakeDb {
  tablas: Record<string, Fila[]>;
  subidas: string[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: any;
}

export function crearFake(inicial: Record<string, Fila[]> = {}): FakeDb {
  const tablas: Record<string, Fila[]> = {
    contenido_temas: [], contenido_publicaciones: [], contenido_fotos: [], contenido_registro: [],
    contenido_ajustes: [{ id: 1, generacion_activa: true, publicacion_real: false, mencion_consulta_cada: 20 }],
    profiles: [{ id: "adm", role: "admin", active: true, email: "silvia@example.com" }],
    ...inicial,
  };
  const subidas: string[] = [];
  let serie = 0;

  function consulta(tabla: string) {
    const filtros: Filtro[] = [];
    let modo: "select" | "update" | "insert" = "select";
    let cambios: Fila = {};
    let nuevas: Fila[] = [];
    let orden: Array<{ col: string; asc: boolean; nullsFirst?: boolean }> = [];
    let limite = Infinity;
    let contar = false;
    let cabeza = false;
    let unica = false;
    const creadas: Fila[] = [];

    const ejecutar = () => {
      const filas = (tablas[tabla] ??= []);
      if (modo === "insert") {
        for (const n of nuevas) {
          if (tabla === "contenido_publicaciones") {
            const choca = filas.some((f) => f.fecha_publicacion === n.fecha_publicacion && f.estado !== "descartada" && (n.estado ?? "pendiente") !== "descartada");
            if (choca) return { data: null, error: { code: "23505", message: "duplicate" } };
          }
          const fila = { id: `id-${++serie}`, created_at: new Date(Date.now() + serie).toISOString(), estado: tabla === "contenido_publicaciones" ? "pendiente" : undefined, ...n };
          filas.push(fila);
          creadas.push(fila);
        }
        const data = creadas.map((f) => ({ ...f }));
        return { data: unica ? data[0] ?? null : data, error: null };
      }
      let sel = filas.filter((f) => filtros.every((x) => x(f)));
      if (modo === "update") {
        for (const f of sel) Object.assign(f, cambios);
        return { data: unica ? sel[0] ?? null : sel.map((f) => ({ ...f })), error: null };
      }
      for (const o of [...orden].reverse()) {
        sel = [...sel].sort((a, b) => {
          const x = a[o.col] as string | null, y = b[o.col] as string | null;
          if (x == null || y == null) return x == y ? 0 : (x == null) === Boolean(o.nullsFirst) ? -1 : 1;
          return (x < y ? -1 : x > y ? 1 : 0) * (o.asc ? 1 : -1);
        });
      }
      const count = sel.length;
      sel = sel.slice(0, limite).map((f) => ({ ...f }));
      if (cabeza) return { data: null, count, error: null };
      return { data: unica ? sel[0] ?? null : sel, ...(contar ? { count } : {}), error: null };
    };

    const q = {
      select(_cols?: string, o?: { count?: string; head?: boolean }) { if (o?.count) contar = true; if (o?.head) cabeza = true; return q; },
      insert(v: Fila | Fila[]) { modo = "insert"; nuevas = Array.isArray(v) ? v : [v]; return q; },
      update(v: Fila) { modo = "update"; cambios = v; return q; },
      eq(c: string, v: unknown) { filtros.push((f) => f[c] === v); return q; },
      neq(c: string, v: unknown) { filtros.push((f) => f[c] !== v); return q; },
      in(c: string, v: unknown[]) { filtros.push((f) => v.includes(f[c])); return q; },
      gte(c: string, v: string) { filtros.push((f) => (f[c] as string) >= v); return q; },
      lte(c: string, v: string) { filtros.push((f) => (f[c] as string) <= v); return q; },
      order(col: string, o: { ascending?: boolean; nullsFirst?: boolean } = {}) { orden.push({ col, asc: o.ascending !== false, nullsFirst: o.nullsFirst }); return q; },
      limit(n: number) { limite = n; return q; },
      maybeSingle() { unica = true; return Promise.resolve(ejecutar()); },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(ejecutar()).then(res, rej); },
    };
    return q;
  }

  const admin = {
    from: (t: string) => consulta(t),
    storage: {
      from: () => ({
        upload: async (ruta: string) => { subidas.push(ruta); return { error: null }; },
        getPublicUrl: (ruta: string) => ({ data: { publicUrl: `https://fake.supabase.co/storage/v1/object/public/contenido-instagram/${ruta}` } }),
        list: async () => ({ data: [] }),
        remove: async () => ({ error: null }),
      }),
    },
  };
  return { tablas, subidas, admin };
}
