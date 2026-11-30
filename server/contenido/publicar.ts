// Contenido para Instagram: publicación de una publicación aprobada y tarea
// diaria. Ver docs/contenido-publicacion.md («Publicación en Instagram»).
//
// Protecciones:
// 1. Solo producción: `real` exige VERCEL_ENV = production (y el cliente de
//    Instagram vuelve a comprobarlo en cada llamada que crea algo).
// 2. Interruptor: con publicacion_real apagado se recorre todo menos las
//    llamadas de creación y publicación; queda «simulada» y el registro dice
//    qué se habría enviado.
// 3. Sin duplicados: el paso aprobada → publicando es una actualización
//    condicionada al estado; si no cambia ninguna fila, otro proceso la tiene.
// 4. Reintentos prudentes: si media_publish falla o no responde, antes de dar
//    nada por perdido se mira si en realidad salió. Nunca se reintenta a ciegas.
// 5. Errores visibles: cualquier fallo deja la publicación en «error», con un
//    texto legible, y envía un aviso.
import type { SupabaseClient } from "@supabase/supabase-js";
import { avisar, leerAjustes, registrar, FORMATO_NOMBRE, type PublicacionFila } from "./datos.js";
import { HORA_PUBLICACION, diaSemana, fechaLarga, horaMadrid, hoyMadrid, sumarDias } from "./fechas.js";
import { ErrorInstagram, type ClienteInstagram, type Fetch } from "./instagram.js";
import { diapositivasDe, textoInstagram } from "./validar.js";

export interface DepsPublicar {
  admin: SupabaseClient;
  ig: ClienteInstagram;
  entorno: string | undefined; // VERCEL_ENV
  ahora?: Date;
  esperar?: (ms: number) => Promise<void>;
  fetchFn?: Fetch; // para comprobar que las imágenes se abren (y en las pruebas)
  // Tiempo máximo esperando a que Instagram prepare el contenido, en ms.
  esperaMaxima?: number;
}

export type ResultadoPublicar =
  | { estado: "publicada"; permalink: string | null }
  | { estado: "simulada" }
  | { estado: "en_proceso" } // el vídeo sigue procesándose; se retoma en la siguiente ejecución
  | { estado: "ocupada" } // otro proceso la está publicando
  | { estado: "error"; mensaje: string };

const pausa = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const BLOQUEO_CADUCA_MS = 10 * 60_000;

async function actualizar(admin: SupabaseClient, id: string, campos: Partial<PublicacionFila>): Promise<void> {
  const { error } = await admin.from("contenido_publicaciones").update(campos).eq("id", id);
  if (error) console.error("Contenido: no se pudo actualizar la publicación", error.code);
}

// Lo que se enviaría a Instagram (sin el identificador de acceso).
export function planDeEnvio(p: PublicacionFila): Array<Record<string, unknown>> {
  const caption = textoInstagram(p.contenido);
  if (p.formato === "foto") {
    return [
      { llamada: "POST /media", image_url: p.imagenes[0], caption, alt_text: p.titular },
      { llamada: "POST /media_publish", creation_id: "<contenedor>" },
    ];
  }
  if (p.formato === "carrusel") {
    const textos = diapositivasDe(p.contenido);
    return [
      ...p.imagenes.map((image_url, i) => ({ llamada: "POST /media", image_url, is_carousel_item: true, alt_text: textos[i] ?? "" })),
      { llamada: "POST /media", media_type: "CAROUSEL", children: `<${p.imagenes.length} contenedores>`, caption },
      { llamada: "POST /media_publish", creation_id: "<contenedor del carrusel>" },
    ];
  }
  return [
    { llamada: "POST /media", media_type: "REELS", video_url: p.video_url, cover_url: p.imagenes[0], share_to_feed: true, caption },
    { llamada: "POST /media_publish", creation_id: "<contenedor>" },
  ];
}

function comprobarLista(p: PublicacionFila): string | null {
  if (!p.imagenes?.length) return "La publicación no tiene imágenes generadas.";
  if (p.formato === "reel" && !p.video_url) return "El reel no tiene vídeo subido.";
  if (!textoInstagram(p.contenido)) return "La publicación no tiene pie de foto.";
  if (p.formato === "carrusel" && (p.imagenes.length < 2 || p.imagenes.length > 20)) return "El carrusel tiene que tener entre 2 y 20 imágenes.";
  return null;
}

// ¿Se abren sin sesión los archivos que descargará Instagram?
async function archivosAccesibles(p: PublicacionFila, fetchFn: Fetch): Promise<string | null> {
  const urls = [...p.imagenes, ...(p.formato === "reel" && p.video_url ? [p.video_url] : [])];
  for (const url of urls) {
    try {
      const r = await fetchFn(url, { method: "HEAD" });
      if (!r.ok) return `Un archivo de la publicación no se abre desde su dirección pública (${r.status}).`;
    } catch {
      return "No se ha podido comprobar que los archivos de la publicación se abren desde su dirección pública.";
    }
  }
  return null;
}

// Espera a que el contenedor esté FINISHED. Devuelve el último estado.
async function esperarContenedor(d: DepsPublicar, contenedorId: string, cadaMs: number): Promise<string> {
  const tope = Date.now() + (d.esperaMaxima ?? 200_000);
  for (;;) {
    const estado = await d.ig.estadoContenedor(contenedorId);
    if (estado !== "IN_PROGRESS") return estado;
    if (Date.now() + cadaMs > tope) return estado;
    await (d.esperar ?? pausa)(cadaMs);
  }
}

// ¿Salió de verdad? Mira el contenedor y las últimas publicaciones de la cuenta.
async function buscarPublicada(d: DepsPublicar, p: PublicacionFila, contenedorId: string | null, desde: Date): Promise<{ id: string; permalink: string | null } | null> {
  const inicio = textoInstagram(p.contenido).slice(0, 80);
  try {
    const recientes = await d.ig.recientes(5);
    const mia = recientes.find((m) => m.caption.startsWith(inicio) && Date.parse(m.timestamp) >= desde.getTime() - 60_000);
    if (mia) return { id: mia.id, permalink: mia.permalink };
    if (contenedorId && (await d.ig.estadoContenedor(contenedorId)) === "PUBLISHED") {
      const misma = recientes.find((m) => m.caption.startsWith(inicio));
      return { id: misma?.id ?? "", permalink: misma?.permalink ?? null };
    }
  } catch { /* si no se puede comprobar, no se da por publicada */ }
  return null;
}

async function marcarPublicada(d: DepsPublicar, p: PublicacionFila, mediaId: string, permalink: string | null, quien: string): Promise<ResultadoPublicar> {
  let enlace = permalink;
  if (!enlace && mediaId) {
    try { enlace = await d.ig.enlace(mediaId); } catch { /* se queda sin enlace */ }
  }
  await actualizar(d.admin, p.id, {
    estado: "publicada", instagram_media_id: mediaId || null, instagram_permalink: enlace,
    publicada_en: new Date().toISOString(), publicando_desde: null, error: null,
  });
  await registrar(d.admin, p.id, "publicada", quien, { instagram_media_id: mediaId || null, permalink: enlace });
  await avisar(d.admin, {
    asunto: `Publicada en Instagram: ${p.titular}`,
    titulo: "Publicación publicada en Instagram",
    filas: [["Publicación", p.titular], ["Formato", FORMATO_NOMBRE[p.formato]]],
    ...(enlace ? { enlace: { texto: "Ver la publicación en Instagram", url: enlace } } : {}),
  });
  return { estado: "publicada", permalink: enlace };
}

async function marcarError(d: DepsPublicar, p: PublicacionFila, mensaje: string, quien: string): Promise<ResultadoPublicar> {
  await actualizar(d.admin, p.id, { estado: "error", error: mensaje, publicando_desde: null });
  await registrar(d.admin, p.id, "error", quien, { fase: "publicacion", mensaje });
  await avisar(d.admin, {
    asunto: `No se ha podido publicar: ${p.titular}`,
    titulo: "No se ha podido publicar en Instagram",
    filas: [["Publicación", p.titular], ["Día previsto", fechaLarga(p.fecha_publicacion)], ["Qué ha fallado", mensaje]],
    parrafos: ["La publicación no ha salido. Desde la sección Contenido del panel puedes reintentarlo con «Reintentar»."],
  });
  return { estado: "error", mensaje };
}

// Publica una publicación «aprobada». `quien`: «sistema» (tarea diaria) o el
// nombre de la administradora («Publicar ahora»).
export async function publicar(d: DepsPublicar, id: string, quien = "sistema"): Promise<ResultadoPublicar> {
  const { admin } = d;
  const inicio = d.ahora ?? new Date();
  // 3. Bloqueo atómico: solo una ejecución consigue pasar de aprobada a publicando.
  const { data: tomadas, error } = await admin.from("contenido_publicaciones")
    .update({ estado: "publicando", publicando_desde: inicio.toISOString() })
    .eq("id", id).eq("estado", "aprobada").select("*");
  if (error) return { estado: "error", mensaje: "No se pudo leer la publicación." };
  const p = (tomadas as PublicacionFila[] | null)?.[0];
  if (!p) return { estado: "ocupada" };
  await actualizar(admin, id, { intentos_publicacion: (p.intentos_publicacion ?? 0) + 1 });

  try {
    const falta = comprobarLista(p);
    if (falta) return await marcarError(d, p, falta, quien);
    const inaccesible = await archivosAccesibles(p, d.fetchFn ?? fetch);
    if (inaccesible) return await marcarError(d, p, inaccesible, quien);

    // 1 y 2. ¿Publicación real?
    const ajustes = await leerAjustes(admin);
    const real = d.entorno === "production" && ajustes.publicacion_real;
    if (!real) {
      await actualizar(admin, id, { estado: "simulada", publicando_desde: null, error: null });
      await registrar(admin, id, "simulada", quien, {
        motivo: d.entorno !== "production" ? "no es producción" : "publicación real apagada",
        se_habria_enviado: planDeEnvio(p),
      });
      return { estado: "simulada" };
    }

    const caption = textoInstagram(p.contenido);
    let contenedor = p.instagram_container_id;
    let estado = "";
    if (contenedor) {
      // Se retoma un contenedor de un intento anterior.
      estado = await d.ig.estadoContenedor(contenedor);
      if (estado === "PUBLISHED") {
        const ya = await buscarPublicada(d, p, contenedor, new Date(0));
        return await marcarPublicada(d, p, ya?.id ?? "", ya?.permalink ?? null, quien);
      }
      if (estado === "EXPIRED" || estado === "ERROR") contenedor = null;
    }
    if (!contenedor) {
      if (p.formato === "foto") {
        contenedor = await d.ig.crearImagen({ imageUrl: p.imagenes[0], caption, altText: p.titular });
      } else if (p.formato === "carrusel") {
        const textos = diapositivasDe(p.contenido);
        const hijos: string[] = [];
        for (const [i, imageUrl] of p.imagenes.entries()) {
          hijos.push(await d.ig.crearImagen({ imageUrl, enCarrusel: true, altText: textos[i] }));
        }
        contenedor = await d.ig.crearCarrusel({ hijos, caption });
      } else {
        contenedor = await d.ig.crearReel({ videoUrl: p.video_url!, caption, coverUrl: p.imagenes[0] });
      }
      await actualizar(admin, id, { instagram_container_id: contenedor });
    }

    estado = await esperarContenedor(d, contenedor, p.formato === "reel" ? 10_000 : 3_000);
    if (estado === "IN_PROGRESS") {
      // El vídeo sigue procesándose: se suelta el bloqueo y se retoma después.
      await actualizar(admin, id, { estado: "aprobada", publicando_desde: null });
      await registrar(admin, id, "en_proceso", quien, { contenedor });
      return { estado: "en_proceso" };
    }
    if (estado !== "FINISHED") {
      await actualizar(admin, id, { instagram_container_id: null });
      return await marcarError(d, p,
        estado === "ERROR" ? "Instagram no ha podido procesar el contenido (si es un reel, revisa el formato del vídeo)."
          : `Instagram ha devuelto un estado inesperado del contenido (${estado || "desconocido"}).`, quien);
    }

    let mediaId: string;
    try {
      mediaId = await d.ig.publicar(contenedor);
    } catch (e) {
      // 4. Antes de dar nada por perdido: ¿salió en realidad?
      const ya = await buscarPublicada(d, p, contenedor, inicio);
      if (ya) return await marcarPublicada(d, p, ya.id, ya.permalink, quien);
      throw e;
    }
    return await marcarPublicada(d, p, mediaId, null, quien);
  } catch (e) {
    const mensaje = e instanceof ErrorInstagram ? e.message : "Fallo inesperado al publicar.";
    if (!(e instanceof ErrorInstagram)) console.error("Contenido: fallo al publicar", (e as Error)?.message);
    return await marcarError(d, p, mensaje, quien);
  }
}

export interface ResumenDiario {
  hora: number;
  acciones: string[];
}

// Tarea diaria (18, 19 y 20 UTC). Solo actúa a partir de las 20:00 de Madrid:
// publica la aprobada de hoy (una como mucho), marca «no_publicada» la que
// siga pendiente y recuerda el vídeo del reel de mañana.
export async function tareaDiaria(d: DepsPublicar): Promise<ResumenDiario> {
  const { admin } = d;
  const ahora = d.ahora ?? new Date();
  const hora = horaMadrid(ahora);
  const resumen: ResumenDiario = { hora, acciones: [] };
  if (hora < HORA_PUBLICACION) {
    resumen.acciones.push("antes de la hora de publicación");
    return resumen;
  }
  const hoy = hoyMadrid(ahora);
  const { data } = await admin.from("contenido_publicaciones").select("*")
    .eq("fecha_publicacion", hoy).neq("estado", "descartada").maybeSingle();
  const p = data as PublicacionFila | null;

  if (p?.estado === "publicando" && p.publicando_desde && ahora.getTime() - Date.parse(p.publicando_desde) > BLOQUEO_CADUCA_MS) {
    // Un intento anterior se quedó a medias: se mira si salió; si no, error visible.
    const ya = d.entorno === "production" ? await buscarPublicada(d, p, p.instagram_container_id, new Date(p.publicando_desde)) : null;
    if (ya) await marcarPublicada(d, p, ya.id, ya.permalink, "sistema");
    else await marcarError(d, p, "La publicación se quedó a medias y no consta que saliera. Compruébalo en Instagram antes de reintentar.", "sistema");
    resumen.acciones.push(ya ? "recuperada: publicada" : "recuperada: error");
  } else if (p?.estado === "aprobada") {
    const r = await publicar(d, p.id);
    resumen.acciones.push(`publicar: ${r.estado}`);
  } else if (p?.estado === "pendiente") {
    const sinVideo = p.formato === "reel" && !p.video_url;
    const { data: cambiadas } = await admin.from("contenido_publicaciones")
      .update({ estado: "no_publicada" }).eq("id", p.id).eq("estado", "pendiente").select("id");
    if (cambiadas?.length) {
      await registrar(admin, p.id, "no_publicada", "sistema", { motivo: sinVideo ? "reel sin vídeo" : "sin aprobar" });
      await avisar(admin, {
        asunto: `No se ha publicado: ${p.titular || FORMATO_NOMBRE[p.formato]}`,
        titulo: "Una publicación no se ha publicado",
        filas: [["Publicación", p.titular || "(sin titular)"], ["Formato", FORMATO_NOMBRE[p.formato]], ["Motivo", sinVideo ? "El reel no tenía vídeo subido." : "No estaba aprobada a su hora."]],
        parrafos: ["Para que salga otro día, ábrela en la sección Contenido del panel, pulsa «Cambiar fecha», elige un día libre y apruébala."],
      });
      resumen.acciones.push("no_publicada");
    }
  } else {
    resumen.acciones.push("nada que publicar hoy");
  }

  // Recordatorio del vídeo: el miércoles por la noche, si el reel de mañana no lo tiene.
  if (diaSemana(hoy) === 3) {
    const manana = sumarDias(hoy, 1);
    const { data: reel } = await admin.from("contenido_publicaciones").select("id, titular, video_url, estado")
      .eq("fecha_publicacion", manana).eq("formato", "reel").in("estado", ["pendiente", "aprobada"]).maybeSingle();
    if (reel && !reel.video_url) {
      const { count } = await admin.from("contenido_registro").select("id", { count: "exact", head: true })
        .eq("publicacion_id", reel.id).eq("accion", "recordatorio_video");
      if (!count) {
        await registrar(admin, reel.id, "recordatorio_video");
        await avisar(admin, {
          asunto: "Recuerda subir el vídeo del reel de mañana",
          titulo: "El reel de mañana todavía no tiene vídeo",
          filas: [["Reel", reel.titular || "(sin titular)"], ["Día previsto", fechaLarga(manana)]],
          parrafos: ["Sube el vídeo y apruébalo en la sección Contenido antes de mañana a las 20:00. Si esta semana no grabas, pulsa «Esta semana no grabo» y se preparará un carrusel del mismo tema."],
        });
        resumen.acciones.push("recordatorio de vídeo");
      }
    }
  }
  return resumen;
}
