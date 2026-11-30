// Contenido para Instagram: los ejemplos fijos (server/contenido/ejemplos/*.json)
// que usa la ruta de previsualización.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const EJEMPLOS = [
  "culpa-limite",
  "autoexigencia",
  "ventana-tolerancia",
  "descanso",
  "entenderlo-no-basta",
  "texto-largo",
] as const;
export type NombreEjemplo = (typeof EJEMPLOS)[number];

const DIR = join(process.cwd(), "server", "contenido");

export function esEjemplo(nombre: unknown): nombre is NombreEjemplo {
  return typeof nombre === "string" && (EJEMPLOS as readonly string[]).includes(nombre);
}

export function cargarEjemplo(nombre: NombreEjemplo): unknown {
  return JSON.parse(readFileSync(join(DIR, "ejemplos", `${nombre}.json`), "utf8"));
}

// Foto genérica del ejemplo «descanso», tal como está en el repositorio. Se
// sube a fotos/ del bucket (ver almacenamiento.ts) y el ejemplo la usa desde allí.
export const FOTO_EJEMPLO = "cafe.jpg";
export function fotoEjemploLocal(): string {
  return join(DIR, "recursos", "fotos", FOTO_EJEMPLO);
}
