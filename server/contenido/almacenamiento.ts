// Contenido para Instagram: subida de las imágenes a Supabase Storage.
// Ver docs/contenido-plantillas.md.
//
// Bucket PÚBLICO «contenido-instagram» (migración 20261130_contenido_instagram):
// Instagram descarga las imágenes desde su URL al publicar, sin sesión.
//   · publicaciones/<id>/<n>.jpg   imágenes generadas (n empieza en 1)
//   · fotos/<archivo>              fotografías de origen
// Solo escribe el servidor (service_role); el bucket no tiene políticas.
import type { SupabaseClient } from "@supabase/supabase-js";
import { renderizarPublicacion, type ImagenRenderizada, type OpcionesRender } from "./renderizar.js";
import type { Publicacion } from "./publicacion.js";

export const BUCKET = "contenido-instagram";
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const ARCHIVO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(jpe?g|png|webp)$/i;

export class ErrorAlmacenamiento extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = "ErrorAlmacenamiento";
  }
}

export function rutaImagen(id: string, n: number): string {
  return `publicaciones/${id}/${n}.jpg`;
}

export function urlPublica(admin: SupabaseClient, ruta: string): string {
  return admin.storage.from(BUCKET).getPublicUrl(ruta).data.publicUrl;
}

// Sube las imágenes de una publicación (sustituye las que hubiera con el
// mismo id) y devuelve sus URL públicas, en el orden de las diapositivas.
export async function subirImagenes(admin: SupabaseClient, id: string, imagenes: Buffer[]): Promise<string[]> {
  if (!ID_RE.test(id)) throw new ErrorAlmacenamiento(`Id de publicación no válido: «${id}».`);
  if (!imagenes.length) throw new ErrorAlmacenamiento("No hay imágenes que subir.");
  const bucket = admin.storage.from(BUCKET);
  const urls: string[] = [];
  for (let i = 0; i < imagenes.length; i++) {
    const ruta = rutaImagen(id, i + 1);
    const { error } = await bucket.upload(ruta, imagenes[i], {
      contentType: "image/jpeg",
      upsert: true,
      cacheControl: "300", // si se vuelve a generar, que no se quede la antigua en caché
    });
    if (error) throw new ErrorAlmacenamiento(`No se pudo subir ${ruta}: ${error.message}`);
    urls.push(urlPublica(admin, ruta));
  }
  // Si antes había más imágenes con este id (p. ej. un carrusel más largo), se borran.
  const { data: existentes } = await bucket.list(`publicaciones/${id}`, { limit: 100 });
  const sobrantes = (existentes ?? [])
    .map((o) => o.name)
    .filter((n) => /^\d+\.jpg$/.test(n) && Number(n.split(".")[0]) > imagenes.length)
    .map((n) => `publicaciones/${id}/${n}`);
  if (sobrantes.length) await bucket.remove(sobrantes);
  return urls;
}

// Renderiza y sube: lo que usará el paso 4 desde la función programada.
export async function renderizarYSubir(
  admin: SupabaseClient,
  id: string,
  publicacion: Publicacion | unknown,
  opciones: OpcionesRender = {}
): Promise<{ imagenes: ImagenRenderizada[]; urls: string[] }> {
  const imagenes = await renderizarPublicacion(publicacion, opciones);
  const urls = await subirImagenes(admin, id, imagenes.map((i) => i.jpeg));
  return { imagenes, urls };
}

// Sube una fotografía de origen a fotos/ (si ya existe, la deja como está) y
// devuelve su URL pública.
export async function subirFoto(admin: SupabaseClient, archivo: string, datos: Buffer, tipo = "image/jpeg"): Promise<string> {
  if (!ARCHIVO_RE.test(archivo)) throw new ErrorAlmacenamiento(`Nombre de foto no válido: «${archivo}».`);
  const ruta = `fotos/${archivo}`;
  const { error } = await admin.storage.from(BUCKET).upload(ruta, datos, { contentType: tipo, upsert: false });
  // Ya existía: no se sobrescribe.
  if (error && !/exist|duplicate/i.test(error.message)) {
    throw new ErrorAlmacenamiento(`No se pudo subir ${ruta}: ${error.message}`);
  }
  return urlPublica(admin, ruta);
}
