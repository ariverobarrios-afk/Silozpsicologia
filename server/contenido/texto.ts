// Contenido para Instagram: tipografías y reparto del texto en líneas.
// Ver docs/contenido-plantillas.md.
//
// El texto se mide con las métricas reales de las fuentes (opentype.js) y se
// parte en líneas aquí, palabra a palabra (nunca se parte una palabra ni se
// añade guion). Cada línea se dibuja después sin que el motor vuelva a
// partirla, así que lo que se mide es exactamente lo que se ve: si el texto no
// cabe en el hueco, se reduce el tamaño por pasos y, si ni con el mínimo cabe,
// no se genera la imagen.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import opentype from "opentype.js";

export type Familia = "Playfair Display" | "Lora";

const FUENTES_DIR = join(process.cwd(), "server", "contenido", "recursos", "fuentes");
const ARCHIVOS: Record<Familia, string> = {
  "Playfair Display": "PlayfairDisplay-Regular.ttf",
  Lora: "Lora-Regular.ttf",
};

interface FuenteCargada {
  datos: Buffer; // para satori
  medidas: opentype.Font; // para medir
}

const cache = new Map<Familia, FuenteCargada>();

export function fuente(familia: Familia): FuenteCargada {
  let f = cache.get(familia);
  if (!f) {
    const datos = readFileSync(join(FUENTES_DIR, ARCHIVOS[familia]));
    const ab = datos.buffer.slice(datos.byteOffset, datos.byteOffset + datos.byteLength) as ArrayBuffer;
    f = { datos, medidas: opentype.parse(ab) };
    cache.set(familia, f);
  }
  return f;
}

// Fuentes en el formato que pide satori (TTF en memoria, peso 400).
export function fuentesSatori() {
  return (["Playfair Display", "Lora"] as Familia[]).map((name) => ({
    name,
    data: fuente(name).datos,
    weight: 400 as const,
    style: "normal" as const,
  }));
}

// Ancho con los avances de cada glifo y el kerning entre pares. Sin aplicar
// sustituciones (ligaduras): opentype.js no admite todas las tablas de estas
// fuentes, y una ligadura nunca es más ancha que sus letras por separado, así
// que la medida no se queda corta.
export function anchoTexto(texto: string, familia: Familia, px: number): number {
  const f = fuente(familia).medidas;
  const escala = px / f.unitsPerEm;
  let ancho = 0;
  let anterior: opentype.Glyph | null = null;
  for (const caracter of Array.from(texto)) {
    const glifo = f.charToGlyph(caracter);
    if (anterior) ancho += f.getKerningValue(anterior, glifo) * escala;
    ancho += (glifo.advanceWidth ?? 0) * escala;
    anterior = glifo;
  }
  return ancho;
}

// Margen de seguridad en el ancho: el motor de dibujo puede redondear de forma
// algo distinta; así una línea nunca roza el borde.
const HOLGURA_ANCHO = 0.98;

// Parte el texto en líneas que caben en `ancho`. null si alguna palabra
// sola ya es más ancha que el hueco (no se parten palabras).
export function partirEnLineas(texto: string, familia: Familia, px: number, ancho: number): string[] | null {
  const limite = ancho * HOLGURA_ANCHO;
  const lineas: string[] = [];
  for (const parrafo of normalizar(texto).split("\n")) {
    const palabras = parrafo.split(" ").filter(Boolean);
    let actual = "";
    for (const palabra of palabras) {
      if (anchoTexto(palabra, familia, px) > limite) return null;
      const candidata = actual ? `${actual} ${palabra}` : palabra;
      if (anchoTexto(candidata, familia, px) <= limite) {
        actual = candidata;
      } else {
        lineas.push(actual);
        actual = palabra;
      }
    }
    lineas.push(actual);
  }
  return lineas;
}

// Espacios raros y saltos de línea repetidos fuera; se respetan los saltos
// de línea simples que ponga el texto.
export function normalizar(texto: string): string {
  return texto
    .replace(/\r\n?/g, "\n")
    .replace(/[\t  -​  　]/g, " ")
    .replace(/ +/g, " ")
    .split("\n")
    .map((l) => l.trim())
    .filter((l, i, arr) => l || (i > 0 && arr[i - 1]))
    .join("\n")
    .trim();
}

export interface Bloque {
  lineas: string[];
  px: number;
  interlineado: number;
  familia: Familia;
  alto: number; // lineas × px × interlineado
}

export function bloque(lineas: string[], familia: Familia, px: number, interlineado: number): Bloque {
  return { lineas, familia, px, interlineado, alto: lineas.length * px * interlineado };
}

// Prueba los tamaños en orden (base y pasos de reducción) y devuelve el
// primero con el que `cabe(bloque)` es cierto; null si ninguno.
export function ajustar(
  texto: string,
  familia: Familia,
  tamanos: number[],
  interlineado: number,
  ancho: number,
  cabe: (b: Bloque) => boolean
): Bloque | null {
  for (const px of tamanos) {
    const lineas = partirEnLineas(texto, familia, px, ancho);
    if (!lineas) continue;
    const b = bloque(lineas, familia, px, interlineado);
    if (cabe(b)) return b;
  }
  return null;
}
