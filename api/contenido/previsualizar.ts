// Función serverless de Vercel (Node.js): previsualización de las plantillas
// de contenido para Instagram con los ejemplos fijos. Solo administración.
//
//   POST /api/contenido/previsualizar   Authorization: Bearer <token de sesión de la psicóloga>
//   { "ejemplo": "culpa-limite", "subir": false }
//   { "publicacion": { …JSON del prompt… }, "subir": false }   (para probar un texto propio)
//
// Devuelve las imágenes renderizadas (JPEG en base64) con su tamaño y el
// tamaño de letra usado. Solo sube a Storage si se pide con "subir": true:
// entonces las guarda en publicaciones/previsualizacion-<ejemplo>/ y devuelve
// sus URL públicas. Para el ejemplo de foto, con "subir": true también sube
// la foto genérica del repositorio a fotos/ si aún no estaba.
//
// Runtime Node.js (no Edge, como el resto de api/): sharp, que convierte a
// JPEG, solo funciona ahí. La autenticación es la misma que en el resto
// (server/booking.ts → authenticate) y, como en session-highlights, solo pasa
// un perfil con rol admin y activo. Ver docs/contenido-plantillas.md.
import { readFileSync } from "node:fs";
import { authenticate, json } from "../../server/booking";
import { BUCKET, ErrorAlmacenamiento, subirFoto, subirImagenes, urlPublica } from "../../server/contenido/almacenamiento";
import { EJEMPLOS, FOTO_EJEMPLO, cargarEjemplo, esEjemplo, fotoEjemploLocal } from "../../server/contenido/ejemplos";
import { ErrorPublicacion } from "../../server/contenido/publicacion";
import { descargarFoto, renderizarPublicacion } from "../../server/contenido/renderizar";

export const config = { runtime: "nodejs" };

const fail = (status: number, code: string, message: string) => json({ success: false, code, message }, status);

async function handler(req: Request): Promise<Response> {
  const auth = await authenticate(req);
  if ("response" in auth) return auth.response;
  const { admin, patientId: userId } = auth;

  const { data: caller } = await admin.from("profiles").select("role, active").eq("id", userId).maybeSingle();
  if (caller?.role !== "admin" || !caller.active) return fail(403, "not_allowed", "No autorizado.");

  let body: { ejemplo?: unknown; publicacion?: unknown; subir?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail(400, "bad_request", "Petición inválida.");
  }
  const subir = body.subir === true;
  let publicacion: unknown;
  let id: string;
  let ejemplo: string | null = null;
  if (body.publicacion !== undefined) {
    publicacion = body.publicacion;
    id = `previsualizacion-propia-${Date.now()}`;
  } else if (esEjemplo(body.ejemplo)) {
    ejemplo = body.ejemplo;
    publicacion = cargarEjemplo(body.ejemplo);
    id = `previsualizacion-${body.ejemplo}`;
  } else {
    return fail(400, "bad_request", `Ejemplo desconocido. Los ejemplos son: ${EJEMPLOS.join(", ")}.`);
  }

  // Foto del ejemplo «descanso»: está en fotos/ del bucket. Con «subir» se
  // sube si falta; sin «subir» no se toca Storage y, si aún no está, se usa la
  // copia del repositorio (y se avisa).
  let aviso: string | undefined;
  const urlFotoEjemplo = urlPublica(admin, `fotos/${FOTO_EJEMPLO}`);
  const usaFotoEjemplo = (publicacion as { foto_url?: unknown })?.foto_url === urlFotoEjemplo;
  if (usaFotoEjemplo && subir) {
    try {
      await subirFoto(admin, FOTO_EJEMPLO, readFileSync(fotoEjemploLocal()));
    } catch (e) {
      console.error("Contenido: no se pudo subir la foto de ejemplo", (e as Error).message);
      return fail(500, "storage", "No se pudo subir la foto de ejemplo a Storage.");
    }
  }
  const descargar = async (url: string) => {
    try {
      return await descargarFoto(url);
    } catch (e) {
      if (usaFotoEjemplo && url === urlFotoEjemplo && !subir) {
        aviso = `La foto de ejemplo aún no está en Storage (bucket ${BUCKET}); se ha usado la copia del repositorio. Usa «Generar y subir» una vez para subirla.`;
        return readFileSync(fotoEjemploLocal());
      }
      throw e;
    }
  };

  try {
    const imagenes = await renderizarPublicacion(publicacion, { descargarFoto: descargar });
    const urls = subir ? await subirImagenes(admin, id, imagenes.map((i) => i.jpeg)) : undefined;
    return json({
      success: true,
      ejemplo,
      formato: (publicacion as { formato?: string }).formato,
      imagenes: imagenes.map((i) => ({
        dataUri: `data:image/jpeg;base64,${i.jpeg.toString("base64")}`,
        ancho: i.ancho,
        alto: i.alto,
        bytes: i.bytes,
        texto: i.texto,
      })),
      ...(urls ? { urls } : {}),
      ...(aviso ? { aviso } : {}),
    });
  } catch (e) {
    if (e instanceof ErrorPublicacion) {
      return fail(e.codigo === "foto" ? 502 : 422, e.codigo, e.message);
    }
    if (e instanceof ErrorAlmacenamiento) {
      console.error("Contenido: error de Storage", e.message);
      return fail(500, "storage", "Las imágenes se han generado, pero no se han podido subir a Storage.");
    }
    console.error("Contenido: error al renderizar", (e as Error)?.message ?? e);
    return fail(500, "render", "No se han podido generar las imágenes.");
  }
}

// Formato de función web de Vercel para el runtime Node.js.
export default { fetch: handler };
