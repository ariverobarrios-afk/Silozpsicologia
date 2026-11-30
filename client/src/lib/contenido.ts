// Sección «Contenido» del panel: tipos y llamadas al servidor
// (api/contenido/panel.ts). Ver docs/contenido-publicacion.md.
import { supabase } from "./supabase";

export type Formato = "carrusel" | "foto" | "reel";
export type Estado =
  | "pendiente" | "aprobada" | "publicando" | "publicada" | "simulada" | "no_publicada" | "descartada" | "error";

export interface ContenidoJson {
  diapositivas?: Array<{ texto: string }>;
  titular?: string;
  subtitulo?: string;
  descripcion_foto?: string;
  titulo_portada?: string;
  guion?: { gancho?: string; desarrollo?: string; cierre?: string };
  pie_de_foto?: string;
  hashtags?: string[];
  tipo_de_afirmacion?: string;
  notas_revision?: string[];
  concepto?: string;
  que_debe_comprender?: string;
}

export interface Publicacion {
  id: string;
  fecha_publicacion: string;
  formato: Formato;
  estado: Estado;
  tema: string;
  pilar: string;
  categoria: string;
  mencionar_consulta: boolean;
  contenido: ContenidoJson;
  titular: string;
  imagenes: string[];
  foto_id: string | null;
  video_url: string | null;
  necesita_atencion: boolean;
  motivo_atencion: string | null;
  aprobada_por: string | null;
  aprobada_en: string | null;
  instagram_permalink: string | null;
  publicada_en: string | null;
  error: string | null;
  updated_at: string;
}

export interface Ajustes { generacion_activa: boolean; publicacion_real: boolean; mencion_consulta_cada: number }
export interface Tema { id: string; categoria: string; pilar: string; tema: string; activo: boolean; ultima_vez: string | null; veces_usado: number }
export interface Foto { id: string; ruta: string; url: string; descripcion: string | null; ancho: number; alto: number; activa: boolean; ultima_vez: string | null; origen?: "propia" | "pixabay"; autor?: string | null; autor_url?: string | null; pagina_url?: string | null }
export type CreditoFoto = Pick<Foto, "id" | "origen" | "autor" | "autor_url" | "pagina_url">;
export interface Entrada { creado_en: string; accion: string; quien: string; detalle: unknown }

export interface Listado {
  publicaciones: Publicacion[];
  ajustes: Ajustes;
  hoy: string;
  entorno: { produccion: boolean };
  regeneraciones: { usadas: number; maximo: number };
  limites: { archivoMb: number };
  fotos?: CreditoFoto[]; // origen y autor de las fotos usadas
  pixabay?: boolean; // hay clave de Pixabay: se puede pedir «Otra foto»
}

export const FORMATO: Record<Formato, string> = { carrusel: "Carrusel", foto: "Foto", reel: "Reel" };
export const ESTADO: Record<Estado, string> = {
  pendiente: "Pendiente de revisar", aprobada: "Aprobada", publicando: "Publicando…", publicada: "Publicada",
  simulada: "Simulada (ensayo)", no_publicada: "No publicada", descartada: "Descartada", error: "Error",
};
export const CATEGORIA: Record<string, string> = {
  divulgacion: "Divulgación y comprensión psicológica", autoconocimiento: "Autoconocimiento y reflexión",
  sistema_nervioso: "Sistema nervioso, cuerpo y regulación", recursos: "Recursos y herramientas",
};
export const PILARES = ["Comprenderme", "Entender qué me ocurre", "Aprender a relacionarme conmigo de otra manera"];
export const HORA_PUBLICACION = "entre las 20:00 y las 21:00";

export type Respuesta<T> = ({ ok: true } & T) | { ok: false; mensaje: string; codigo: string; datos: Record<string, unknown> };

export async function api<T = Record<string, unknown>>(accion: string, params: Record<string, unknown> = {}): Promise<Respuesta<T>> {
  try {
    const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
    const resp = await fetch("/api/contenido/panel", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` },
      body: JSON.stringify({ accion, ...params }),
    });
    const body = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
    if (resp.ok && body.success) return { ok: true, ...(body as T) };
    return { ok: false, mensaje: String(body.message ?? `Error ${resp.status}`), codigo: String(body.code ?? "error"), datos: body };
  } catch {
    return { ok: false, mensaje: "No se ha podido contactar con el servidor.", codigo: "red", datos: {} };
  }
}

// «2026-12-08» → «martes 8 de diciembre»
export function fechaLarga(fecha: string): string {
  return new Intl.DateTimeFormat("es-ES", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" })
    .format(new Date(`${fecha}T12:00:00Z`));
}
export function lunesDe(fecha: string): string {
  const d = new Date(`${fecha}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

// Subida directa del navegador a Storage con la URL firmada que da el servidor
// (los archivos grandes no pasan por una función de Vercel).
async function subirFirmado(params: Record<string, unknown>, archivo: File): Promise<{ ok: true; ruta: string } | { ok: false; mensaje: string }> {
  const r = await api<{ bucket: string; ruta: string; token: string }>("subir_url", { ...params, mime: archivo.type, bytes: archivo.size });
  if (!r.ok) return { ok: false, mensaje: r.mensaje };
  if (!supabase) return { ok: false, mensaje: "El área privada no está configurada." };
  const { error } = await supabase.storage.from(r.bucket).uploadToSignedUrl(r.ruta, r.token, archivo, { contentType: archivo.type });
  if (error) return { ok: false, mensaje: "No se ha podido subir el archivo. Comprueba la conexión y vuelve a intentarlo." };
  return { ok: true, ruta: r.ruta };
}

export async function subirFoto(archivo: File, descripcion: string): Promise<Respuesta<{ foto: Foto; aviso?: string }>> {
  const s = await subirFirmado({ tipo: "foto" }, archivo);
  if (!s.ok) return { ok: false, mensaje: s.mensaje, codigo: "subida", datos: {} };
  return api("confirmar_foto", { ruta: s.ruta, descripcion });
}

// Requisitos de los reels según la documentación de Instagram (30/11/2026):
// MP4 o MOV, de 3 segundos a 15 minutos, hasta 1920 px de ancho, 300 MB como
// máximo (aquí manda el límite por archivo de Supabase) y recomendado 9:16.
// El códec (H.264/HEVC + AAC) no se puede leer en el navegador: si el vídeo se
// reproduce aquí, casi siempre vale; si no, Instagram lo dirá al publicar.
export function comprobarVideo(archivo: File, maxMb: number): Promise<{ ok: true; aviso?: string } | { ok: false; mensaje: string }> {
  if (!["video/mp4", "video/quicktime"].includes(archivo.type)) {
    return Promise.resolve({ ok: false, mensaje: "El vídeo tiene que ser MP4 o MOV." });
  }
  if (archivo.size > maxMb * 1048576) {
    return Promise.resolve({
      ok: false,
      mensaje: `El vídeo pesa ${(archivo.size / 1048576).toFixed(0)} MB y el máximo es ${maxMb} MB (límite por archivo del plan actual de Supabase). Expórtalo con menos calidad: 1080 × 1920 suele bastar.`,
    });
  }
  return new Promise((resolve) => {
    const video = document.createElement("video");
    const url = URL.createObjectURL(archivo);
    const fin = (r: { ok: true; aviso?: string } | { ok: false; mensaje: string }) => { URL.revokeObjectURL(url); resolve(r); };
    const timer = setTimeout(() => fin({ ok: true, aviso: "No se han podido leer la duración y el tamaño del vídeo en este navegador; se sube igualmente." }), 8000);
    video.preload = "metadata";
    video.onloadedmetadata = () => {
      clearTimeout(timer);
      const { duration, videoWidth: w, videoHeight: h } = video;
      if (Number.isFinite(duration) && duration < 3) return fin({ ok: false, mensaje: "El vídeo dura menos de 3 segundos, el mínimo de Instagram." });
      if (Number.isFinite(duration) && duration > 15 * 60) return fin({ ok: false, mensaje: "El vídeo dura más de 15 minutos, el máximo de Instagram." });
      if (w && h && w >= h) return fin({ ok: false, mensaje: "El vídeo tiene que ser vertical (más alto que ancho), idealmente 9:16." });
      if (w > 1920) return fin({ ok: false, mensaje: `El vídeo mide ${w} px de ancho y el máximo de Instagram es 1920. Expórtalo a 1080 × 1920.` });
      const proporcion = w && h ? w / h : 9 / 16;
      fin({ ok: true, ...(Math.abs(proporcion - 9 / 16) > 0.03 ? { aviso: "El vídeo no es 9:16: Instagram puede recortarlo o dejar bandas." } : {}) });
    };
    video.onerror = () => {
      clearTimeout(timer);
      fin({ ok: true, aviso: "Este navegador no puede leer el vídeo para comprobarlo (pasa con algunos MOV); se sube igualmente." });
    };
    video.src = url;
  });
}

export async function subirVideo(id: string, archivo: File): Promise<Respuesta<{ publicacion: Publicacion }>> {
  const s = await subirFirmado({ tipo: "video", id }, archivo);
  if (!s.ok) return { ok: false, mensaje: s.mensaje, codigo: "subida", datos: {} };
  return api("confirmar_video", { id, ruta: s.ruta });
}
