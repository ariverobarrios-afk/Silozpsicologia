import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { crearFake, type FakeDb } from "./contenidoFake";
import { generarImagenes, generarSemana, type LlamadaClaude } from "../server/contenido/generar";
import { CONSULTAS_GENERICAS, buscarEnPixabay, consultasPara, fotoDePixabay } from "../server/contenido/pixabay";
import type { FotoFila, PublicacionFila } from "../server/contenido/datos";

const KEY = "12345678-clave-pixabay-secreta";
const VIERNES = new Date("2026-12-04T08:00:00Z");
const DESCRIPCION = "taza de cerámica sobre una mesa con luz suave de mañana";
const contenidoFoto = {
  formato: "foto", titular: "Parar el cuerpo no siempre es descansar", subtitulo: "A veces falta sentir permiso.",
  descripcion_foto: DESCRIPCION, pie_de_foto: Array.from({ length: 90 }, () => "palabra").join(" "),
  hashtags: ["#a", "#b", "#c", "#d", "#e"], revisar: false,
};

let imagen: Buffer;
async function jpeg(): Promise<Buffer> {
  imagen ??= await sharp({ create: { width: 1280, height: 853, channels: 3, background: "#a9b4a6" } }).jpeg().toBuffer();
  return imagen;
}
const hit = (id: number, extra: Record<string, unknown> = {}) => ({
  id, pageURL: `https://pixabay.com/photos/taza-${id}/`, type: "photo", imageWidth: 4000, imageHeight: 2667,
  largeImageURL: `https://pixabay.com/get/${id}_1280.jpg`, user: "Ana Fotos", user_id: 777, ...extra,
});

// Pixabay simulado: `respuestas` da los resultados de cada consulta.
function pixabay(respuestas: (q: string) => unknown[] | number) {
  const busquedas: URLSearchParams[] = [];
  const descargas: string[] = [];
  const fetchFn = (async (url: string) => {
    const u = new URL(url);
    if (u.pathname === "/api/") {
      busquedas.push(u.searchParams);
      const r = respuestas(u.searchParams.get("q") ?? "");
      if (typeof r === "number") return new Response("API rate limit exceeded", { status: r });
      return new Response(JSON.stringify({ total: r.length, totalHits: r.length, hits: r }), { status: 200 });
    }
    descargas.push(url);
    return new Response(await jpeg(), { status: 200 });
  }) as unknown as typeof fetch;
  return { busquedas, descargas, fetchFn };
}
const render = { descargarFoto: async () => jpeg() };
const fotos = (db: FakeDb) => db.tablas.contenido_fotos as unknown as FotoFila[];

test("consultas: la descripción, una versión corta y las genéricas", () => {
  assert.deepEqual(consultasPara(DESCRIPCION), [DESCRIPCION, "taza cerámica mesa", ...CONSULTAS_GENERICAS]);
  assert.deepEqual(CONSULTAS_GENERICAS, ["luz natural interior", "taza sobre una mesa", "planta junto a una ventana", "paisaje con niebla"]);
  assert.deepEqual(consultasPara(""), CONSULTAS_GENERICAS);
  const larga = consultasPara(Array.from({ length: 30 }, () => "palabra").join(" "))[0];
  assert.ok(larga.length <= 100, "la API admite 100 caracteres como máximo");
  assert.equal(consultasPara("«Luz», ¿natural? ¡Sí!")[0], "luz natural sí");
});

test("sin PIXABAY_API_KEY todo se comporta como antes: «falta foto» y ninguna llamada", async () => {
  delete process.env.PIXABAY_API_KEY;
  const db = crearFake();
  const px = pixabay(() => [hit(1)]);
  const r = await generarImagenes({ admin: db.admin, render, pixabay: { fetchFn: px.fetchFn } }, "pub-1", contenidoFoto, "foto");
  assert.deepEqual(r, { imagenes: [], foto_id: null, aviso: "falta foto" });
  assert.equal(px.busquedas.length + px.descargas.length, 0);
  assert.equal(await fotoDePixabay(db.admin, DESCRIPCION, { fetchFn: px.fetchFn }), null);
});

test("con fotos propias activas se usan como antes y no se llama a Pixabay", async () => {
  const propia = { id: "foto-1", ruta: "fotos/a.jpg", url: "https://fake/fotos/a.jpg", descripcion: null, ancho: 2000, alto: 1400, activa: true, ultima_vez: null, created_at: "2026-11-01" };
  const db = crearFake({ contenido_fotos: [propia] });
  const px = pixabay(() => [hit(1)]);
  const r = await generarImagenes({ admin: db.admin, render, pixabay: { key: KEY, fetchFn: px.fetchFn } }, "pub-1", contenidoFoto, "foto");
  assert.equal(r.foto_id, "foto-1");
  assert.equal(r.foto_busqueda, undefined);
  assert.equal(px.busquedas.length, 0);
});

test("sin fotos propias: busca en Pixabay, descarga la primera no usada y la registra con su autor", async () => {
  // Hay una foto propia desactivada y una de Pixabay ya usada: ninguna cuenta como banco propio.
  const db = crearFake({ contenido_fotos: [
    { id: "vieja", ruta: "fotos/v.jpg", url: "https://fake/fotos/v.jpg", ancho: 2000, alto: 1400, activa: false, origen: "propia", ultima_vez: null, created_at: "2026-11-01" },
    { id: "px-ant", ruta: "fotos/pixabay-10.jpg", url: "https://fake/fotos/pixabay-10.jpg", ancho: 1280, alto: 853, activa: true, origen: "pixabay", pixabay_id: 10, ultima_vez: "2026-11-20", created_at: "2026-11-20" },
  ] });
  const px = pixabay(() => [hit(10), hit(11, { fullHDURL: "https://pixabay.com/get/11_1920.jpg", imageURL: "https://pixabay.com/get/11.jpg" }), hit(12)]);
  const r = await generarImagenes({ admin: db.admin, render, pixabay: { key: KEY, fetchFn: px.fetchFn } }, "pub-1", contenidoFoto, "foto");

  // La búsqueda: en español, solo fotografías, horizontal, segura y de 1280 px o más.
  assert.equal(px.busquedas.length, 1);
  const q = Object.fromEntries(px.busquedas[0]);
  assert.deepEqual(q, { key: KEY, q: DESCRIPCION, lang: "es", image_type: "photo", orientation: "horizontal", safesearch: "true", min_width: "1280", per_page: "30" });
  // Se salta la ya usada (10) y descarga la 11 en el mayor tamaño que venga.
  assert.deepEqual(px.descargas, ["https://pixabay.com/get/11.jpg"]);
  assert.ok(db.subidas.includes("fotos/pixabay-11.jpg"));
  const nueva = fotos(db).find((f) => f.pixabay_id === 11)!;
  assert.equal(nueva.origen, "pixabay");
  assert.equal(nueva.autor, "Ana Fotos");
  assert.equal(nueva.autor_url, "https://pixabay.com/users/Ana%20Fotos-777/");
  assert.equal(nueva.pagina_url, "https://pixabay.com/photos/taza-11/");
  assert.equal(nueva.ruta, "fotos/pixabay-11.jpg");
  assert.ok(nueva.url.includes("/contenido-instagram/fotos/pixabay-11.jpg") && !nueva.url.includes("pixabay.com"), "la dirección guardada es la del bucket, no la de Pixabay");
  assert.equal(nueva.ancho, 1280);
  assert.equal(r.foto_id, nueva.id);
  assert.equal(r.foto_busqueda, DESCRIPCION);
  assert.equal(r.imagenes.length, 1);
  assert.equal(r.aviso, null);
  // La clave no queda guardada en ninguna tabla.
  assert.ok(!JSON.stringify(db.tablas).includes(KEY));
});

test("si no hay resultados: consulta más corta, después las genéricas y, si nada, «falta foto»", async () => {
  const db = crearFake();
  const px = pixabay((q) => (q === "planta junto a una ventana" ? [hit(30)] : []));
  const r = await fotoDePixabay(db.admin, DESCRIPCION, { key: KEY, fetchFn: px.fetchFn });
  assert.deepEqual(px.busquedas.map((b) => b.get("q")), [DESCRIPCION, "taza cerámica mesa", "luz natural interior", "taza sobre una mesa", "planta junto a una ventana"]);
  assert.equal(r!.consulta, "planta junto a una ventana");
  assert.equal(r!.foto.pixabay_id, 30);

  const db2 = crearFake();
  const vacio = pixabay(() => []);
  const r2 = await generarImagenes({ admin: db2.admin, render, pixabay: { key: KEY, fetchFn: vacio.fetchFn } }, "pub-1", contenidoFoto, "foto");
  assert.deepEqual(r2, { imagenes: [], foto_id: null, aviso: "falta foto" });
  assert.equal(vacio.busquedas.length, 6);
  // Si Pixabay falla (límite de peticiones), también queda «falta foto», sin romper la generación.
  const db3 = crearFake();
  const limitado = pixabay(() => 429);
  const r3 = await generarImagenes({ admin: db3.admin, render, pixabay: { key: KEY, fetchFn: limitado.fetchFn } }, "pub-1", contenidoFoto, "foto");
  assert.equal(r3.aviso, "falta foto");
  await assert.rejects(buscarEnPixabay(db3.admin, "x", { key: KEY, fetchFn: limitado.fetchFn }), (e: Error) => {
    assert.match(e.message, /limitado temporalmente/);
    assert.ok(!e.message.includes(KEY));
    return true;
  });
});

test("las búsquedas se guardan 24 horas y «Otra foto» pasa al siguiente resultado de la misma", async () => {
  const db = crearFake();
  const px = pixabay(() => [hit(41), hit(42), hit(43)]);
  const ahora = new Date("2026-12-04T10:00:00Z");
  const o = { key: KEY, fetchFn: px.fetchFn, ahora };
  const primera = await fotoDePixabay(db.admin, DESCRIPCION, o);
  assert.equal(primera!.foto.pixabay_id, 41);
  // «Otra foto»: misma consulta, siguiente resultado, sin volver a llamar a la API.
  const segunda = await fotoDePixabay(db.admin, DESCRIPCION, { ...o, consulta: primera!.consulta });
  const tercera = await fotoDePixabay(db.admin, DESCRIPCION, { ...o, consulta: primera!.consulta, ahora: new Date("2026-12-05T09:59:00Z") });
  assert.deepEqual([segunda!.foto.pixabay_id, tercera!.foto.pixabay_id], [42, 43]);
  assert.equal(px.busquedas.length, 1, "una sola petición en 24 horas");
  assert.equal(db.tablas.contenido_fotos_busquedas.length, 1);
  // Pasadas las 24 horas se vuelve a preguntar; agotada la consulta, se pasa a la siguiente.
  const cuarta = await fotoDePixabay(db.admin, DESCRIPCION, { ...o, consulta: primera!.consulta, ahora: new Date("2026-12-05T10:01:00Z") });
  assert.equal(cuarta, null, "no quedan fotos sin usar en ninguna consulta");
  assert.equal(px.busquedas[1].get("q"), DESCRIPCION);
  assert.ok(px.busquedas.length > 2);
});

test("la generación semanal guarda la foto de Pixabay y la consulta en la publicación", async () => {
  process.env.PIXABAY_API_KEY = KEY;
  const real = globalThis.fetch;
  const px = pixabay(() => [hit(51)]);
  globalThis.fetch = px.fetchFn;
  try {
    const temas = ["divulgacion", "autoconocimiento", "sistema_nervioso", "recursos"].flatMap((c) =>
      [0, 1, 2].map((i) => ({ id: `${c}-${i}`, categoria: c, pilar: "Comprenderme", tema: `tema ${c} ${i}`, activo: true, ultima_vez: null, veces_usado: 0 })));
    const db = crearFake({ contenido_temas: temas });
    const claude: LlamadaClaude = async (m) => (/FORMATO: foto/.test(m) ? { ok: true, texto: JSON.stringify(contenidoFoto) } : { ok: false, error: "no hace falta" });
    await generarSemana({ admin: db.admin, claude, ahora: VIERNES, render });
    const f = (db.tablas.contenido_publicaciones as unknown as PublicacionFila[]).find((p) => p.formato === "foto")!;
    assert.equal(f.estado, "pendiente");
    assert.equal(f.necesita_atencion, false);
    assert.equal(f.foto_busqueda, DESCRIPCION);
    assert.equal(fotos(db).find((x) => x.id === f.foto_id)!.pixabay_id, 51);
    assert.equal(f.imagenes.length, 1);
    assert.ok(!JSON.stringify(db.tablas).includes(KEY));
  } finally {
    globalThis.fetch = real;
    delete process.env.PIXABAY_API_KEY;
  }
});
