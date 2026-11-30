// Función serverless de Vercel (Node.js): todo lo que hace la sección
// «Contenido» del panel. Solo administración (server/contenido/sesion.ts: sin
// sesión 401, sin rol de administradora 403).
//
//   POST /api/contenido/panel   Authorization: Bearer <token de sesión>
//   { "accion": "listar" | "aprobar" | "editar" | …, …parámetros }
//
// Las tablas contenido_* no tienen políticas RLS: solo se leen y escriben
// desde aquí (y desde las tareas programadas) con la clave de servicio.
// Ver docs/contenido-publicacion.md.
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { BUCKET, urlPublica } from "../../server/contenido/almacenamiento.js";
import { crearLlamadaClaude } from "../../server/contenido/claude.js";
import { esProduccion, leerAjustes, registrar, type FotoFila, type PublicacionFila } from "../../server/contenido/datos.js";
import { MAX_POR_SEMANA, esFecha, hoyMadrid, lunesDe, sumarDias } from "../../server/contenido/fechas.js";
import {
  MAX_REGENERACIONES_DIA, elegirFoto, generarImagenes, generarSemana, regenerar, regeneracionesHoy, type Deps,
} from "../../server/contenido/generar.js";
import { comprobarConexion } from "../../server/contenido/instagram.js";
import { clavePixabay, fotoDePixabay } from "../../server/contenido/pixabay.js";
import { ErrorPublicacion } from "../../server/contenido/publicacion.js";
import { publicar } from "../../server/contenido/publicar.js";
import { instagramDelEntorno } from "../../server/contenido/servicio.js";
import { autenticarAdmin, json } from "../../server/contenido/sesion.js";
import { CATEGORIAS } from "../../server/contenido/temas.js";
import { hashtagsDe, motivoNoCabe, titularDe, type Contenido } from "../../server/contenido/validar.js";

export const config = { runtime: "nodejs" };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PILARES = ["Comprenderme", "Entender qué me ocurre", "Aprender a relacionarme conmigo de otra manera"];
// Máximo por archivo del plan actual de Supabase (gratuito): 50 MB.
const MAX_ARCHIVO_BYTES = 50 * 1024 * 1024;
const MAX_FOTO_BYTES = 25 * 1024 * 1024;
const FOTO_TIPOS: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const VIDEO_TIPOS: Record<string, string> = { "video/mp4": "mp4", "video/quicktime": "mov" };
const EDITABLES = ["pendiente", "aprobada", "no_publicada", "error"];

const ok = (extra: Record<string, unknown> = {}) => json({ success: true, ...extra });
const fail = (status: number, message: string, code = "error") => json({ success: false, code, message }, status);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

type Cuerpo = Record<string, unknown>;
interface Ctx { admin: SupabaseClient; quien: string; userId: string; deps: Deps }

async function leer(admin: SupabaseClient, id: unknown): Promise<PublicacionFila | null> {
  if (typeof id !== "string" || !UUID_RE.test(id)) return null;
  const { data } = await admin.from("contenido_publicaciones").select("*").eq("id", id).maybeSingle();
  return (data as PublicacionFila | null) ?? null;
}

async function guardar(admin: SupabaseClient, id: string, campos: Partial<PublicacionFila>): Promise<PublicacionFila | null> {
  const { data, error } = await admin.from("contenido_publicaciones").update(campos).eq("id", id).select("*").maybeSingle();
  if (error) console.error("Contenido: no se pudo guardar", error.code);
  return (data as PublicacionFila | null) ?? null;
}

async function fotoDe(admin: SupabaseClient, id: string | null): Promise<FotoFila | null> {
  if (!id) return null;
  const { data } = await admin.from("contenido_fotos").select("*").eq("id", id).maybeSingle();
  return (data as FotoFila | null) ?? null;
}

async function limiteRegeneraciones(admin: SupabaseClient): Promise<Response | null> {
  const usadas = await regeneracionesHoy(admin);
  return usadas >= MAX_REGENERACIONES_DIA
    ? fail(429, `Se ha alcanzado el límite de ${MAX_REGENERACIONES_DIA} regeneraciones en 24 horas. Vuelve a probar mañana o edita los textos a mano.`, "limite")
    : null;
}

// Vuelve a generar las imágenes de una publicación con su contenido actual.
async function reimaginar(ctx: Ctx, p: PublicacionFila, contenido: Contenido, foto?: FotoFila | null) {
  const fija = p.formato === "foto" ? foto ?? (await fotoDe(ctx.admin, p.foto_id)) ?? (await elegirFoto(ctx.admin)) : null;
  return generarImagenes(ctx.deps, p.id, contenido, p.formato, fija);
}

const ACCIONES: Record<string, (ctx: Ctx, b: Cuerpo) => Promise<Response>> = {
  async listar({ admin }) {
    const [pubs, ajustes, regeneraciones] = await Promise.all([
      admin.from("contenido_publicaciones").select("*").order("fecha_publicacion", { ascending: false }).limit(80),
      leerAjustes(admin),
      regeneracionesHoy(admin),
    ]);
    if (pubs.error) return fail(500, "No se pudieron leer las publicaciones.");
    // Origen y autor de las fotos usadas, para el crédito «Imagen de … en Pixabay».
    const ids = Array.from(new Set(((pubs.data as PublicacionFila[]) ?? []).map((p) => p.foto_id).filter((x): x is string => Boolean(x))));
    const { data: fotos } = ids.length
      ? await admin.from("contenido_fotos").select("id, origen, autor, autor_url, pagina_url").in("id", ids)
      : { data: [] };
    return ok({
      publicaciones: pubs.data, ajustes, hoy: hoyMadrid(),
      fotos: fotos ?? [], pixabay: Boolean(clavePixabay()),
      entorno: { produccion: esProduccion() },
      regeneraciones: { usadas: regeneraciones, maximo: MAX_REGENERACIONES_DIA },
      limites: { archivoMb: MAX_ARCHIVO_BYTES / 1048576 },
    });
  },

  async registro({ admin }, b) {
    const p = await leer(admin, b.id);
    if (!p) return fail(404, "Publicación no encontrada.");
    const { data } = await admin.from("contenido_registro").select("creado_en, accion, quien, detalle")
      .eq("publicacion_id", p.id).order("creado_en", { ascending: false }).limit(40);
    return ok({ registro: data ?? [] });
  },

  async aprobar({ admin, quien, userId }, b) {
    const p = await leer(admin, b.id);
    if (!p) return fail(404, "Publicación no encontrada.");
    if (p.estado !== "pendiente") return fail(409, "Solo se puede aprobar una publicación pendiente.");
    if (p.fecha_publicacion < hoyMadrid()) return fail(409, "Su día ya ha pasado. Cámbiale la fecha antes de aprobarla.");
    if (!p.imagenes?.length) return fail(409, p.formato === "foto" ? "Falta la foto: elige o sube una antes de aprobarla." : "Todavía no tiene imágenes. Edita y guarda, o regenérala.");
    if (!str(p.contenido.pie_de_foto)) return fail(409, "Falta el pie de foto.");
    if (p.formato === "reel" && !p.video_url) return fail(409, "Un reel no se puede aprobar sin vídeo. Sube el vídeo o pulsa «Esta semana no grabo».", "sin_video");
    const fila = await guardar(admin, p.id, {
      estado: "aprobada", aprobada_por: userId, aprobada_en: new Date().toISOString(),
      necesita_atencion: false, motivo_atencion: null, error: null,
    });
    await registrar(admin, p.id, "aprobada", quien);
    return ok({ publicacion: fila });
  },

  async editar(ctx, b) {
    const { admin, quien } = ctx;
    const p = await leer(admin, b.id);
    if (!p) return fail(404, "Publicación no encontrada.");
    if (!EDITABLES.includes(p.estado)) return fail(409, "Esta publicación ya no se puede editar.");
    const c = (b.cambios ?? {}) as Cuerpo;
    const contenido: Contenido = { ...p.contenido, formato: p.formato };
    if (Array.isArray(c.diapositivas)) contenido.diapositivas = c.diapositivas.map((t) => ({ texto: str(t) }));
    for (const campo of ["titular", "subtitulo", "titulo_portada", "pie_de_foto"]) {
      if (typeof c[campo] === "string") contenido[campo] = str(c[campo]);
    }
    if (c.guion && typeof c.guion === "object") {
      const g = c.guion as Cuerpo;
      contenido.guion = { gancho: str(g.gancho), desarrollo: str(g.desarrollo), cierre: str(g.cierre) };
    }
    if (Array.isArray(c.hashtags)) contenido.hashtags = hashtagsDe({ hashtags: c.hashtags });

    if (p.formato === "carrusel") {
      const d = (contenido.diapositivas as Array<{ texto: string }> | undefined) ?? [];
      if (d.length < 5 || d.length > 8) return fail(422, `El carrusel tiene ${d.length} diapositivas; tienen que ser entre 5 y 8.`, "invalida");
      const vacia = d.findIndex((x) => !x.texto);
      if (vacia >= 0) return fail(422, `La diapositiva ${vacia + 1} no tiene texto.`, "invalida");
    }
    if (!titularDe(contenido, p.formato)) return fail(422, "Falta el titular.", "invalida");
    // Un texto que no cabe no se guarda, y se explica cuál.
    const noCabe = motivoNoCabe(contenido, p.formato);
    if (noCabe) return fail(422, `No se ha guardado. ${noCabe}`, "no_cabe");

    let img: Awaited<ReturnType<typeof reimaginar>>;
    try {
      img = await reimaginar(ctx, p, contenido);
    } catch (e) {
      if (e instanceof ErrorPublicacion) return fail(422, `No se ha guardado. ${e.message}`, e.codigo);
      console.error("Contenido: no se pudieron regenerar las imágenes", (e as Error)?.message);
      return fail(500, "No se han podido volver a generar las imágenes. No se ha guardado nada.");
    }
    const faltaFoto = img.aviso === "falta foto";
    const fila = await guardar(admin, p.id, {
      contenido, titular: titularDe(contenido, p.formato), imagenes: img.imagenes, foto_id: img.foto_id ?? p.foto_id,
      ...(img.foto_busqueda !== undefined ? { foto_busqueda: img.foto_busqueda } : {}),
      // Cualquier corrección sobre una aprobada la devuelve a pendiente.
      estado: p.estado === "aprobada" || p.estado === "error" ? "pendiente" : p.estado,
      aprobada_por: null, aprobada_en: null, instagram_container_id: null, error: null,
      necesita_atencion: faltaFoto, motivo_atencion: faltaFoto ? "Falta foto: no hay ninguna foto activa en el banco." : null,
    });
    await registrar(admin, p.id, "editada", quien);
    return ok({ publicacion: fila });
  },

  async regenerar(ctx, b) {
    const { admin, quien } = ctx;
    const p = await leer(admin, b.id);
    if (!p) return fail(404, "Publicación no encontrada.");
    if (!EDITABLES.includes(p.estado)) return fail(409, "Esta publicación ya no se puede regenerar.");
    const tope = await limiteRegeneraciones(admin);
    if (tope) return tope;
    const otroTema = b.otroTema === true;
    await registrar(admin, p.id, otroTema ? "tema_cambiado" : "regenerada", quien, { tema_anterior: p.tema });
    const r = await regenerar(ctx.deps, p, { otroTema });
    if (r.ok === false) return fail(502, r.mensaje);
    const fila = await guardar(admin, p.id, r.fila);
    return ok({ publicacion: fila });
  },

  async no_grabo(ctx, b) {
    const { admin, quien } = ctx;
    const p = await leer(admin, b.id);
    if (!p) return fail(404, "Publicación no encontrada.");
    if (p.formato !== "reel" || !["pendiente", "aprobada", "error"].includes(p.estado)) return fail(409, "Solo vale para un reel que aún no se ha publicado.");
    const tope = await limiteRegeneraciones(admin);
    if (tope) return tope;
    await registrar(admin, p.id, "reel_a_carrusel", quien);
    const nuevoId = randomUUID();
    const r = await regenerar(ctx.deps, { ...p, id: nuevoId, titular: "" }, { formato: "carrusel" });
    if (r.ok === false) return fail(502, r.mensaje);
    // El reel se descarta y su día pasa al carrusel nuevo.
    await guardar(admin, p.id, { estado: "descartada" });
    const { data, error } = await admin.from("contenido_publicaciones")
      .insert({ id: nuevoId, fecha_publicacion: p.fecha_publicacion, ...r.fila }).select("*").maybeSingle();
    if (error) {
      await guardar(admin, p.id, { estado: p.estado });
      return fail(500, "No se pudo guardar el carrusel. El reel sigue como estaba.");
    }
    await registrar(admin, p.id, "descartada", quien, { motivo: "esta semana no grabo" });
    await registrar(admin, nuevoId, "generada", quien, { tema: r.fila.tema, formato: "carrusel", sustituye_a: p.id });
    return ok({ publicacion: data });
  },

  async cambiar_fecha({ admin, quien }, b) {
    const p = await leer(admin, b.id);
    if (!p) return fail(404, "Publicación no encontrada.");
    if (!EDITABLES.includes(p.estado)) return fail(409, "A esta publicación ya no se le puede cambiar la fecha.");
    const fecha = b.fecha;
    if (!esFecha(fecha) || fecha <= hoyMadrid()) return fail(422, "Elige un día futuro.");
    const lunes = lunesDe(fecha);
    const { data: semana } = await admin.from("contenido_publicaciones").select("id, fecha_publicacion")
      .gte("fecha_publicacion", lunes).lte("fecha_publicacion", sumarDias(lunes, 6)).neq("estado", "descartada").neq("id", p.id);
    const otras = (semana as Array<{ id: string; fecha_publicacion: string }> | null) ?? [];
    if (otras.some((o) => o.fecha_publicacion === fecha)) return fail(409, "Ese día ya tiene una publicación.");
    if (otras.length >= MAX_POR_SEMANA) return fail(409, `Esa semana ya tiene ${MAX_POR_SEMANA} publicaciones.`);
    const { data, error } = await admin.from("contenido_publicaciones")
      .update({ fecha_publicacion: fecha, estado: p.estado === "no_publicada" ? "pendiente" : p.estado })
      .eq("id", p.id).select("*").maybeSingle();
    if (error) return fail(409, error.code === "23505" ? "Ese día ya tiene una publicación." : "No se pudo cambiar la fecha.");
    await registrar(admin, p.id, "fecha_cambiada", quien, { de: p.fecha_publicacion, a: fecha });
    return ok({ publicacion: data });
  },

  async descartar({ admin, quien }, b) {
    const p = await leer(admin, b.id);
    if (!p) return fail(404, "Publicación no encontrada.");
    if (["publicada", "publicando", "descartada"].includes(p.estado)) return fail(409, "Esta publicación ya no se puede descartar.");
    const fila = await guardar(admin, p.id, { estado: "descartada" });
    await registrar(admin, p.id, "descartada", quien);
    return ok({ publicacion: fila });
  },

  async publicar_ahora({ admin, quien }, b) {
    // Solo en producción: fuera de ella ni se intenta.
    if (!esProduccion()) return fail(403, "«Publicar ahora» solo funciona en la web publicada (producción).", "no_produccion");
    const p = await leer(admin, b.id);
    if (!p) return fail(404, "Publicación no encontrada.");
    if (b.reintentar === true && p.estado === "error" && p.imagenes?.length && p.aprobada_por) {
      // Reintento tras un error de publicación: vuelve a «aprobada» y se publica.
      await admin.from("contenido_publicaciones").update({ estado: "aprobada", error: null }).eq("id", p.id).eq("estado", "error");
    } else if (p.estado !== "aprobada") {
      return fail(409, "Solo se puede publicar una publicación aprobada.");
    }
    const r = await publicar({ admin, ig: instagramDelEntorno(), entorno: process.env.VERCEL_ENV }, p.id, quien);
    const fila = await leer(admin, p.id);
    if (r.estado === "error") return json({ success: false, code: "publicacion", message: r.mensaje, publicacion: fila }, 502);
    return ok({ resultado: r.estado, publicacion: fila });
  },

  // ── Archivos: el navegador sube directamente a Storage con una URL firmada.
  async subir_url({ admin }, b) {
    const tipo = str(b.tipo);
    const mime = str(b.mime).toLowerCase();
    const bytes = Number(b.bytes);
    if (tipo === "foto") {
      const ext = FOTO_TIPOS[mime];
      if (!ext) return fail(422, "La foto tiene que ser JPEG, PNG o WebP.");
      if (!(bytes > 0) || bytes > MAX_FOTO_BYTES) return fail(422, "La foto pesa demasiado (máximo 25 MB).");
      const ruta = `fotos/${randomUUID()}.${ext}`;
      const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(ruta);
      if (error || !data) return fail(500, "No se pudo preparar la subida.");
      return ok({ bucket: BUCKET, ruta, token: data.token });
    }
    if (tipo === "video") {
      const p = await leer(admin, b.id);
      if (!p || p.formato !== "reel") return fail(404, "Reel no encontrado.");
      if (!["pendiente", "aprobada", "error", "no_publicada"].includes(p.estado)) return fail(409, "A este reel ya no se le puede cambiar el vídeo.");
      const ext = VIDEO_TIPOS[mime];
      if (!ext) return fail(422, "El vídeo tiene que ser MP4 o MOV.");
      if (!(bytes > 0) || bytes > MAX_ARCHIVO_BYTES) {
        return fail(422, `El vídeo pesa ${(bytes / 1048576).toFixed(0)} MB y el máximo por archivo del plan actual de Supabase es ${MAX_ARCHIVO_BYTES / 1048576} MB. Expórtalo con menos calidad o duración.`, "muy_grande");
      }
      const ruta = `videos/${p.id}.${ext}`;
      const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(ruta, { upsert: true });
      if (error || !data) return fail(500, "No se pudo preparar la subida.");
      return ok({ bucket: BUCKET, ruta, token: data.token });
    }
    return fail(400, "Tipo de archivo desconocido.");
  },

  async confirmar_foto({ admin, quien }, b) {
    const ruta = str(b.ruta);
    if (!/^fotos\/[0-9a-f-]{36}\.(jpg|png|webp)$/.test(ruta)) return fail(400, "Ruta no válida.");
    const { data: archivo, error } = await admin.storage.from(BUCKET).download(ruta);
    if (error || !archivo) return fail(404, "La foto no ha llegado a subirse. Inténtalo de nuevo.");
    let meta: { width?: number; height?: number; orientation?: number };
    try {
      meta = await sharp(Buffer.from(await archivo.arrayBuffer())).metadata();
    } catch {
      await admin.storage.from(BUCKET).remove([ruta]);
      return fail(422, "El archivo no es una imagen válida.");
    }
    // Con orientación EXIF 5-8 la imagen se ve girada: ancho y alto se cruzan.
    const girada = (meta.orientation ?? 1) >= 5;
    const ancho = (girada ? meta.height : meta.width) ?? 0;
    const alto = (girada ? meta.width : meta.height) ?? 0;
    const { data, error: e2 } = await admin.from("contenido_fotos").insert({
      ruta, url: urlPublica(admin, ruta), descripcion: str(b.descripcion).slice(0, 300) || null, ancho, alto,
    }).select("*").maybeSingle();
    if (e2) return fail(500, "No se pudo guardar la foto en el banco.");
    await registrar(admin, null, "foto_subida", quien, { ruta, ancho, alto });
    return ok({
      foto: data,
      ...(ancho < 1080 ? { aviso: `La foto mide ${ancho} px de ancho. Con menos de 1080 px se verá borrosa en Instagram.` } : {}),
    });
  },

  async confirmar_video({ admin, quien }, b) {
    const p = await leer(admin, b.id);
    if (!p || p.formato !== "reel") return fail(404, "Reel no encontrado.");
    const ruta = str(b.ruta);
    if (ruta !== `videos/${p.id}.mp4` && ruta !== `videos/${p.id}.mov`) return fail(400, "Ruta no válida.");
    const { data: info, error } = await admin.storage.from(BUCKET).info(ruta);
    if (error || !info) return fail(404, "El vídeo no ha llegado a subirse. Inténtalo de nuevo.");
    // Si antes había un vídeo con la otra extensión, se borra.
    const otra = ruta.endsWith(".mp4") ? `videos/${p.id}.mov` : `videos/${p.id}.mp4`;
    await admin.storage.from(BUCKET).remove([otra]);
    const fila = await guardar(admin, p.id, {
      video_url: urlPublica(admin, ruta), instagram_container_id: null,
      ...(p.estado === "aprobada" ? { estado: "pendiente", aprobada_por: null, aprobada_en: null } : {}),
    });
    await registrar(admin, p.id, "video_subido", quien, { bytes: info.size ?? null });
    return ok({ publicacion: fila });
  },

  async cambiar_foto(ctx, b) {
    const { admin, quien } = ctx;
    const p = await leer(admin, b.id);
    if (!p || p.formato !== "foto") return fail(404, "Publicación de foto no encontrada.");
    if (!EDITABLES.includes(p.estado)) return fail(409, "A esta publicación ya no se le puede cambiar la foto.");
    const foto = await fotoDe(admin, typeof b.foto_id === "string" && UUID_RE.test(b.foto_id) ? b.foto_id : null);
    if (!foto) return fail(404, "Foto no encontrada.");
    if (!titularDe(p.contenido, "foto")) return fail(409, "Primero escribe el titular (Editar).");
    let img: Awaited<ReturnType<typeof reimaginar>>;
    try {
      img = await reimaginar(ctx, p, p.contenido, foto);
    } catch (e) {
      if (e instanceof ErrorPublicacion) return fail(422, e.message, e.codigo);
      return fail(500, "No se ha podido generar la imagen con esa foto.");
    }
    const fila = await guardar(admin, p.id, {
      imagenes: img.imagenes, foto_id: foto.id, foto_busqueda: null, instagram_container_id: null,
      estado: p.estado === "aprobada" || p.estado === "error" ? "pendiente" : p.estado, aprobada_por: null, aprobada_en: null, error: null,
      necesita_atencion: false, motivo_atencion: null,
    });
    await registrar(admin, p.id, "foto_cambiada", quien, { foto: foto.ruta });
    return ok({ publicacion: fila });
  },

  // «Otra foto»: el siguiente resultado de la misma búsqueda en Pixabay.
  async otra_foto(ctx, b) {
    const { admin, quien } = ctx;
    const p = await leer(admin, b.id);
    if (!p || p.formato !== "foto") return fail(404, "Publicación de foto no encontrada.");
    if (!EDITABLES.includes(p.estado)) return fail(409, "A esta publicación ya no se le puede cambiar la foto.");
    if (!clavePixabay()) return fail(409, "La búsqueda automática de fotos no está configurada (falta PIXABAY_API_KEY en Vercel).", "sin_pixabay");
    if (!titularDe(p.contenido, "foto")) return fail(409, "Primero escribe el titular (Editar).");
    let encontrada: Awaited<ReturnType<typeof fotoDePixabay>>;
    try {
      encontrada = await fotoDePixabay(admin, str(p.contenido.descripcion_foto), { consulta: p.foto_busqueda ?? null });
    } catch (e) {
      return fail(502, (e as Error).message || "Pixabay no ha respondido.");
    }
    if (!encontrada) return fail(404, "No se ha encontrado otra foto en Pixabay. Puedes subir una desde «Cambiar foto».");
    let img: Awaited<ReturnType<typeof reimaginar>>;
    try {
      img = await reimaginar(ctx, p, p.contenido, encontrada.foto);
    } catch (e) {
      if (e instanceof ErrorPublicacion) return fail(422, e.message, e.codigo);
      return fail(500, "No se ha podido generar la imagen con esa foto.");
    }
    const fila = await guardar(admin, p.id, {
      imagenes: img.imagenes, foto_id: encontrada.foto.id, foto_busqueda: encontrada.consulta, instagram_container_id: null,
      estado: p.estado === "aprobada" || p.estado === "error" ? "pendiente" : p.estado, aprobada_por: null, aprobada_en: null, error: null,
      necesita_atencion: false, motivo_atencion: null,
    });
    await registrar(admin, p.id, "foto_cambiada", quien, { origen: "pixabay", consulta: encontrada.consulta, foto: encontrada.foto.ruta });
    return ok({ publicacion: fila, foto: encontrada.foto });
  },

  // ── Fotos
  async fotos({ admin }) {
    const { data } = await admin.from("contenido_fotos").select("*").order("created_at", { ascending: false });
    return ok({ fotos: data ?? [] });
  },
  async foto_activar({ admin }, b) {
    if (typeof b.id !== "string" || !UUID_RE.test(b.id)) return fail(400, "Foto no válida.");
    const { data } = await admin.from("contenido_fotos").update({ activa: b.activa === true }).eq("id", b.id).select("*").maybeSingle();
    return data ? ok({ foto: data }) : fail(404, "Foto no encontrada.");
  },

  // ── Temas
  async temas({ admin }) {
    const { data } = await admin.from("contenido_temas").select("*").order("categoria").order("created_at");
    return ok({ temas: data ?? [] });
  },
  async tema_crear({ admin, quien }, b) {
    const categoria = str(b.categoria);
    const pilar = str(b.pilar);
    const tema = str(b.tema);
    if (!(CATEGORIAS as string[]).includes(categoria)) return fail(422, "Elige una categoría.");
    if (!PILARES.includes(pilar)) return fail(422, "Elige un pilar.");
    if (tema.length < 5 || tema.length > 300) return fail(422, "El tema tiene que tener entre 5 y 300 caracteres.");
    const { data, error } = await admin.from("contenido_temas").insert({ categoria, pilar, tema }).select("*").maybeSingle();
    if (error) return fail(409, error.code === "23505" ? "Ese tema ya está en el banco." : "No se pudo guardar el tema.");
    await registrar(admin, null, "tema_creado", quien, { tema });
    return ok({ tema: data });
  },
  async tema_activar({ admin }, b) {
    if (typeof b.id !== "string" || !UUID_RE.test(b.id)) return fail(400, "Tema no válido.");
    const { data } = await admin.from("contenido_temas").update({ activo: b.activo === true }).eq("id", b.id).select("*").maybeSingle();
    return data ? ok({ tema: data }) : fail(404, "Tema no encontrado.");
  },

  // ── Ajustes
  async ajustes_guardar({ admin, quien }, b) {
    const campos: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (typeof b.generacion_activa === "boolean") campos.generacion_activa = b.generacion_activa;
    if (typeof b.publicacion_real === "boolean") campos.publicacion_real = b.publicacion_real;
    const { error } = await admin.from("contenido_ajustes").update(campos).eq("id", 1);
    if (error) return fail(500, "No se pudieron guardar los ajustes.");
    await registrar(admin, null, "ajustes", quien, campos);
    return ok({ ajustes: await leerAjustes(admin) });
  },
  async generar_semana(ctx) {
    const resumen = await generarSemana(ctx.deps, ctx.quien);
    return ok({ resumen });
  },
  async comprobar_instagram() {
    const r = await comprobarConexion(instagramDelEntorno());
    return json({ success: r.ok, message: r.mensaje }, 200);
  },
};

async function handler(req: Request): Promise<Response> {
  const auth = await autenticarAdmin(req);
  if ("response" in auth) return auth.response;
  let body: Cuerpo;
  try {
    body = (await req.json()) as Cuerpo;
  } catch {
    return fail(400, "Petición inválida.");
  }
  const accion = ACCIONES[str(body.accion)];
  if (!accion) return fail(400, "Acción desconocida.");
  const { data: perfil } = await auth.admin.from("profiles").select("full_name").eq("id", auth.userId).maybeSingle();
  const ctx: Ctx = {
    admin: auth.admin, userId: auth.userId, quien: perfil?.full_name || "administradora",
    deps: { admin: auth.admin, claude: crearLlamadaClaude() },
  };
  try {
    return await accion(ctx, body);
  } catch (e) {
    console.error("Contenido: fallo en la acción", str(body.accion), (e as Error)?.message);
    return fail(500, "Ha habido un fallo inesperado. Inténtalo de nuevo.");
  }
}

export default { fetch: handler };
