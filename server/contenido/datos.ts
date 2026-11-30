// Contenido para Instagram: tipos de las tablas, bitácora y avisos por correo.
// Ver docs/contenido-publicacion.md.
import type { SupabaseClient } from "@supabase/supabase-js";
import { emailSencillo, enviarEmail } from "../email.js";
import type { Formato } from "./fechas.js";
import type { Contenido } from "./validar.js";

export type Estado =
  | "pendiente" | "aprobada" | "publicando" | "publicada" | "simulada" | "no_publicada" | "descartada" | "error";

export interface PublicacionFila {
  id: string;
  fecha_publicacion: string;
  formato: Formato;
  estado: Estado;
  tema_id: string | null;
  tema: string;
  pilar: string;
  categoria: string;
  mencionar_consulta: boolean;
  contenido: Contenido;
  contenido_original: Contenido;
  titular: string;
  imagenes: string[];
  foto_id: string | null;
  foto_busqueda?: string | null; // consulta de Pixabay con la que se encontró la foto
  video_url: string | null;
  necesita_atencion: boolean;
  motivo_atencion: string | null;
  aprobada_por: string | null;
  aprobada_en: string | null;
  instagram_container_id: string | null;
  instagram_media_id: string | null;
  instagram_permalink: string | null;
  publicada_en: string | null;
  publicando_desde: string | null;
  error: string | null;
  intentos_publicacion: number;
  created_at: string;
  updated_at: string;
}

export interface Ajustes {
  generacion_activa: boolean;
  publicacion_real: boolean;
  mencion_consulta_cada: number;
}

export interface FotoFila {
  id: string;
  ruta: string;
  url: string;
  descripcion: string | null;
  ancho: number;
  alto: number;
  activa: boolean;
  ultima_vez: string | null;
  origen?: "propia" | "pixabay";
  pixabay_id?: number | null;
  autor?: string | null;
  autor_url?: string | null;
  pagina_url?: string | null;
}

export const env = (key: string): string | undefined => process.env[key];
export const esProduccion = (): boolean => env("VERCEL_ENV") === "production";
export const urlPanel = (): string => `${(env("APP_URL") || "https://silozpsicologia.com").replace(/\/$/, "")}/panel/contenido`;

export async function leerAjustes(admin: SupabaseClient): Promise<Ajustes> {
  const { data } = await admin.from("contenido_ajustes").select("*").eq("id", 1).maybeSingle();
  return {
    generacion_activa: data?.generacion_activa ?? true,
    publicacion_real: data?.publicacion_real ?? false,
    mencion_consulta_cada: data?.mencion_consulta_cada ?? 20,
  };
}

// Bitácora. Nunca lanza: un fallo al anotar no debe deshacer lo ya hecho.
export async function registrar(
  admin: SupabaseClient, publicacionId: string | null, accion: string, quien = "sistema", detalle?: unknown
): Promise<void> {
  const { error } = await admin.from("contenido_registro").insert({
    publicacion_id: publicacionId, accion, quien, detalle: detalle ?? null,
  });
  if (error) console.error("Contenido: no se pudo anotar en el registro", accion, error.code);
}

// Destinatarios de los avisos: CONTENIDO_AVISOS_EMAIL (varias direcciones
// separadas por comas) o, si no existe, las administradoras activas.
export async function destinatarios(admin: SupabaseClient): Promise<string[]> {
  const conf = (env("CONTENIDO_AVISOS_EMAIL") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (conf.length) return conf;
  const { data } = await admin.from("profiles").select("email").eq("role", "admin").eq("active", true);
  return ((data as Array<{ email: string }> | null) ?? []).map((p) => p.email).filter(Boolean);
}

// Aviso por correo con el mecanismo de la app (Resend, server/email.ts).
// Sin datos de pacientes ni claves. Nunca lanza.
export async function avisar(
  admin: SupabaseClient,
  aviso: { asunto: string; titulo: string; filas?: Array<[string, string]>; parrafos?: string[]; enlace?: { texto: string; url: string } }
): Promise<boolean> {
  try {
    const para = await destinatarios(admin);
    if (!para.length) return false;
    const { html, texto } = emailSencillo({
      titulo: aviso.titulo,
      filas: aviso.filas ?? [],
      parrafos: aviso.parrafos,
      enlace: aviso.enlace ?? { texto: "Abrir la sección Contenido", url: urlPanel() },
    });
    const r = await enviarEmail({ para, asunto: aviso.asunto, html, texto });
    return r.ok;
  } catch (e) {
    console.error("Contenido: no se pudo enviar el aviso", (e as Error)?.message);
    return false;
  }
}

export const FORMATO_NOMBRE: Record<Formato, string> = { carrusel: "Carrusel", foto: "Foto", reel: "Reel" };
