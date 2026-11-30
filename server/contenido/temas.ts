// Contenido para Instagram: elección de categoría y de tema (sin base de
// datos, para poder probarlo). Ver docs/contenido-publicacion.md.
//
// 1. Categoría: mirando las 20 últimas publicaciones no descartadas, la que
//    más lejos esté por debajo de su peso. Sin historial, los pesos son
//    probabilidades.
// 2. Tema: dentro de la categoría, el activo que lleve más tiempo sin usarse
//    (primero los nunca usados; empates al azar), y nunca uno usado hace menos
//    de 8 semanas. Si no queda ninguno, se pasa a la siguiente categoría.

export type Categoria = "divulgacion" | "autoconocimiento" | "sistema_nervioso" | "recursos";

export const PESOS: Record<Categoria, number> = {
  divulgacion: 0.4,
  autoconocimiento: 0.3,
  sistema_nervioso: 0.2,
  recursos: 0.1,
};
export const CATEGORIAS = Object.keys(PESOS) as Categoria[];
export const HISTORIAL_CATEGORIAS = 20;
export const SEMANAS_SIN_REPETIR = 8;

export interface Tema {
  id: string;
  categoria: Categoria;
  pilar: string;
  tema: string;
  activo: boolean;
  ultima_vez: string | null; // yyyy-MM-dd
  veces_usado: number;
}

// Categorías ordenadas de la más retrasada a la menos, según el historial.
export function ordenCategorias(historial: string[], rng: () => number = Math.random): Categoria[] {
  const validas = historial.filter((c): c is Categoria => c in PESOS).slice(0, HISTORIAL_CATEGORIAS);
  if (!validas.length) {
    // Sin historial: sorteo con los pesos como probabilidades, sin reposición.
    const resto = [...CATEGORIAS];
    const orden: Categoria[] = [];
    while (resto.length) {
      const total = resto.reduce((s, c) => s + PESOS[c], 0);
      let r = rng() * total;
      let i = 0;
      while (i < resto.length - 1 && r >= PESOS[resto[i]]) { r -= PESOS[resto[i]]; i++; }
      orden.push(resto.splice(i, 1)[0]);
    }
    return orden;
  }
  const deficit = (c: Categoria) => PESOS[c] - validas.filter((x) => x === c).length / validas.length;
  // A igual déficit, primero la de más peso.
  return [...CATEGORIAS].sort((a, b) => deficit(b) - deficit(a) || PESOS[b] - PESOS[a]);
}

const diasEntre = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);

export function temaDisponible(t: Tema, hoy: string): boolean {
  return t.activo && (!t.ultima_vez || diasEntre(t.ultima_vez, hoy) >= SEMANAS_SIN_REPETIR * 7);
}

export function elegirTemaEnCategoria(
  temas: Tema[], categoria: Categoria, hoy: string, excluir: Set<string> = new Set(), rng: () => number = Math.random
): Tema | null {
  const candidatos = temas.filter((t) => t.categoria === categoria && !excluir.has(t.id) && temaDisponible(t, hoy));
  if (!candidatos.length) return null;
  const nunca = candidatos.filter((t) => !t.ultima_vez);
  const grupo = nunca.length
    ? nunca
    : (() => {
        const masAntigua = candidatos.reduce((m, t) => (t.ultima_vez! < m ? t.ultima_vez! : m), candidatos[0].ultima_vez!);
        return candidatos.filter((t) => t.ultima_vez === masAntigua);
      })();
  return grupo[Math.floor(rng() * grupo.length)] ?? grupo[0];
}

// Recorre las categorías por orden de retraso hasta encontrar un tema.
export function elegirTema(
  temas: Tema[], historial: string[], hoy: string, excluir: Set<string> = new Set(), rng: () => number = Math.random
): Tema | null {
  for (const categoria of ordenCategorias(historial, rng)) {
    const t = elegirTemaEnCategoria(temas, categoria, hoy, excluir, rng);
    if (t) return t;
  }
  return null;
}

// «sí» en una de cada `cada` publicaciones (la n.º cada, 2·cada…).
export function tocaMencionarConsulta(publicacionesAnteriores: number, cada: number): boolean {
  return cada > 0 && (publicacionesAnteriores + 1) % cada === 0;
}
