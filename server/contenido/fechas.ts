// Contenido para Instagram: fechas de la agenda de publicaciones, siempre en
// hora de Madrid (la función corre en UTC). Ver docs/contenido-publicacion.md.
import { madridDayKey, madridParts } from "../../shared/madrid.js";

export type Formato = "carrusel" | "foto" | "reel";

// Semana tipo: martes carrusel, miércoles foto, jueves reel.
export const SEMANA_TIPO: Array<{ diaSemana: number; formato: Formato }> = [
  { diaSemana: 2, formato: "carrusel" },
  { diaSemana: 3, formato: "foto" },
  { diaSemana: 4, formato: "reel" },
];
export const HORA_PUBLICACION = 20; // se publica a partir de las 20:00 de Madrid
export const MAX_POR_SEMANA = 3;

const pad = (n: number) => String(n).padStart(2, "0");
const aUtc = (fecha: string) => new Date(`${fecha}T12:00:00Z`);
const aFecha = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

export const hoyMadrid = (ahora: Date = new Date()): string => madridDayKey(ahora);
export const horaMadrid = (ahora: Date = new Date()): number => madridParts(ahora).hour;

export function sumarDias(fecha: string, dias: number): string {
  const d = aUtc(fecha);
  d.setUTCDate(d.getUTCDate() + dias);
  return aFecha(d);
}

// 1 = lunes … 7 = domingo
export function diaSemana(fecha: string): number {
  return ((aUtc(fecha).getUTCDay() + 6) % 7) + 1;
}

export function lunesDe(fecha: string): string {
  return sumarDias(fecha, 1 - diaSemana(fecha));
}

// Martes, miércoles y jueves de la semana SIGUIENTE a la de `ahora`.
export function huecosSemanaSiguiente(ahora: Date = new Date()): Array<{ fecha: string; formato: Formato }> {
  const lunes = sumarDias(lunesDe(hoyMadrid(ahora)), 7);
  return SEMANA_TIPO.map((s) => ({ fecha: sumarDias(lunes, s.diaSemana - 1), formato: s.formato }));
}

export const esFecha = (v: unknown): v is string =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(aUtc(v).getTime()) && aFecha(aUtc(v)) === v;

// «martes 8 de diciembre»
export function fechaLarga(fecha: string): string {
  return new Intl.DateTimeFormat("es-ES", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(aUtc(fecha));
}
