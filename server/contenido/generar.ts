// Contenido para Instagram: generación de publicaciones (tema → texto de
// Claude → validación → imágenes). Ver docs/contenido-publicacion.md.
//
// La llamada a Claude se inyecta (`claude`) para poder probar todo lo demás
// sin red; la real está en claude.ts.
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { renderizarYSubir } from "./almacenamiento.js";
import { avisar, leerAjustes, registrar, FORMATO_NOMBRE, type FotoFila, type PublicacionFila } from "./datos.js";
import { fechaLarga, hoyMadrid, huecosSemanaSiguiente, type Formato } from "./fechas.js";
import {
  HISTORIAL_CATEGORIAS, elegirTema, elegirTemaEnCategoria, tocaMencionarConsulta, type Categoria, type Tema,
} from "./temas.js";
import {
  aPublicacion, motivoNoCabe, parsearRespuesta, soloRevisar, titularDe, validarContenido, type Contenido,
} from "./validar.js";
import type { OpcionesRender } from "./renderizar.js";
import { fotoDePixabay, type OpcionesPixabay } from "./pixabay.js";

export type LlamadaClaude = (mensajeUsuario: string) => Promise<{ ok: true; texto: string } | { ok: false; error: string }>;

export interface Deps {
  admin: SupabaseClient;
  claude: LlamadaClaude;
  rng?: () => number;
  ahora?: Date;
  render?: OpcionesRender; // para las pruebas (descarga de la foto)
  pixabay?: OpcionesPixabay; // clave y red de Pixabay (por defecto, PIXABAY_API_KEY)
}

export const ULTIMOS_TITULARES = 30;
export const MAX_REGENERACIONES_DIA = 15;
const ACCIONES_REGENERAR = ["regenerada", "tema_cambiado", "reel_a_carrusel"];

export function construirMensaje(p: {
  pilar: string; tema: string; formato: Formato; mencionar: boolean; titulares: string[]; corrige?: string;
}): string {
  const lineas = [
    `PILAR: ${p.pilar}`,
    `TEMA: ${p.tema}`,
    `FORMATO: ${p.formato}`,
    `MENCIONAR_CONSULTA: ${p.mencionar ? "sí" : "no"}`,
    "ÚLTIMOS_TITULARES:",
    ...(p.titulares.length ? p.titulares.map((t) => `- ${t}`) : ["(ninguno)"]),
  ];
  if (p.corrige) lineas.push(`CORRIGE: ${p.corrige}`);
  return lineas.join("\n");
}

async function ultimosTitulares(admin: SupabaseClient): Promise<string[]> {
  const { data } = await admin.from("contenido_publicaciones").select("titular")
    .neq("estado", "descartada").neq("titular", "")
    .order("created_at", { ascending: false }).limit(ULTIMOS_TITULARES);
  return ((data as Array<{ titular: string }> | null) ?? []).map((r) => r.titular);
}

async function leerTemas(admin: SupabaseClient): Promise<Tema[]> {
  const { data, error } = await admin.from("contenido_temas").select("*");
  if (error) throw new Error("No se pudo leer el banco de temas.");
  return (data as Tema[]) ?? [];
}

async function marcarTemaUsado(admin: SupabaseClient, tema: Tema, hoy: string): Promise<void> {
  await admin.from("contenido_temas").update({ ultima_vez: hoy, veces_usado: tema.veces_usado + 1 }).eq("id", tema.id);
  tema.ultima_vez = hoy;
  tema.veces_usado += 1;
}

// La foto PROPIA activa que lleve más tiempo sin usarse (primero las nunca
// usadas). Las descargadas de Pixabay no cuentan como banco propio.
export async function elegirFoto(admin: SupabaseClient, excluirId?: string | null): Promise<FotoFila | null> {
  const { data } = await admin.from("contenido_fotos").select("*").eq("activa", true).neq("origen", "pixabay")
    .order("ultima_vez", { ascending: true, nullsFirst: true }).order("created_at", { ascending: true });
  const fotos = (data as FotoFila[] | null) ?? [];
  return fotos.find((f) => f.id !== excluirId) ?? fotos[0] ?? null;
}

export type Producido =
  | { tipo: "revisar"; motivo: string }
  | { tipo: "fallo"; error: string }
  | {
      tipo: "ok";
      contenido: Contenido;
      titular: string;
      imagenes: string[];
      foto_id: string | null;
      foto_busqueda?: string | null;
      atencion: string | null;
      reintentada: boolean;
    };

// Imágenes de un contenido ya validado. Para «foto»: la indicada; si no, una
// propia del banco; si no hay ninguna activa, una de Pixabay buscada con
// «descripcion_foto» (solo si existe PIXABAY_API_KEY); si tampoco, «falta foto».
export async function generarImagenes(
  deps: Pick<Deps, "admin" | "render" | "pixabay">, id: string, contenido: Contenido, formato: Formato, fotoFija?: FotoFila | null
): Promise<{ imagenes: string[]; foto_id: string | null; aviso: string | null; foto_busqueda?: string | null }> {
  if (formato !== "foto") {
    const { urls } = await renderizarYSubir(deps.admin, id, aPublicacion(contenido, formato), deps.render);
    return { imagenes: urls, foto_id: null, aviso: null };
  }
  let foto = fotoFija ?? (await elegirFoto(deps.admin));
  let foto_busqueda: string | null | undefined;
  if (!foto) {
    try {
      const descripcion = typeof contenido.descripcion_foto === "string" ? contenido.descripcion_foto : "";
      const encontrada = await fotoDePixabay(deps.admin, descripcion, deps.pixabay);
      if (encontrada) {
        foto = encontrada.foto;
        foto_busqueda = encontrada.consulta;
      }
    } catch (e) {
      console.error("Contenido: fallo al buscar la foto en Pixabay", (e as Error)?.message);
    }
  }
  if (!foto) return { imagenes: [], foto_id: null, aviso: "falta foto" };
  const { urls } = await renderizarYSubir(deps.admin, id, aPublicacion(contenido, formato, foto.url), deps.render);
  await deps.admin.from("contenido_fotos").update({ ultima_vez: new Date().toISOString() }).eq("id", foto.id);
  return { imagenes: urls, foto_id: foto.id, aviso: null, ...(foto_busqueda !== undefined ? { foto_busqueda } : {}) };
}

// Una publicación: llamada a Claude, validación (con un reintento «CORRIGE»)
// e imágenes. No toca la tabla de publicaciones.
export async function producir(
  deps: Deps, id: string,
  p: { tema: string; pilar: string; formato: Formato; mencionar: boolean; titulares: string[] }
): Promise<Producido> {
  let contenido: Contenido | null = null;
  let fallos: string[] = [];
  let reintentada = false;
  for (let intento = 0; intento < 2; intento++) {
    const r = await deps.claude(construirMensaje({ ...p, corrige: intento ? fallos.join("; ") : undefined }));
    if (r.ok === false) {
      // Si el reintento falla por la red, se queda lo del primer intento.
      if (intento && contenido) break;
      return { tipo: "fallo", error: r.error };
    }
    const leido = parsearRespuesta(r.texto);
    if (!leido) {
      fallos = ["la respuesta no es JSON válido"];
    } else {
      const motivo = soloRevisar(leido);
      if (motivo) return { tipo: "revisar", motivo };
      contenido = leido;
      fallos = validarContenido(leido, p.formato);
      if (!fallos.length) {
        const noCabe = motivoNoCabe(leido, p.formato);
        if (noCabe) fallos = [noCabe];
      }
    }
    if (!fallos.length) break;
    reintentada = intento === 0 ? true : reintentada;
  }

  if (!contenido) {
    // Ni el reintento devolvió JSON: llega a Silvia vacía, con el motivo.
    return {
      tipo: "ok", contenido: { formato: p.formato }, titular: "", imagenes: [], foto_id: null,
      atencion: "La respuesta de Claude no tenía el formato esperado. Regenérala o escribe los textos a mano.", reintentada,
    };
  }

  const avisos: string[] = [];
  if (fallos.length) avisos.push(`No cumple los límites: ${fallos.join("; ")}.`);
  if (contenido.revisar === true) avisos.push("Claude pide que la revises (mira las notas de revisión).");

  let imagenes: string[] = [];
  let foto_id: string | null = null;
  let foto_busqueda: string | null | undefined;
  if (!motivoNoCabe(contenido, p.formato) && titularDe(contenido, p.formato)) {
    try {
      const img = await generarImagenes(deps, id, contenido, p.formato);
      imagenes = img.imagenes;
      foto_id = img.foto_id;
      foto_busqueda = img.foto_busqueda;
      if (img.aviso) avisos.push(img.aviso === "falta foto" ? "Falta foto: no hay ninguna foto activa en el banco." : img.aviso);
    } catch (e) {
      console.error("Contenido: no se pudieron generar las imágenes", (e as Error)?.message);
      avisos.push("No se pudieron generar las imágenes. Pulsa «Regenerar» o edita y guarda para intentarlo otra vez.");
    }
  } else if (!fallos.length) {
    avisos.push("No se pudieron generar las imágenes.");
  }
  return {
    tipo: "ok", contenido, titular: titularDe(contenido, p.formato), imagenes, foto_id,
    ...(foto_busqueda !== undefined ? { foto_busqueda } : {}),
    atencion: avisos.length ? avisos.join(" ") : null, reintentada,
  };
}

// Produce con un tema y, si Claude responde solo «revisar», marca el tema como
// usado y prueba una vez con otro de la misma categoría.
async function producirConTema(
  deps: Deps, id: string, temas: Tema[], tema: Tema, formato: Formato, mencionar: boolean, titulares: string[], excluir: Set<string>
): Promise<{ tema: Tema; resultado: Producido }> {
  const hoy = hoyMadrid(deps.ahora);
  let actual = tema;
  let resultado = await producir(deps, id, { tema: actual.tema, pilar: actual.pilar, formato, mencionar, titulares });
  if (resultado.tipo === "revisar") {
    await registrar(deps.admin, null, "tema_rechazado", "sistema", { tema: actual.tema, motivo: resultado.motivo });
    excluir.add(actual.id);
    const otro = elegirTemaEnCategoria(temas, actual.categoria, hoy, excluir, deps.rng);
    if (otro) {
      excluir.add(otro.id);
      await marcarTemaUsado(deps.admin, otro, hoy);
      actual = otro;
      resultado = await producir(deps, id, { tema: otro.tema, pilar: otro.pilar, formato, mencionar, titulares });
      if (resultado.tipo === "revisar") {
        await registrar(deps.admin, null, "tema_rechazado", "sistema", { tema: otro.tema, motivo: resultado.motivo });
      }
    }
  }
  return { tema: actual, resultado };
}

function camposDe(tema: Tema, formato: Formato, mencionar: boolean, r: Producido): Partial<PublicacionFila> {
  const base = { formato, tema_id: tema.id, tema: tema.tema, pilar: tema.pilar, categoria: tema.categoria, mencionar_consulta: mencionar };
  if (r.tipo === "ok") {
    return {
      ...base, estado: "pendiente", contenido: r.contenido, contenido_original: r.contenido, titular: r.titular,
      imagenes: r.imagenes, foto_id: r.foto_id, ...(r.foto_busqueda !== undefined ? { foto_busqueda: r.foto_busqueda } : {}),
      necesita_atencion: Boolean(r.atencion), motivo_atencion: r.atencion, error: null,
    };
  }
  const error = r.tipo === "revisar"
    ? `Claude no ha escrito este tema (${r.motivo}), ni otro de la misma categoría. Pulsa «Cambiar de tema».`
    : r.error;
  return {
    ...base, estado: "error", contenido: { formato }, contenido_original: {}, titular: "", imagenes: [], foto_id: null,
    necesita_atencion: false, motivo_atencion: null, error,
  };
}

export interface ResumenSemana {
  activa: boolean;
  creadas: Array<{ id: string; fecha: string; formato: Formato; estado: string; titular: string; atencion: string | null; error: string | null }>;
  saltadas: string[]; // fechas que ya tenían publicación
}

// Genera los huecos de la semana siguiente (martes, miércoles y jueves) que no
// tengan ya publicación. Los temas se eligen uno detrás de otro (para no
// repetir) y los textos se piden a la vez, para que quepa en una invocación.
export async function generarSemana(deps: Deps, quien = "sistema"): Promise<ResumenSemana> {
  const { admin } = deps;
  const hoy = hoyMadrid(deps.ahora);
  const ajustes = await leerAjustes(admin);
  const huecos = huecosSemanaSiguiente(deps.ahora);
  const { data: existentes } = await admin.from("contenido_publicaciones").select("fecha_publicacion")
    .in("fecha_publicacion", huecos.map((h) => h.fecha)).neq("estado", "descartada");
  const ocupadas = new Set(((existentes as Array<{ fecha_publicacion: string }> | null) ?? []).map((e) => e.fecha_publicacion));
  const libres = huecos.filter((h) => !ocupadas.has(h.fecha));
  const resumen: ResumenSemana = { activa: true, creadas: [], saltadas: [...ocupadas] };
  if (!libres.length) return resumen;

  const temas = await leerTemas(admin);
  const { data: hist } = await admin.from("contenido_publicaciones").select("categoria")
    .neq("estado", "descartada").order("fecha_publicacion", { ascending: false }).limit(HISTORIAL_CATEGORIAS);
  const historial = ((hist as Array<{ categoria: string }> | null) ?? []).map((h) => h.categoria);
  const { count } = await admin.from("contenido_publicaciones").select("id", { count: "exact", head: true }).neq("estado", "descartada");
  const titulares = await ultimosTitulares(admin);

  // Plan: tema y mención de cada hueco, en orden.
  const excluir = new Set<string>();
  const plan: Array<{ fecha: string; formato: Formato; tema: Tema | null; mencionar: boolean; id: string }> = [];
  for (const [i, h] of libres.entries()) {
    const tema = elegirTema(temas, [...plan.map((p) => p.tema?.categoria ?? ""), ...historial].filter(Boolean), hoy, excluir, deps.rng);
    if (tema) {
      excluir.add(tema.id);
      await marcarTemaUsado(admin, tema, hoy);
    }
    plan.push({ ...h, tema, mencionar: tocaMencionarConsulta((count ?? 0) + i, ajustes.mencion_consulta_cada), id: randomUUID() });
  }

  await Promise.all(plan.map(async (p) => {
    let fila: Partial<PublicacionFila>;
    if (!p.tema) {
      fila = {
        formato: p.formato, estado: "error", contenido: { formato: p.formato },
        error: "No queda ningún tema disponible (todos se han usado hace menos de 8 semanas o están desactivados). Añade o activa temas.",
      };
    } else {
      let r: { tema: Tema; resultado: Producido };
      try {
        r = await producirConTema(deps, p.id, temas, p.tema, p.formato, p.mencionar, titulares, excluir);
      } catch (e) {
        console.error("Contenido: fallo al generar", (e as Error)?.message);
        r = { tema: p.tema, resultado: { tipo: "fallo", error: "Fallo inesperado al generar la publicación." } };
      }
      fila = camposDe(r.tema, p.formato, p.mencionar, r.resultado);
    }
    const { error } = await admin.from("contenido_publicaciones").insert({ id: p.id, fecha_publicacion: p.fecha, ...fila });
    if (error) {
      // 23505: otra ejecución a la vez ya ha creado la de ese día.
      if (error.code === "23505") resumen.saltadas.push(p.fecha);
      else console.error("Contenido: no se pudo guardar la publicación", error.code);
      return;
    }
    await registrar(admin, p.id, fila.estado === "error" ? "error" : "generada", quien, {
      tema: fila.tema ?? null, formato: p.formato, atencion: fila.motivo_atencion ?? null, error: fila.error ?? null,
    });
    resumen.creadas.push({
      id: p.id, fecha: p.fecha, formato: p.formato, estado: fila.estado ?? "pendiente", titular: fila.titular ?? "",
      atencion: fila.motivo_atencion ?? null, error: fila.error ?? null,
    });
  }));
  resumen.creadas.sort((a, b) => a.fecha.localeCompare(b.fecha));
  return resumen;
}

// Correo a Silvia tras la generación semanal (y aviso de los fallos).
export async function avisarGeneracion(admin: SupabaseClient, r: ResumenSemana): Promise<void> {
  if (!r.creadas.length) return;
  const listas = r.creadas.filter((c) => c.estado !== "error");
  const fallidas = r.creadas.filter((c) => c.estado === "error");
  const filas = r.creadas.map((c): [string, string] => [
    `${fechaLarga(c.fecha)} · ${FORMATO_NOMBRE[c.formato]}`,
    c.estado === "error" ? `No se pudo generar: ${c.error ?? ""}` : `${c.titular || "(sin titular)"}${c.atencion ? " — necesita atención" : ""}`,
  ]);
  const n = listas.length;
  await avisar(admin, {
    asunto: n ? `Tienes ${n} ${n === 1 ? "publicación" : "publicaciones"} para revisar` : "No se han podido generar las publicaciones de la semana",
    titulo: n ? `Tienes ${n} ${n === 1 ? "publicación" : "publicaciones"} para revisar` : "No se han podido generar las publicaciones",
    filas,
    parrafos: [
      "Entra en la sección Contenido del panel para aprobarlas, corregirlas, regenerarlas o descartarlas. Lo que no apruebes no se publica.",
      ...(fallidas.length ? ["Las que han fallado se pueden volver a generar desde el panel con «Regenerar»."] : []),
    ],
  });
}

export async function regeneracionesHoy(admin: SupabaseClient): Promise<number> {
  const desde = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const { count } = await admin.from("contenido_registro").select("id", { count: "exact", head: true })
    .in("accion", ACCIONES_REGENERAR).gte("creado_en", desde);
  return count ?? 0;
}

// «Regenerar» (mismo tema, añadiendo el titular actual a ÚLTIMOS_TITULARES),
// «Cambiar de tema» (otro de la misma categoría) y «Esta semana no grabo»
// (formato carrusel). Sustituye el contenido de la misma fila.
export async function regenerar(
  deps: Deps, fila: PublicacionFila, opciones: { otroTema?: boolean; formato?: Formato } = {}
): Promise<{ ok: true; fila: Partial<PublicacionFila> } | { ok: false; mensaje: string }> {
  const { admin } = deps;
  const hoy = hoyMadrid(deps.ahora);
  const formato = opciones.formato ?? fila.formato;
  const temas = await leerTemas(admin);
  let tema: Tema | null = temas.find((t) => t.id === fila.tema_id) ?? null;
  const excluir = new Set<string>(tema ? [tema.id] : []);
  if (opciones.otroTema || !tema) {
    const categoria = (tema?.categoria ?? fila.categoria) as Categoria;
    const otro = (categoria && elegirTemaEnCategoria(temas, categoria, hoy, excluir, deps.rng))
      || (!tema ? elegirTema(temas, [], hoy, excluir, deps.rng) : null);
    if (!otro) return { ok: false, mensaje: "No queda ningún otro tema disponible en esta categoría (todos se han usado hace menos de 8 semanas o están desactivados)." };
    tema = otro;
    excluir.add(otro.id);
    await marcarTemaUsado(admin, otro, hoy);
  }
  const titulares = [fila.titular, ...(await ultimosTitulares(admin))].filter(Boolean)
    .filter((t, i, arr) => arr.indexOf(t) === i).slice(0, ULTIMOS_TITULARES + 1);
  const r = await producirConTema(deps, fila.id, temas, tema, formato, fila.mencionar_consulta, titulares, excluir);
  if (r.resultado.tipo === "fallo") return { ok: false, mensaje: r.resultado.error };
  const campos = camposDe(r.tema, formato, fila.mencionar_consulta, r.resultado);
  return { ok: true, fila: { ...campos, aprobada_por: null, aprobada_en: null, instagram_container_id: null } };
}
