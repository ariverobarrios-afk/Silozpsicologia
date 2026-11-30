// Contenido para Instagram: convierte una publicación en imágenes JPEG.
// Ver docs/contenido-plantillas.md.
//
//   renderizarPublicacion(publicacion) → [{ jpeg, ancho, alto, ... }, ...]
//
// satori dibuja cada plantilla como SVG (con el texto convertido a trazos) y
// sharp lo pasa a JPEG: calidad 90, sRGB (con su perfil ICC) y menos de 8 MB.
// Si un texto no cabe ni con el tamaño mínimo, lanza ErrorPublicacion
// ("no_cabe") y no se genera ninguna imagen de esa publicación.
import satori from "satori";
import sharp from "sharp";
import { ErrorPublicacion, validarPublicacion, type Publicacion } from "./publicacion.js";
import { FOTO, disenoDiapositiva, disenoFoto, disenoReel, type Diseno } from "./plantillas.js";
import { fuentesSatori } from "./texto.js";

export const JPEG_CALIDAD = 90;
export const MAX_BYTES = 8 * 1024 * 1024; // máximo que admite Instagram
const FOTO_MAX_BYTES = 25 * 1024 * 1024;
const FOTO_TIMEOUT_MS = 15000;

export interface ImagenRenderizada {
  jpeg: Buffer;
  ancho: number;
  alto: number;
  bytes: number;
  texto: { px: number; base: number }; // tamaño de letra usado y base (si es menor, se redujo)
}

export interface OpcionesRender {
  // Descarga de la foto (inyectable para las pruebas). Por defecto, fetch.
  descargarFoto?: (url: string) => Promise<Buffer>;
}

export async function descargarFoto(url: string): Promise<Buffer> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FOTO_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new ErrorPublicacion("foto", `No se pudo descargar la foto (${res.status}): ${url}`);
    const datos = Buffer.from(await res.arrayBuffer());
    if (datos.length > FOTO_MAX_BYTES) throw new ErrorPublicacion("foto", "La foto pesa más de 25 MB.");
    return datos;
  } catch (e) {
    if (e instanceof ErrorPublicacion) throw e;
    throw new ErrorPublicacion("foto", `No se pudo descargar la foto: ${url}`);
  } finally {
    clearTimeout(timer);
  }
}

// La foto recortada para cubrir 1080 × 744 sin deformarse, centrada, e
// incrustada como data URI (satori no descarga enlaces externos).
async function prepararFoto(datos: Buffer): Promise<string> {
  try {
    const jpeg = await sharp(datos)
      .rotate() // respeta la orientación EXIF
      .resize(FOTO.ancho, FOTO.alto, { fit: "cover", position: "centre" })
      .toColourspace("srgb")
      .jpeg({ quality: 95 })
      .toBuffer();
    return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  } catch {
    throw new ErrorPublicacion("foto", "El archivo de la foto no es una imagen válida.");
  }
}

async function aJpeg(d: Diseno): Promise<ImagenRenderizada> {
  const svg = await satori(d.nodo as unknown as Parameters<typeof satori>[0], {
    width: d.ancho,
    height: d.alto,
    fonts: fuentesSatori(),
  });
  const jpeg = await sharp(Buffer.from(svg))
    .resize(d.ancho, d.alto, { fit: "fill" }) // tamaño exacto
    .flatten({ background: "#ffffff" })
    .toColourspace("srgb")
    .jpeg({ quality: JPEG_CALIDAD, mozjpeg: true })
    .withIccProfile("srgb")
    .toBuffer();
  if (jpeg.length >= MAX_BYTES) {
    throw new ErrorPublicacion("invalida", `La imagen ocupa ${(jpeg.length / 1048576).toFixed(1)} MB (máximo 8 MB).`);
  }
  return { jpeg, ancho: d.ancho, alto: d.alto, bytes: jpeg.length, texto: d.texto };
}

export async function renderizarPublicacion(entrada: Publicacion | unknown, opciones: OpcionesRender = {}): Promise<ImagenRenderizada[]> {
  const p = validarPublicacion(entrada);
  // Primero todos los diseños (así, si un texto no cabe, no se genera nada).
  let disenos: Diseno[];
  if (p.formato === "carrusel") {
    disenos = p.diapositivas.map((d, i) => disenoDiapositiva(d.texto, i, p.diapositivas.length));
  } else if (p.formato === "foto") {
    // Se comprueba que el texto cabe antes de descargar la foto.
    disenoFoto(p.titular, p.subtitulo ?? "", "data:image/jpeg;base64,");
    const foto = await prepararFoto(await (opciones.descargarFoto ?? descargarFoto)(p.foto_url));
    disenos = [disenoFoto(p.titular, p.subtitulo ?? "", foto)];
  } else {
    disenos = [disenoReel(p.titulo_portada)];
  }
  const imagenes: ImagenRenderizada[] = [];
  for (const d of disenos) imagenes.push(await aJpeg(d));
  return imagenes;
}
