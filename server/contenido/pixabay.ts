// Contenido para Instagram: foto automática de Pixabay para el formato «foto»
// cuando no hay fotos propias activas. Ver docs/contenido-publicacion.md.
//
// Condiciones de la API (https://pixabay.com/api/docs/, leídas el 30/11/2026):
// · Hasta 100 peticiones por minuto y clave. Aquí se hace una por búsqueda.
// · Las respuestas se guardan 24 horas (tabla contenido_fotos_busquedas).
// · No se enlazan sus direcciones de forma permanente: la foto se descarga a
//   fotos/ del bucket y se usa desde ahí.
// · Hay que decir de dónde viene la imagen donde se enseña: el panel muestra
//   «Imagen de <autor> en Pixabay».
// · Tamaños: con una clave normal, hasta 1280 px (largeImageURL); con acceso
//   completo aprobado, 1920 px (fullHDURL) y el original (imageURL). Se usa el
//   mayor que venga en la respuesta.
//
// La clave (PIXABAY_API_KEY) va en la URL porque así lo exige la API: esa URL
// no se registra nunca. Sin clave, este módulo no hace nada.
import type { SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { BUCKET, urlPublica } from "./almacenamiento.js";
import type { FotoFila } from "./datos.js";

export const PIXABAY_URL = "https://pixabay.com/api/";
export const CACHE_HORAS = 24;
export const ANCHO_MINIMO = 1280;
const POR_PAGINA = 30;

// Consultas de reserva, por si la descripción no encuentra nada.
export const CONSULTAS_GENERICAS = ["luz natural interior", "taza sobre una mesa", "planta junto a una ventana", "paisaje con niebla"];

export interface OpcionesPixabay {
  key?: string; // por defecto, PIXABAY_API_KEY
  fetchFn?: typeof fetch;
  ahora?: Date;
}

export interface ResultadoPixabay {
  id: number;
  pagina: string;
  url: string; // la de mayor tamaño que permita la clave
  ancho: number;
  alto: number;
  autor: string;
  autor_id: number;
}

export const clavePixabay = (o: OpcionesPixabay = {}): string | undefined => o.key ?? process.env.PIXABAY_API_KEY ?? undefined;

const VACIAS = new Set(["de", "del", "la", "el", "los", "las", "un", "una", "unos", "unas", "y", "o", "con", "sin", "en", "sobre", "junto", "a", "al", "que", "por", "para", "su", "sus", "muy", "entre"]);
const limpiar = (s: string) => s.replace(/[.,;:«»"'()¿?¡!]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();

// La descripción completa (hasta 100 caracteres, el máximo de la API), una
// versión corta con sus tres primeras palabras con contenido y las genéricas.
export function consultasPara(descripcion: string): string[] {
  const completa = limpiar(descripcion);
  const consultas: string[] = [];
  if (completa) {
    let q = "";
    for (const palabra of completa.split(" ")) {
      if (`${q} ${palabra}`.trim().length > 100) break;
      q = `${q} ${palabra}`.trim();
    }
    if (q) consultas.push(q);
    const corta = completa.split(" ").filter((p) => p.length > 2 && !VACIAS.has(p)).slice(0, 3).join(" ");
    if (corta) consultas.push(corta);
  }
  consultas.push(...CONSULTAS_GENERICAS);
  return consultas.filter((c, i, arr) => arr.indexOf(c) === i);
}

function aResultado(h: Record<string, unknown>): ResultadoPixabay | null {
  const url = [h.imageURL, h.fullHDURL, h.largeImageURL].find((u): u is string => typeof u === "string" && u.startsWith("https://"));
  const id = Number(h.id);
  if (!url || !Number.isFinite(id)) return null;
  return {
    id, url, pagina: String(h.pageURL ?? ""), ancho: Number(h.imageWidth ?? 0), alto: Number(h.imageHeight ?? 0),
    autor: String(h.user ?? ""), autor_id: Number(h.user_id ?? 0),
  };
}

// Resultados de una consulta: de la caché si tiene menos de 24 horas; si no,
// de la API (y se guardan). Lanza Error con un mensaje legible si la API falla.
export async function buscarEnPixabay(admin: SupabaseClient, consulta: string, o: OpcionesPixabay = {}): Promise<ResultadoPixabay[]> {
  const key = clavePixabay(o);
  if (!key) return [];
  const ahora = o.ahora ?? new Date();
  const { data: cache } = await admin.from("contenido_fotos_busquedas").select("resultados, buscada_en").eq("consulta", consulta).maybeSingle();
  if (cache && ahora.getTime() - Date.parse(cache.buscada_en) < CACHE_HORAS * 3_600_000) {
    return (cache.resultados as ResultadoPixabay[]) ?? [];
  }
  const url = new URL(PIXABAY_URL);
  for (const [k, v] of Object.entries({
    key, q: consulta, lang: "es", image_type: "photo", orientation: "horizontal", safesearch: "true",
    min_width: String(ANCHO_MINIMO), per_page: String(POR_PAGINA),
  })) url.searchParams.set(k, v);
  let resp: Response;
  try {
    resp = await (o.fetchFn ?? fetch)(url.toString());
  } catch {
    throw new Error("Pixabay no ha respondido.");
  }
  if (resp.status === 429) throw new Error("Pixabay ha limitado temporalmente las búsquedas. Vuelve a probar en un minuto.");
  if (!resp.ok) throw new Error(resp.status === 400 || resp.status === 401 || resp.status === 403
    ? "Pixabay ha rechazado la búsqueda (revisa PIXABAY_API_KEY en Vercel)."
    : `Pixabay ha devuelto un error (${resp.status}).`);
  const cuerpo = (await resp.json().catch(() => null)) as { hits?: Array<Record<string, unknown>> } | null;
  const resultados = (cuerpo?.hits ?? []).map(aResultado).filter((r): r is ResultadoPixabay => r !== null);
  if (cache) {
    await admin.from("contenido_fotos_busquedas").update({ resultados, buscada_en: ahora.toISOString() }).eq("consulta", consulta);
  } else {
    await admin.from("contenido_fotos_busquedas").insert({ consulta, resultados, buscada_en: ahora.toISOString() });
  }
  return resultados;
}

async function yaUsadas(admin: SupabaseClient): Promise<Set<number>> {
  const { data } = await admin.from("contenido_fotos").select("pixabay_id").eq("origen", "pixabay");
  return new Set(((data as Array<{ pixabay_id: number | null }> | null) ?? []).map((f) => Number(f.pixabay_id)).filter(Boolean));
}

// Descarga el resultado, lo guarda en fotos/ y lo apunta en contenido_fotos.
async function guardar(admin: SupabaseClient, r: ResultadoPixabay, descripcion: string, o: OpcionesPixabay): Promise<FotoFila | null> {
  let datos: Buffer;
  let meta: { width?: number; height?: number };
  try {
    const resp = await (o.fetchFn ?? fetch)(r.url);
    if (!resp.ok) return null;
    datos = Buffer.from(await resp.arrayBuffer());
    meta = await sharp(datos).metadata();
  } catch {
    return null;
  }
  if (!meta.width || !meta.height || meta.width < 1080) return null;
  const ruta = `fotos/pixabay-${r.id}.jpg`;
  const jpeg = await sharp(datos).jpeg({ quality: 92 }).toBuffer();
  const { error } = await admin.storage.from(BUCKET).upload(ruta, jpeg, { contentType: "image/jpeg", upsert: true });
  if (error) return null;
  const { data, error: e2 } = await admin.from("contenido_fotos").insert({
    ruta, url: urlPublica(admin, ruta), descripcion: descripcion.slice(0, 300) || null, ancho: meta.width, alto: meta.height,
    origen: "pixabay", pixabay_id: r.id, autor: r.autor || "Pixabay",
    autor_url: r.autor && r.autor_id ? `https://pixabay.com/users/${encodeURIComponent(r.autor)}-${r.autor_id}/` : "https://pixabay.com/",
    pagina_url: r.pagina || null, ultima_vez: (o.ahora ?? new Date()).toISOString(),
  }).select("*").maybeSingle();
  if (e2 || !data) return null;
  return data as FotoFila;
}

// Busca una foto que no se haya usado antes. Si se da `consulta` (botón «Otra
// foto»), empieza por ella: es la misma búsqueda, así que sale el siguiente
// resultado. Devuelve null si no hay clave o no se encuentra ninguna.
export async function fotoDePixabay(
  admin: SupabaseClient, descripcion: string, o: OpcionesPixabay & { consulta?: string | null } = {}
): Promise<{ foto: FotoFila; consulta: string } | null> {
  if (!clavePixabay(o)) return null;
  const usadas = await yaUsadas(admin);
  const consultas = [...(o.consulta ? [o.consulta] : []), ...consultasPara(descripcion)].filter((c, i, arr) => arr.indexOf(c) === i);
  for (const consulta of consultas) {
    const resultados = await buscarEnPixabay(admin, consulta, o);
    // Como mucho se intentan descargar tres por consulta (por si alguna falla).
    for (const r of resultados.filter((x) => !usadas.has(x.id)).slice(0, 3)) {
      const foto = await guardar(admin, r, descripcion, o);
      if (foto) return { foto, consulta };
      usadas.add(r.id);
    }
  }
  return null;
}
