// Contenido para Instagram: cliente de la API (Instagram con inicio de sesión
// de Facebook para empresas, host graph.facebook.com). Ver
// docs/contenido-publicacion.md y la guía oficial:
// https://developers.facebook.com/docs/instagram-platform/content-publishing/
//
// Protecciones que viven aquí:
// · Las llamadas que CREAN algo (contenedores y media_publish) solo salen si
//   VERCEL_ENV es «production». Fuera de producción lanzan un error antes de
//   tocar la red, las llame quien las llame.
// · El identificador de acceso va en la cabecera Authorization, nunca en la
//   URL, y se borra de cualquier mensaje de error antes de devolverlo.

export const GRAPH_VERSION = "v27.0"; // última versión estable al escribirlo (30/11/2026)
export const GRAPH_HOST = "https://graph.facebook.com";

export type Fetch = typeof fetch;

export class ErrorInstagram extends Error {
  readonly codigo: number | null;
  readonly subcodigo: number | null;
  // true si no hubo respuesta (red caída, tiempo agotado): no se sabe si llegó.
  readonly sinRespuesta: boolean;
  constructor(mensaje: string, o: { codigo?: number | null; subcodigo?: number | null; sinRespuesta?: boolean } = {}) {
    super(mensaje);
    this.name = "ErrorInstagram";
    this.codigo = o.codigo ?? null;
    this.subcodigo = o.subcodigo ?? null;
    this.sinRespuesta = o.sinRespuesta ?? false;
  }
}

// Errores de la API en lenguaje llano.
function traducir(codigo: number | null, subcodigo: number | null, mensaje: string): string {
  if (codigo === 190) return "El acceso a Instagram ha caducado o ya no es válido. Hay que renovar INSTAGRAM_ACCESS_TOKEN en Vercel.";
  if (codigo === 10 || codigo === 200 || codigo === 803) return "La conexión no tiene permiso para publicar en esta cuenta de Instagram (permisos instagram_basic e instagram_content_publish).";
  if (codigo === 100 && /does not exist|cannot be loaded|missing permissions/i.test(mensaje)) return "No se encuentra la cuenta de Instagram configurada (revisa INSTAGRAM_ACCOUNT_ID) o falta permiso para verla.";
  if (codigo === 4 || codigo === 17 || codigo === 32 || codigo === 613) return "Instagram ha limitado temporalmente las peticiones. Vuelve a intentarlo dentro de un rato.";
  if (codigo === 9 || subcodigo === 2207042) return "Se ha alcanzado el máximo de publicaciones por día que Instagram permite desde la API.";
  if (codigo === 9007 || subcodigo === 2207027) return "Instagram todavía no había terminado de preparar el contenido. Vuelve a intentarlo en unos minutos.";
  if (subcodigo === 2207026 || subcodigo === 2207023) return "Instagram no admite el vídeo (formato o códec). Tiene que ser MP4 o MOV con vídeo H.264 o HEVC y audio AAC.";
  if (subcodigo === 2207052 || subcodigo === 2207003 || subcodigo === 2207004 || subcodigo === 2207005) return "Instagram no ha podido descargar o aceptar la imagen o el vídeo (comprueba que el archivo se abre desde su dirección pública).";
  if (subcodigo === 2207009 || subcodigo === 2207010) return "Instagram no admite la proporción de la imagen o el pie de foto es demasiado largo.";
  if (codigo === 1 || codigo === 2) return "Instagram ha tenido un fallo temporal. Vuelve a intentarlo en unos minutos.";
  return `Instagram ha rechazado la petición${mensaje ? `: ${mensaje}` : "."}`;
}

export interface ClienteInstagram {
  cuenta(): Promise<{ username: string }>;
  limite(): Promise<{ usadas: number; total: number | null }>;
  crearImagen(p: { imageUrl: string; caption?: string; altText?: string; enCarrusel?: boolean }): Promise<string>;
  crearCarrusel(p: { hijos: string[]; caption: string }): Promise<string>;
  crearReel(p: { videoUrl: string; caption: string; coverUrl?: string }): Promise<string>;
  estadoContenedor(id: string): Promise<string>;
  publicar(contenedorId: string): Promise<string>;
  enlace(mediaId: string): Promise<string | null>;
  recientes(n?: number): Promise<Array<{ id: string; caption: string; timestamp: string; permalink: string | null }>>;
}

export function crearClienteInstagram(o: {
  token: string | undefined;
  cuentaId: string | undefined;
  entorno: string | undefined; // VERCEL_ENV
  fetchFn?: Fetch;
  timeoutMs?: number;
}): ClienteInstagram {
  const fetchFn = o.fetchFn ?? fetch;
  const limpiar = (s: string) => (o.token ? s.split(o.token).join("«…»") : s);

  async function llamar(metodo: "GET" | "POST", ruta: string, params: Record<string, string | undefined>, crea = false): Promise<Record<string, unknown>> {
    if (crea && o.entorno !== "production") {
      throw new ErrorInstagram("Bloqueado: solo se crea contenido en Instagram desde producción.");
    }
    if (!o.token || !o.cuentaId) {
      throw new ErrorInstagram("La conexión con Instagram no está configurada (faltan INSTAGRAM_ACCESS_TOKEN o INSTAGRAM_ACCOUNT_ID en Vercel).");
    }
    const limpio = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== "")) as Record<string, string>;
    const url = new URL(`${GRAPH_HOST}/${GRAPH_VERSION}/${ruta}`);
    if (metodo === "GET") for (const [k, v] of Object.entries(limpio)) url.searchParams.set(k, v);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 30_000);
    let resp: Response;
    try {
      resp = await fetchFn(url.toString(), {
        method: metodo,
        headers: { Authorization: `Bearer ${o.token}`, ...(metodo === "POST" ? { "Content-Type": "application/json" } : {}) },
        ...(metodo === "POST" ? { body: JSON.stringify(limpio) } : {}),
        signal: ctrl.signal,
      });
    } catch {
      throw new ErrorInstagram("Instagram no ha respondido (fallo de red o tiempo agotado).", { sinRespuesta: true });
    } finally {
      clearTimeout(timer);
    }
    const cuerpo = (await resp.json().catch(() => null)) as
      | (Record<string, unknown> & { error?: { message?: string; code?: number; error_subcode?: number; error_user_msg?: string } })
      | null;
    if (!resp.ok || !cuerpo || cuerpo.error) {
      const e = cuerpo?.error;
      if (!e && resp.status >= 500) throw new ErrorInstagram("Instagram ha tenido un fallo temporal y no se sabe si la petición llegó.", { sinRespuesta: true });
      const mensaje = limpiar(String(e?.error_user_msg || e?.message || `HTTP ${resp.status}`)).slice(0, 300);
      throw new ErrorInstagram(traducir(e?.code ?? null, e?.error_subcode ?? null, mensaje), {
        codigo: e?.code ?? null, subcodigo: e?.error_subcode ?? null, sinRespuesta: resp.status >= 500,
      });
    }
    return cuerpo;
  }

  const id = (c: Record<string, unknown>) => {
    if (typeof c.id !== "string" || !c.id) throw new ErrorInstagram("Instagram no ha devuelto el identificador esperado.");
    return c.id;
  };
  const cuenta = () => o.cuentaId ?? "";

  return {
    async cuenta() {
      const c = await llamar("GET", cuenta(), { fields: "username" });
      return { username: String(c.username ?? "") };
    },
    async limite() {
      const c = await llamar("GET", `${cuenta()}/content_publishing_limit`, { fields: "quota_usage,config" });
      const fila = (Array.isArray(c.data) ? c.data[0] : null) as { quota_usage?: number; config?: { quota_total?: number } } | null;
      return { usadas: Number(fila?.quota_usage ?? 0), total: fila?.config?.quota_total ?? null };
    },
    async crearImagen(p) {
      return id(await llamar("POST", `${cuenta()}/media`, {
        image_url: p.imageUrl,
        caption: p.enCarrusel ? undefined : p.caption, // el pie no se admite en los elementos de un carrusel
        alt_text: p.altText?.slice(0, 1000),
        is_carousel_item: p.enCarrusel ? "true" : undefined,
      }, true));
    },
    async crearCarrusel(p) {
      return id(await llamar("POST", `${cuenta()}/media`, { media_type: "CAROUSEL", children: p.hijos.join(","), caption: p.caption }, true));
    },
    async crearReel(p) {
      return id(await llamar("POST", `${cuenta()}/media`, {
        media_type: "REELS", video_url: p.videoUrl, caption: p.caption, cover_url: p.coverUrl, share_to_feed: "true",
      }, true));
    },
    async estadoContenedor(contenedorId) {
      const c = await llamar("GET", contenedorId, { fields: "status_code" });
      return String(c.status_code ?? "");
    },
    async publicar(contenedorId) {
      return id(await llamar("POST", `${cuenta()}/media_publish`, { creation_id: contenedorId }, true));
    },
    async enlace(mediaId) {
      const c = await llamar("GET", mediaId, { fields: "permalink" });
      return typeof c.permalink === "string" ? c.permalink : null;
    },
    async recientes(n = 5) {
      const c = await llamar("GET", `${cuenta()}/media`, { fields: "id,caption,timestamp,permalink", limit: String(n) });
      const filas = (Array.isArray(c.data) ? c.data : []) as Array<Record<string, unknown>>;
      return filas.map((f) => ({
        id: String(f.id ?? ""), caption: String(f.caption ?? ""), timestamp: String(f.timestamp ?? ""),
        permalink: typeof f.permalink === "string" ? f.permalink : null,
      }));
    },
  };
}

// «Comprobar conexión»: solo lee. Funciona también en Preview.
export async function comprobarConexion(ig: ClienteInstagram): Promise<{ ok: true; mensaje: string } | { ok: false; mensaje: string }> {
  try {
    const { username } = await ig.cuenta();
    let uso = "";
    try {
      const l = await ig.limite();
      uso = l.total ? ` Publicaciones por la API en las últimas 24 horas: ${l.usadas} de ${l.total}.` : ` Publicaciones por la API en las últimas 24 horas: ${l.usadas}.`;
    } catch { /* el nombre basta */ }
    return { ok: true, mensaje: `Conectado como @${username}.${uso}` };
  } catch (e) {
    return { ok: false, mensaje: e instanceof ErrorInstagram ? e.message : "No se ha podido comprobar la conexión con Instagram." };
  }
}
