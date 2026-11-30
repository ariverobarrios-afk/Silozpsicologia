// Contenido para Instagram: las tres plantillas (carrusel, foto y portada de
// reel) con las medidas de la maqueta aprobada, ya a tamaño real.
// Ver docs/contenido-plantillas.md.
//
// Cada plantilla decide el tamaño del texto (ajustar) y devuelve el árbol de
// elementos que dibuja satori. Solo flexbox: satori no entiende rejilla ni
// flotantes. Cada línea va en su propio elemento sin salto automático, tal
// como se midió en texto.ts.
import { ajustar, bloque, partirEnLineas, type Bloque, type Familia } from "./texto.js";
import { ErrorPublicacion } from "./publicacion.js";

export const COLORES = {
  verde: "#A9B4A6",
  textoVerde: "#2F3A2D",
  beige: "#E5DED8",
  textoBeige: "#33382F",
} as const;

export const MARCA = "silozpsicologia";

export const TAMANO = {
  carrusel: { ancho: 1080, alto: 1350 },
  foto: { ancho: 1080, alto: 1350 },
  reel: { ancho: 1080, alto: 1920 },
} as const;

// Tamaño base y pasos de reducción (el último es el mínimo).
export const PASOS = {
  portada: [104, 92, 80],
  interior: [56, 50, 44],
  cierre: [72, 64, 56],
  titularFoto: [76, 66, 58],
  tituloReel: [96, 84, 72],
} as const;

const INTERLINEADO_PIE = 1.4;
// Espacio mínimo entre el texto y la línea de pie (o el pie de la franja).
const SEPARACION_MIN_CARRUSEL = 48;
const SEPARACION_MIN_FOTO = 24;

// ── Elementos de satori ──────────────────────────────────────────────────────
export interface Nodo {
  type: string;
  props: { style?: Record<string, unknown>; children?: Nodo | Nodo[] | string; src?: string; width?: number; height?: number };
}
const div = (style: Record<string, unknown>, children?: Nodo | Nodo[] | string): Nodo => ({
  type: "div",
  props: { style: { display: "flex", ...style }, ...(children !== undefined ? { children } : {}) },
});

function textoNodo(b: Bloque, color: string, extra: Record<string, unknown> = {}): Nodo {
  const altoLinea = b.px * b.interlineado;
  return div(
    { flexDirection: "column", color, fontFamily: b.familia, fontSize: b.px, fontWeight: 400, ...extra },
    b.lineas.map((linea) =>
      div({ height: altoLinea, lineHeight: `${altoLinea}px`, whiteSpace: "nowrap", alignItems: "center" }, linea || " ")
    )
  );
}

function lineaPie(color: string, px: number, izquierda: string, derecha?: string): Nodo {
  const estilo = { fontFamily: "Lora", fontSize: px, lineHeight: `${px * INTERLINEADO_PIE}px`, color, whiteSpace: "nowrap" };
  return div(
    { flexDirection: "row", justifyContent: "space-between", ...estilo },
    derecha === undefined ? [div({}, izquierda)] : [div({}, izquierda), div({}, derecha)]
  );
}

export interface Diseno {
  nodo: Nodo;
  ancho: number;
  alto: number;
  texto: { px: number; base: number }; // tamaño usado y tamaño base
}

const noCabe = (que: string, minimo: number, caracteres: number) =>
  new ErrorPublicacion("no_cabe", `${que} no cabe ni con el tamaño mínimo (${minimo} px): tiene ${caracteres} caracteres.`);

// ── Carrusel ─────────────────────────────────────────────────────────────────
const MARGEN_CARRUSEL = 96;

export function disenoDiapositiva(texto: string, indice: number, total: number): Diseno {
  const { ancho, alto } = TAMANO.carrusel;
  const tipo = indice === 0 ? "portada" : indice === total - 1 ? "cierre" : "interior";
  const config: Record<typeof tipo, { familia: Familia; pasos: readonly number[]; interlineado: number; fondo: string; color: string; derecha: string }> = {
    portada: { familia: "Playfair Display", pasos: PASOS.portada, interlineado: 1.15, fondo: COLORES.verde, color: COLORES.textoVerde, derecha: "Desliza" },
    interior: { familia: "Lora", pasos: PASOS.interior, interlineado: 1.42, fondo: COLORES.beige, color: COLORES.textoBeige, derecha: `${indice + 1} / ${total}` },
    cierre: { familia: "Playfair Display", pasos: PASOS.cierre, interlineado: 1.25, fondo: COLORES.verde, color: COLORES.textoVerde, derecha: `${total} / ${total}` },
  };
  const c = config[tipo];
  const anchoUtil = ancho - 2 * MARGEN_CARRUSEL;
  const altoUtil = alto - 2 * MARGEN_CARRUSEL;
  const altoPie = 30 * INTERLINEADO_PIE;
  const b = ajustar(texto, c.familia, [...c.pasos], c.interlineado, anchoUtil, (x) => x.alto + SEPARACION_MIN_CARRUSEL + altoPie <= altoUtil);
  if (!b) throw noCabe(`La diapositiva ${indice + 1}`, c.pasos[c.pasos.length - 1], texto.length);

  const nodo = div(
    {
      width: ancho, height: alto, padding: MARGEN_CARRUSEL, boxSizing: "border-box",
      flexDirection: "column", justifyContent: "space-between", backgroundColor: c.fondo,
    },
    [textoNodo(b, c.color), lineaPie(c.color, 30, MARCA, c.derecha)]
  );
  return { nodo, ancho, alto, texto: { px: b.px, base: c.pasos[0] } };
}

// ── Foto ─────────────────────────────────────────────────────────────────────
const FOTO_ALTO = 744;
const FRANJA = { alto: 606, vertical: 64, lateral: 88 };
const SUBTITULO = { px: 38, interlineado: 1.4, separacion: 28 };
const PIE_FOTO_PX = 28;

// `fotoDataUri`: la foto ya recortada a 1080 × 744 e incrustada (data:image/jpeg).
export function disenoFoto(titular: string, subtitulo: string, fotoDataUri: string): Diseno {
  const { ancho, alto } = TAMANO.foto;
  const anchoUtil = ancho - 2 * FRANJA.lateral;
  const altoUtil = FRANJA.alto - 2 * FRANJA.vertical;
  const altoPie = PIE_FOTO_PX * INTERLINEADO_PIE;

  let sub: Bloque | null = null;
  if (subtitulo) {
    const lineas = partirEnLineas(subtitulo, "Lora", SUBTITULO.px, anchoUtil);
    if (!lineas) throw new ErrorPublicacion("no_cabe", `El subtítulo tiene una palabra más ancha que la franja (${subtitulo.length} caracteres).`);
    sub = bloque(lineas, "Lora", SUBTITULO.px, SUBTITULO.interlineado);
  }
  const altoSub = sub ? SUBTITULO.separacion + sub.alto : 0;
  const b = ajustar(titular, "Playfair Display", [...PASOS.titularFoto], 1.15, anchoUtil,
    (x) => x.alto + altoSub + SEPARACION_MIN_FOTO + altoPie <= altoUtil);
  if (!b) {
    const minimo = PASOS.titularFoto[PASOS.titularFoto.length - 1];
    throw noCabe(sub ? "El titular con su subtítulo" : "El titular", minimo, titular.length + (subtitulo ? subtitulo.length : 0));
  }

  const arriba: Nodo[] = [textoNodo(b, COLORES.textoVerde)];
  if (sub) arriba.push(textoNodo(sub, COLORES.textoVerde, { marginTop: SUBTITULO.separacion }));

  const nodo = div({ width: ancho, height: alto, flexDirection: "column", backgroundColor: COLORES.verde }, [
    { type: "img", props: { src: fotoDataUri, width: ancho, height: FOTO_ALTO, style: { width: ancho, height: FOTO_ALTO } } },
    div(
      {
        width: ancho, height: FRANJA.alto, boxSizing: "border-box",
        padding: `${FRANJA.vertical}px ${FRANJA.lateral}px`,
        flexDirection: "column", justifyContent: "space-between",
      },
      [div({ flexDirection: "column" }, arriba), lineaPie(COLORES.textoVerde, PIE_FOTO_PX, MARCA)]
    ),
  ]);
  return { nodo, ancho, alto, texto: { px: b.px, base: PASOS.titularFoto[0] } };
}

export const FOTO = { ancho: TAMANO.foto.ancho, alto: FOTO_ALTO };

// ── Portada de reel ──────────────────────────────────────────────────────────
const REEL = { lateral: 120, franjaVisible: 1350, margenFranja: 120, separacionPie: 48, piePx: 30 };

export function disenoReel(titulo: string): Diseno {
  const { ancho, alto } = TAMANO.reel;
  const anchoUtil = ancho - 2 * REEL.lateral;
  // Todo el texto dentro de la franja central de 1080 × 1350 (lo que se ve en
  // la cuadrícula del perfil), con margen dentro de ella.
  const altoUtil = REEL.franjaVisible - 2 * REEL.margenFranja;
  const altoPie = REEL.piePx * INTERLINEADO_PIE;
  const b = ajustar(titulo, "Playfair Display", [...PASOS.tituloReel], 1.15, anchoUtil,
    (x) => x.alto + REEL.separacionPie + altoPie <= altoUtil);
  if (!b) throw noCabe("El título de la portada del reel", PASOS.tituloReel[PASOS.tituloReel.length - 1], titulo.length);

  const nodo = div(
    {
      width: ancho, height: alto, boxSizing: "border-box", padding: `0 ${REEL.lateral}px`,
      flexDirection: "column", justifyContent: "center", backgroundColor: COLORES.verde,
    },
    [
      textoNodo(b, COLORES.textoVerde),
      div({ marginTop: REEL.separacionPie, flexDirection: "column" }, [lineaPie(COLORES.textoVerde, REEL.piePx, MARCA)]),
    ]
  );
  return { nodo, ancho, alto, texto: { px: b.px, base: PASOS.tituloReel[0] } };
}
