// Contenido para Instagram: lectura y validación de lo que devuelve Claude.
// Ver docs/contenido-publicacion.md («Validación de la respuesta»).
import { disenoDiapositiva, disenoFoto, disenoReel } from "./plantillas.js";
import { ErrorPublicacion, type Publicacion } from "./publicacion.js";
import type { Formato } from "./fechas.js";

export type Contenido = Record<string, unknown>;

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
export const palabras = (s: string) => s.split(/\s+/).filter(Boolean).length;

// La respuesta debería ser solo JSON; se tolera que venga dentro de ``` o con
// texto alrededor.
export function parsearRespuesta(texto: string): Contenido | null {
  const limpio = texto.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const intentos = [limpio];
  const a = limpio.indexOf("{");
  const b = limpio.lastIndexOf("}");
  if (a >= 0 && b > a) intentos.push(limpio.slice(a, b + 1));
  for (const t of intentos) {
    try {
      const v = JSON.parse(t) as unknown;
      if (v && typeof v === "object" && !Array.isArray(v)) return v as Contenido;
    } catch { /* siguiente intento */ }
  }
  return null;
}

// {"revisar": true, "motivo": "…"} sin contenido: Claude no escribe ese tema.
export function soloRevisar(c: Contenido): string | null {
  if (c.revisar !== true) return null;
  const tieneContenido = Array.isArray(c.diapositivas) || str(c.titular) || str(c.titulo_portada) || str(c.pie_de_foto);
  return tieneContenido ? null : str(c.motivo) || "sin motivo";
}

export function diapositivasDe(c: Contenido): string[] {
  return Array.isArray(c.diapositivas) ? c.diapositivas.map((d) => str((d as { texto?: unknown })?.texto)) : [];
}
export function guionDe(c: Contenido): { gancho: string; desarrollo: string; cierre: string } {
  const g = (c.guion ?? {}) as Record<string, unknown>;
  return { gancho: str(g.gancho), desarrollo: str(g.desarrollo), cierre: str(g.cierre) };
}
export function hashtagsDe(c: Contenido): string[] {
  return Array.isArray(c.hashtags)
    ? c.hashtags.map((h) => str(h).replace(/\s+/g, "")).filter(Boolean).map((h) => (h.startsWith("#") ? h : `#${h}`))
    : [];
}

export function titularDe(c: Contenido, formato: Formato): string {
  if (formato === "carrusel") return diapositivasDe(c)[0] ?? "";
  if (formato === "foto") return str(c.titular);
  return str(c.titulo_portada);
}

// Texto de la publicación en Instagram: pie, línea en blanco y hashtags.
export function textoInstagram(c: Contenido): string {
  const tags = hashtagsDe(c).join(" ");
  return [str(c.pie_de_foto), tags].filter(Boolean).join("\n\n");
}

// Todos los textos que escribe Claude para esta publicación (para buscar
// exclamaciones y emojis).
function textos(c: Contenido, formato: Formato): string[] {
  const g = guionDe(c);
  const propios =
    formato === "carrusel" ? diapositivasDe(c)
    : formato === "foto" ? [str(c.titular), str(c.subtitulo)]
    : [str(c.titulo_portada), g.gancho, g.desarrollo, g.cierre];
  return [...propios, str(c.pie_de_foto), ...hashtagsDe(c)];
}

const EMOJI = /\p{Extended_Pictographic}/u;

// Puntos 1 (campos), 3 (límites) y 4 (exclamaciones y emojis). Devuelve los
// fallos en frases que sirven tanto para la línea CORRIGE como para Silvia.
export function validarContenido(c: Contenido, formato: Formato): string[] {
  const fallos: string[] = [];
  if (str(c.formato) && str(c.formato) !== formato) fallos.push(`el formato devuelto es «${str(c.formato)}» y se pidió «${formato}»`);
  if (!str(c.pie_de_foto)) fallos.push("falta el pie de foto");
  const tags = hashtagsDe(c);
  if (tags.length !== 5) fallos.push(`tiene ${tags.length} hashtags y deben ser 5`);

  if (formato === "carrusel") {
    const d = diapositivasDe(c);
    if (d.length < 5 || d.length > 8) fallos.push(`el carrusel tiene ${d.length} diapositivas y deben ser entre 5 y 8`);
    d.forEach((t, i) => { if (!t) fallos.push(`la diapositiva ${i + 1} está vacía`); });
    if (d[0]) {
      const n = palabras(d[0]);
      if (n < 4 || n > 10) fallos.push(`la portada tiene ${n} palabras y deben ser entre 4 y 10`);
    }
    d.slice(1).forEach((t, i) => {
      const n = palabras(t);
      if (n > 35) fallos.push(`la diapositiva ${i + 2} tiene ${n} palabras y el máximo es 35`);
    });
  } else if (formato === "foto") {
    const n = palabras(str(c.titular));
    if (!n) fallos.push("falta el titular");
    else if (n < 4 || n > 10) fallos.push(`el titular tiene ${n} palabras y deben ser entre 4 y 10`);
    const s = palabras(str(c.subtitulo));
    if (s > 14) fallos.push(`el subtítulo tiene ${s} palabras y el máximo es 14`);
  } else {
    const n = palabras(str(c.titulo_portada));
    if (!n) fallos.push("falta el título de portada");
    else if (n < 3 || n > 7) fallos.push(`el título de portada tiene ${n} palabras y deben ser entre 3 y 7`);
    const g = guionDe(c);
    if (!g.gancho || !g.desarrollo || !g.cierre) fallos.push("el guion debe tener gancho, desarrollo y cierre");
    const total = palabras(`${g.gancho} ${g.desarrollo} ${g.cierre}`);
    if (total < 80 || total > 110) fallos.push(`el guion tiene ${total} palabras y deben ser entre 80 y 110`);
  }

  const todos = textos(c, formato);
  if (todos.some((t) => /[!¡]/.test(t))) fallos.push("hay signos de exclamación");
  if (todos.some((t) => EMOJI.test(t))) fallos.push("hay emojis");
  return fallos;
}

// Lo que necesita el módulo de plantillas del paso 3.
export function aPublicacion(c: Contenido, formato: Formato, fotoUrl?: string): Publicacion {
  if (formato === "carrusel") return { formato, diapositivas: diapositivasDe(c).map((texto) => ({ texto })) };
  if (formato === "foto") return { formato, titular: str(c.titular), subtitulo: str(c.subtitulo), foto_url: fotoUrl ?? "" };
  return { formato, titulo_portada: str(c.titulo_portada) };
}

// Punto 5: ¿cabe el texto en la plantilla? (sin generar imágenes ni necesitar
// la foto). Devuelve el motivo si no cabe.
export function motivoNoCabe(c: Contenido, formato: Formato): string | null {
  try {
    if (formato === "carrusel") {
      const d = diapositivasDe(c);
      d.forEach((t, i) => disenoDiapositiva(t, i, d.length));
    } else if (formato === "foto") {
      disenoFoto(str(c.titular), str(c.subtitulo), "data:image/jpeg;base64,");
    } else {
      disenoReel(str(c.titulo_portada));
    }
    return null;
  } catch (e) {
    if (e instanceof ErrorPublicacion) return e.message;
    throw e;
  }
}
