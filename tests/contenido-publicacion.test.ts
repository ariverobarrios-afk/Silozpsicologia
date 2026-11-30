import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { crearFake, type FakeDb } from "./contenidoFake";
import { fotoEjemploLocal } from "../server/contenido/ejemplos";
import { diaSemana, horaMadrid, huecosSemanaSiguiente, hoyMadrid, lunesDe, sumarDias } from "../server/contenido/fechas";
import {
  CATEGORIAS, PESOS, elegirTema, elegirTemaEnCategoria, ordenCategorias, tocaMencionarConsulta, type Tema,
} from "../server/contenido/temas";
import { motivoNoCabe, parsearRespuesta, soloRevisar, textoInstagram, validarContenido } from "../server/contenido/validar";
import { construirMensaje, generarSemana, regenerar, type LlamadaClaude } from "../server/contenido/generar";
import { GRAPH_VERSION, ErrorInstagram, comprobarConexion, crearClienteInstagram } from "../server/contenido/instagram";
import { planDeEnvio, publicar, tareaDiaria } from "../server/contenido/publicar";
import { leerPromptSistema } from "../server/contenido/claude";
import type { PublicacionFila } from "../server/contenido/datos";
import cron from "../api/contenido/cron";
import panel from "../api/contenido/panel";

const TOKEN = "EAAG-token-secreto-123";
const VIERNES = new Date("2026-12-04T08:00:00Z"); // viernes; la semana siguiente empieza el lunes 7

// ── Respuestas de Claude de ejemplo ─────────────────────────────────────────
const pie = Array.from({ length: 90 }, (_, i) => `palabra${i}`).join(" ");
const hashtags = ["#límites", "#culpa", "#vínculos", "#psicología", "#autoconocimiento"];
const comun = { concepto: "c", que_debe_comprender: "q", pie_de_foto: pie, hashtags, tipo_de_afirmacion: "modelo teórico", notas_revision: [], revisar: false };
const carrusel = (portada = "Pusiste el límite y llegó la culpa") => ({
  ...comun, formato: "carrusel",
  diapositivas: [portada, "Dijiste que no podías y lo dijiste con calma.", "Saberlo y sentirlo no van al mismo ritmo.", "La culpa no siempre señala un error.", "Quizá la pregunta es qué teme esa parte de ti."].map((texto) => ({ texto })),
});
const foto = () => ({ ...comun, formato: "foto", titular: "Parar el cuerpo no siempre es descansar", subtitulo: "A veces falta sentir permiso.", descripcion_foto: "taza sobre una mesa con luz suave de mañana" });
const guion = { gancho: "Entender por qué haces algo no significa poder dejar de hacerlo.", desarrollo: Array.from({ length: 70 }, () => "palabra").join(" "), cierre: "Quizá esa exigencia también forma parte de lo que hay que mirar con calma." };
const reel = () => ({ ...comun, formato: "reel", titulo_portada: "Entenderlo no basta para cambiarlo", guion });
const porFormato = (mensaje: string) => (/FORMATO: carrusel/.test(mensaje) ? carrusel() : /FORMATO: foto/.test(mensaje) ? foto() : reel());

function temas(): Tema[] {
  const t: Tema[] = [];
  const n: Record<string, number> = { divulgacion: 12, autoconocimiento: 9, sistema_nervioso: 6, recursos: 3 };
  for (const c of CATEGORIAS) for (let i = 0; i < n[c]; i++) t.push({ id: `${c}-${i}`, categoria: c, pilar: "Comprenderme", tema: `tema ${c} ${i}`, activo: true, ultima_vez: null, veces_usado: 0 });
  return t;
}
const fotoBanco = { id: "foto-1", ruta: "fotos/a.jpg", url: "https://fake/fotos/a.jpg", descripcion: null, ancho: 2000, alto: 1400, activa: true, ultima_vez: null, created_at: "2026-11-01" };
const render = { descargarFoto: async () => readFileSync(fotoEjemploLocal()) };

function base(extra: Record<string, unknown[]> = {}): FakeDb {
  return crearFake({ contenido_temas: temas() as never[], contenido_fotos: [fotoBanco], ...extra } as never);
}

// Captura los correos (Resend) y cualquier otra llamada de red.
async function conRed<T>(fn: (correos: Array<{ subject: string; text: string; html: string }>) => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  const correos: Array<{ subject: string; text: string; html: string }> = [];
  process.env.RESEND_API_KEY = "re_test";
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      correos.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ id: "e1" }), { status: 200 });
    }
    return new Response("", { status: 200 });
  }) as typeof fetch;
  try {
    return await fn(correos);
  } finally {
    globalThis.fetch = real;
    delete process.env.RESEND_API_KEY;
  }
}

// ── Fechas ──────────────────────────────────────────────────────────────────
test("fechas: semana siguiente (martes carrusel, miércoles foto, jueves reel) y hora de Madrid", () => {
  assert.deepEqual(huecosSemanaSiguiente(VIERNES), [
    { fecha: "2026-12-08", formato: "carrusel" }, { fecha: "2026-12-09", formato: "foto" }, { fecha: "2026-12-10", formato: "reel" },
  ]);
  assert.equal(lunesDe("2026-12-10"), "2026-12-07");
  assert.equal(diaSemana("2026-12-09"), 3);
  assert.equal(sumarDias("2026-12-31", 1), "2027-01-01");
  // 19:00 UTC son las 20:00 en invierno y las 21:00 en verano; 18:00 UTC, las 19:00 y las 20:00.
  assert.equal(horaMadrid(new Date("2026-12-08T19:00:00Z")), 20);
  assert.equal(horaMadrid(new Date("2026-12-08T18:00:00Z")), 19);
  assert.equal(horaMadrid(new Date("2026-07-07T18:00:00Z")), 20);
  assert.equal(hoyMadrid(new Date("2026-12-08T23:30:00Z")), "2026-12-09");
});

// ── Temas (criterio 2) ──────────────────────────────────────────────────────
test("temas: la categoría más retrasada respecto a su peso va primero", () => {
  const historial = [...Array(12).fill("divulgacion"), ...Array(6).fill("autoconocimiento"), ...Array(2).fill("recursos")];
  assert.equal(ordenCategorias(historial)[0], "sistema_nervioso"); // 0 % frente al 20 %
  assert.equal(ordenCategorias([...Array(20).fill("sistema_nervioso")])[0], "divulgacion");
  // Sin historial: los pesos son probabilidades.
  assert.equal(ordenCategorias([], () => 0.05)[0], "divulgacion");
  assert.equal(ordenCategorias([], () => 0.95)[0], "recursos");
});

test("temas: nunca usados primero, el más antiguo después y nada con menos de 8 semanas", () => {
  const hoy = "2026-12-04";
  const t = temas().filter((x) => x.categoria === "recursos");
  t[0].ultima_vez = "2026-11-20"; // hace 2 semanas
  t[1].ultima_vez = "2026-09-01";
  assert.equal(elegirTemaEnCategoria(t, "recursos", hoy)!.id, "recursos-2"); // el nunca usado
  t[2].ultima_vez = "2026-10-01"; // hace más de 8 semanas
  assert.equal(elegirTemaEnCategoria(t, "recursos", hoy)!.id, "recursos-1"); // el que más tiempo lleva
  t[1].ultima_vez = "2026-11-25";
  t[2].ultima_vez = "2026-11-25";
  assert.equal(elegirTemaEnCategoria(t, "recursos", hoy), null, "todos usados hace menos de 8 semanas");
  t[2].activo = false;
  // Sin temas en la categoría, se pasa a la siguiente más retrasada.
  const todos = [...temas().filter((x) => x.categoria !== "recursos"), ...t];
  const elegido = elegirTema(todos, [...Array(20).fill("divulgacion")], hoy)!;
  assert.notEqual(elegido.categoria, "recursos");
  assert.notEqual(elegido.categoria, "divulgacion");
});

test("temas: 40 semanas seguidas respetan el reparto y no repiten en menos de 8 semanas", () => {
  const banco = temas();
  const historial: string[] = [];
  const usos = new Map<string, string[]>();
  let fecha = "2026-12-04";
  for (let semana = 0; semana < 40; semana++) {
    for (let i = 0; i < 3; i++) {
      const t = elegirTema(banco, historial, fecha)!;
      assert.ok(t, `hay tema la semana ${semana}`);
      for (const previa of usos.get(t.id) ?? []) {
        assert.ok((Date.parse(fecha) - Date.parse(previa)) / 86_400_000 >= 56, `«${t.id}» no se repite antes de 8 semanas`);
      }
      usos.set(t.id, [...(usos.get(t.id) ?? []), fecha]);
      t.ultima_vez = fecha;
      historial.unshift(t.categoria);
    }
    fecha = sumarDias(fecha, 7);
  }
  for (const c of CATEGORIAS) {
    const parte = historial.filter((x) => x === c).length / historial.length;
    assert.ok(Math.abs(parte - PESOS[c]) < 0.06, `${c}: ${(parte * 100).toFixed(0)} % frente al ${PESOS[c] * 100} %`);
  }
  assert.equal(tocaMencionarConsulta(19, 20), true);
  assert.equal(tocaMencionarConsulta(18, 20), false);
});

// ── Validación ──────────────────────────────────────────────────────────────
test("validación: límites, exclamaciones, emojis y respuestas «revisar»", () => {
  assert.deepEqual(validarContenido(carrusel(), "carrusel"), []);
  assert.deepEqual(validarContenido(foto(), "foto"), []);
  assert.deepEqual(validarContenido(reel(), "reel"), []);
  assert.match(validarContenido(carrusel("Culpa"), "carrusel").join(), /la portada tiene 1 palabras/);
  const largo = carrusel();
  largo.diapositivas[2].texto = Array.from({ length: 36 }, () => "voz").join(" ");
  assert.match(validarContenido(largo, "carrusel").join(), /la diapositiva 3 tiene 36 palabras y el máximo es 35/);
  assert.match(validarContenido({ ...carrusel(), diapositivas: carrusel().diapositivas.slice(0, 4) }, "carrusel").join(), /4 diapositivas/);
  assert.match(validarContenido({ ...foto(), subtitulo: Array.from({ length: 15 }, () => "a").join(" ") }, "foto").join(), /subtítulo tiene 15/);
  assert.match(validarContenido({ ...reel(), guion: { ...guion, desarrollo: "corto" } }, "reel").join(), /el guion tiene \d+ palabras/);
  assert.match(validarContenido({ ...reel(), hashtags: ["#a"] }, "reel").join(), /1 hashtags y deben ser 5/);
  assert.match(validarContenido({ ...foto(), pie_de_foto: `${pie} ¡Ánimo!` }, "foto").join(), /signos de exclamación/);
  assert.match(validarContenido({ ...foto(), subtitulo: "Respira 🌿" }, "foto").join(), /emojis/);
  // JSON con adornos alrededor.
  assert.equal(parsearRespuesta('```json\n{"formato":"reel"}\n```')!.formato, "reel");
  assert.equal(parsearRespuesta("no es json"), null);
  assert.equal(soloRevisar({ revisar: true, motivo: "tema sobre la consulta" }), "tema sobre la consulta");
  assert.equal(soloRevisar({ ...carrusel(), revisar: true }), null, "con contenido no es un rechazo");
  assert.equal(textoInstagram(foto()), `${pie}\n\n${hashtags.join(" ")}`);
  assert.match(motivoNoCabe({ titulo_portada: Array.from({ length: 200 }, () => "extraordinariamente").join(" ") }, "reel")!, /no cabe ni con el tamaño mínimo/);
});

test("mensaje de usuario y prompt de sistema literal", () => {
  assert.equal(
    construirMensaje({ pilar: "Entender qué me ocurre", tema: "por qué aparece la culpa", formato: "carrusel", mencionar: false, titulares: ["Uno", "Dos"] }),
    "PILAR: Entender qué me ocurre\nTEMA: por qué aparece la culpa\nFORMATO: carrusel\nMENCIONAR_CONSULTA: no\nÚLTIMOS_TITULARES:\n- Uno\n- Dos"
  );
  assert.match(construirMensaje({ pilar: "p", tema: "t", formato: "reel", mencionar: true, titulares: [], corrige: "hay emojis" }),
    /MENCIONAR_CONSULTA: sí\nÚLTIMOS_TITULARES:\n\(ninguno\)\nCORRIGE: hay emojis$/);
  const prompt = leerPromptSistema();
  assert.ok(prompt.startsWith("Eres el redactor de contenido de SILOZ Psicología"));
  assert.ok(prompt.endsWith('{"revisar": true, "motivo": ""} para que lo decida Silvia.'));
  assert.ok(prompt.includes("TEMAS QUE NO ESCRIBES") && !prompt.includes("```"));
});

// ── Generación (criterios 1 y 3) ────────────────────────────────────────────
test("generar la semana crea martes, miércoles y jueves con imágenes; repetir no duplica", async () => {
  const db = base();
  const mensajes: string[] = [];
  const claude: LlamadaClaude = async (m) => { mensajes.push(m); return { ok: true, texto: JSON.stringify(porFormato(m)) }; };
  const r1 = await generarSemana({ admin: db.admin, claude, ahora: VIERNES, render });
  assert.deepEqual(r1.creadas.map((c) => [c.fecha, c.formato, c.estado]), [
    ["2026-12-08", "carrusel", "pendiente"], ["2026-12-09", "foto", "pendiente"], ["2026-12-10", "reel", "pendiente"],
  ]);
  const filas = db.tablas.contenido_publicaciones as unknown as PublicacionFila[];
  assert.equal(filas.length, 3);
  const [c, f, re] = ["carrusel", "foto", "reel"].map((x) => filas.find((p) => p.formato === x)!);
  assert.equal(c.imagenes.length, 5);
  assert.ok(c.imagenes[0].endsWith(`publicaciones/${c.id}/1.jpg`));
  assert.equal(f.imagenes.length, 1);
  assert.equal(f.foto_id, "foto-1");
  assert.equal(re.imagenes.length, 1);
  assert.equal(c.titular, "Pusiste el límite y llegó la culpa");
  assert.deepEqual(c.contenido, c.contenido_original);
  assert.ok(filas.every((p) => !p.necesita_atencion && p.tema && p.pilar && p.categoria));
  assert.equal(new Set(filas.map((p) => p.tema_id)).size, 3, "tres temas distintos");
  assert.equal(mensajes.length, 3, "una llamada por publicación");
  assert.ok(mensajes.every((m) => m.includes("MENCIONAR_CONSULTA: no") && m.includes("(ninguno)")));
  assert.equal((db.tablas.contenido_temas as unknown as Tema[]).filter((t) => t.ultima_vez === "2026-12-04").length, 3);
  assert.equal(db.tablas.contenido_registro.filter((x) => x.accion === "generada").length, 3);

  const r2 = await generarSemana({ admin: db.admin, claude, ahora: VIERNES, render });
  assert.equal(r2.creadas.length, 0);
  assert.equal(r2.saltadas.length, 3);
  assert.equal(filas.length, 3, "sin duplicados");
  assert.equal(mensajes.length, 3, "sin llamadas nuevas");
});

test("una respuesta que no cumple se reintenta una vez con CORRIGE y, si persiste, llega con el motivo", async () => {
  const db = base();
  const mensajes: string[] = [];
  const malo = { ...carrusel("Culpa"), pie_de_foto: `${pie} ¡Vamos!` };
  const claude: LlamadaClaude = async (m) => {
    mensajes.push(m);
    if (/FORMATO: carrusel/.test(m)) return { ok: true, texto: JSON.stringify(malo) };
    if (/FORMATO: foto/.test(m)) return { ok: true, texto: mensajes.filter((x) => /FORMATO: foto/.test(x)).length === 1 ? "esto no es JSON" : JSON.stringify(foto()) };
    return { ok: false, error: "La IA no ha respondido. Inténtalo de nuevo en un momento." };
  };
  const r = await generarSemana({ admin: db.admin, claude, ahora: VIERNES, render });
  const [c, f, re] = r.creadas;
  // Carrusel: dos llamadas, la segunda con el fallo concreto; sigue mal → pendiente con aviso.
  const delCarrusel = mensajes.filter((m) => /FORMATO: carrusel/.test(m));
  assert.equal(delCarrusel.length, 2);
  assert.match(delCarrusel[1], /CORRIGE: la portada tiene 1 palabras y deben ser entre 4 y 10; hay signos de exclamación$/);
  assert.equal(c.estado, "pendiente");
  assert.match(c.atencion!, /No cumple los límites: la portada tiene 1 palabras/);
  // Foto: el reintento lo arregla → sin aviso.
  assert.equal(f.estado, "pendiente");
  assert.equal(f.atencion, null);
  // Reel: la llamada falla → error visible; las otras dos siguen.
  assert.equal(re.estado, "error");
  assert.match(re.error!, /La IA no ha respondido/);
});

test("si Claude devuelve solo «revisar», se prueba otro tema de la categoría; a la segunda, error", async () => {
  const db = base();
  let n = 0;
  const claude: LlamadaClaude = async (m) => {
    if (/FORMATO: carrusel/.test(m)) return { ok: true, texto: JSON.stringify(n++ === 0 ? { revisar: true, motivo: "tema sobre la consulta" } : carrusel()) };
    if (/FORMATO: foto/.test(m)) return { ok: true, texto: '{"revisar": true, "motivo": "tema delicado"}' };
    return { ok: true, texto: JSON.stringify(reel()) };
  };
  const r = await generarSemana({ admin: db.admin, claude, ahora: VIERNES, render });
  assert.equal(r.creadas[0].estado, "pendiente");
  assert.equal(r.creadas[1].estado, "error");
  assert.match(r.creadas[1].error!, /Claude no ha escrito este tema \(tema delicado\)/);
  const rechazados = db.tablas.contenido_registro.filter((x) => x.accion === "tema_rechazado");
  assert.equal(rechazados.length, 3);
  // Los temas rechazados quedan marcados como usados (5 en total: 3 planificados + 2 de recambio).
  assert.equal((db.tablas.contenido_temas as unknown as Tema[]).filter((t) => t.ultima_vez).length, 5);
});

test("regenerar añade el titular actual a ÚLTIMOS_TITULARES; sin fotos activas, «falta foto»", async () => {
  const db = base({ contenido_fotos: [] });
  const claude: LlamadaClaude = async (m) => ({ ok: true, texto: JSON.stringify(porFormato(m)) });
  await generarSemana({ admin: db.admin, claude, ahora: VIERNES, render });
  const filas = db.tablas.contenido_publicaciones as unknown as PublicacionFila[];
  const f = filas.find((p) => p.formato === "foto")!;
  assert.equal(f.estado, "pendiente");
  assert.match(f.motivo_atencion!, /Falta foto/);
  assert.equal(f.imagenes.length, 0);
  const c = filas.find((p) => p.formato === "carrusel")!;
  let visto = "";
  const r = await regenerar({ admin: db.admin, claude: async (m) => { visto = m; return { ok: true, texto: JSON.stringify(carrusel("Otra forma de mirar la misma culpa")) }; }, ahora: VIERNES, render }, c);
  assert.ok(r.ok);
  assert.match(visto, /ÚLTIMOS_TITULARES:\n- Pusiste el límite y llegó la culpa/);
  assert.match(visto, new RegExp(`TEMA: ${c.tema}`));
  assert.equal(r.ok && r.fila.titular, "Otra forma de mirar la misma culpa");
});

// ── Instagram ───────────────────────────────────────────────────────────────
type Llamada = { metodo: string; ruta: string; cuerpo: Record<string, string>; auth: string };
function igFalso(entorno: string, opciones: { fallaPublicar?: boolean; reciente?: boolean; estados?: string[] } = {}) {
  const llamadas: Llamada[] = [];
  let n = 0;
  const estados = [...(opciones.estados ?? [])];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const ruta = u.pathname.replace(`/${GRAPH_VERSION}/`, "");
    const cuerpo = init.body ? JSON.parse(String(init.body)) : Object.fromEntries(u.searchParams);
    llamadas.push({ metodo: init.method ?? "GET", ruta, cuerpo, auth: (init.headers as Record<string, string>).Authorization });
    assert.ok(!url.includes(TOKEN), "el identificador de acceso no va en la URL");
    const ok = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
    if (init.method === "POST" && ruta === "1789/media") return ok({ id: `cont-${++n}` });
    if (init.method === "POST" && ruta === "1789/media_publish") {
      if (opciones.fallaPublicar) throw new Error("timeout");
      return ok({ id: "media-1" });
    }
    if (ruta === "1789/media") {
      return ok({ data: opciones.reciente ? [{ id: "media-9", caption: `${pie}\n\n${hashtags.join(" ")}`, timestamp: new Date().toISOString(), permalink: "https://www.instagram.com/p/XYZ/" }] : [] });
    }
    if (ruta === "1789") return ok({ username: "silozpsicologia" });
    if (ruta === "1789/content_publishing_limit") return ok({ data: [{ quota_usage: 2, config: { quota_total: 50 } }] });
    if (ruta === "media-1") return ok({ permalink: "https://www.instagram.com/p/ABC/" });
    if (ruta.startsWith("cont-")) return ok({ status_code: estados.shift() ?? "FINISHED" });
    return new Response(JSON.stringify({ error: { message: `Invalid OAuth access token ${TOKEN}`, code: 190 } }), { status: 400 });
  }) as unknown as typeof fetch;
  return { llamadas, ig: crearClienteInstagram({ token: TOKEN, cuentaId: "1789", entorno, fetchFn }) };
}

function aprobada(extra: Partial<PublicacionFila> = {}): PublicacionFila {
  return {
    id: "pub-1", fecha_publicacion: "2026-12-08", formato: "carrusel", estado: "aprobada", tema_id: null, tema: "t", pilar: "p", categoria: "divulgacion",
    mencionar_consulta: false, contenido: carrusel(), contenido_original: carrusel(), titular: "Pusiste el límite y llegó la culpa",
    imagenes: [1, 2, 3, 4, 5].map((n) => `https://fake/publicaciones/pub-1/${n}.jpg`), foto_id: null, video_url: null,
    necesita_atencion: false, motivo_atencion: null, aprobada_por: "adm", aprobada_en: "2026-12-05T10:00:00Z",
    instagram_container_id: null, instagram_media_id: null, instagram_permalink: null, publicada_en: null, publicando_desde: null,
    error: null, intentos_publicacion: 0, created_at: "2026-12-04", updated_at: "2026-12-04", ...extra,
  };
}
const dbCon = (p: PublicacionFila, real: boolean) => crearFake({
  contenido_publicaciones: [p as never],
  contenido_ajustes: [{ id: 1, generacion_activa: true, publicacion_real: real, mencion_consulta_cada: 20 }],
});
const sinEspera = async () => {};
const fila = (db: FakeDb) => db.tablas.contenido_publicaciones[0] as unknown as PublicacionFila;

test("el cliente bloquea cualquier creación fuera de producción y no deja escapar el identificador", async () => {
  for (const entorno of ["preview", "development", undefined as unknown as string]) {
    const { ig, llamadas } = igFalso(entorno);
    await assert.rejects(ig.crearImagen({ imageUrl: "https://x/1.jpg", caption: "c" }), /solo se crea contenido en Instagram desde producción/);
    await assert.rejects(ig.crearCarrusel({ hijos: ["a"], caption: "c" }), ErrorInstagram);
    await assert.rejects(ig.crearReel({ videoUrl: "https://x/v.mp4", caption: "c" }), ErrorInstagram);
    await assert.rejects(ig.publicar("cont-1"), ErrorInstagram);
    assert.equal(llamadas.length, 0, "ni una llamada a la red");
    // Leer sí se puede (comprobar conexión funciona en Preview).
    assert.deepEqual(await comprobarConexion(ig), { ok: true, mensaje: "Conectado como @silozpsicologia. Publicaciones por la API en las últimas 24 horas: 2 de 50." });
    assert.ok(llamadas.every((l) => l.metodo === "GET"));
  }
  const { ig } = igFalso("production");
  await assert.rejects(ig.enlace("otra-cosa"), (e: Error) => {
    assert.ok(!e.message.includes(TOKEN), "el mensaje de error no lleva el identificador");
    assert.match(e.message, /El acceso a Instagram ha caducado/);
    return true;
  });
  const sinConfigurar = await comprobarConexion(crearClienteInstagram({ token: undefined, cuentaId: undefined, entorno: "preview" }));
  assert.equal(sinConfigurar.ok, false);
  assert.match(sinConfigurar.mensaje, /no está configurada/);
});

test("en Preview no se crea nada en Instagram aunque el interruptor esté encendido: queda simulada", async () => {
  await conRed(async () => {
    const db = dbCon(aprobada(), true);
    const { ig, llamadas } = igFalso("preview");
    const r = await publicar({ admin: db.admin, ig, entorno: "preview", esperar: sinEspera }, "pub-1");
    assert.equal(r.estado, "simulada");
    assert.equal(llamadas.length, 0);
    assert.equal(fila(db).estado, "simulada");
  });
});

test("en producción con la publicación real apagada: simulada y el registro dice qué se habría enviado", async () => {
  await conRed(async () => {
    const db = dbCon(aprobada(), false);
    const { ig, llamadas } = igFalso("production");
    const r = await publicar({ admin: db.admin, ig, entorno: "production", esperar: sinEspera }, "pub-1", "Silvia");
    assert.equal(r.estado, "simulada");
    assert.equal(llamadas.filter((l) => l.metodo === "POST").length, 0);
    const reg = db.tablas.contenido_registro.find((x) => x.accion === "simulada")!;
    const detalle = reg.detalle as { motivo: string; se_habria_enviado: Array<Record<string, unknown>> };
    assert.equal(detalle.motivo, "publicación real apagada");
    assert.equal(detalle.se_habria_enviado.length, 7); // 5 imágenes + carrusel + publicar
    assert.equal(detalle.se_habria_enviado[5].media_type, "CAROUSEL");
    assert.equal(detalle.se_habria_enviado[5].caption, `${pie}\n\n${hashtags.join(" ")}`);
    assert.ok(!JSON.stringify(db.tablas).includes(TOKEN));
  });
});

test("publicación real de un carrusel, una foto y un reel: llamadas correctas y sin rastro del identificador", async () => {
  await conRed(async (correos) => {
    // Carrusel
    const db = dbCon(aprobada(), true);
    const { ig, llamadas } = igFalso("production");
    const r = await publicar({ admin: db.admin, ig, entorno: "production", esperar: sinEspera }, "pub-1");
    assert.deepEqual(r, { estado: "publicada", permalink: "https://www.instagram.com/p/ABC/" });
    const posts = llamadas.filter((l) => l.metodo === "POST");
    assert.equal(posts.length, 7);
    assert.deepEqual(posts[0].cuerpo, { image_url: "https://fake/publicaciones/pub-1/1.jpg", alt_text: "Pusiste el límite y llegó la culpa", is_carousel_item: "true" });
    assert.deepEqual(posts[5].cuerpo, { media_type: "CAROUSEL", children: "cont-1,cont-2,cont-3,cont-4,cont-5", caption: `${pie}\n\n${hashtags.join(" ")}` });
    assert.deepEqual(posts[6], { metodo: "POST", ruta: "1789/media_publish", cuerpo: { creation_id: "cont-6" }, auth: `Bearer ${TOKEN}` });
    assert.equal(fila(db).estado, "publicada");
    assert.equal(fila(db).instagram_media_id, "media-1");
    assert.equal(fila(db).intentos_publicacion, 1);
    assert.match(correos[0].subject, /Publicada en Instagram/);
    assert.match(correos[0].text, /https:\/\/www\.instagram\.com\/p\/ABC\//);
    assert.ok(!JSON.stringify([db.tablas, correos, r]).includes(TOKEN), "ni en registros, ni en correos, ni en la respuesta");

    // Foto
    const dbF = dbCon(aprobada({ formato: "foto", contenido: foto(), titular: "Parar el cuerpo no siempre es descansar", imagenes: ["https://fake/publicaciones/pub-1/1.jpg"] }), true);
    const f = igFalso("production");
    assert.equal((await publicar({ admin: dbF.admin, ig: f.ig, entorno: "production", esperar: sinEspera }, "pub-1")).estado, "publicada");
    assert.deepEqual(f.llamadas.filter((l) => l.metodo === "POST")[0].cuerpo,
      { image_url: "https://fake/publicaciones/pub-1/1.jpg", caption: `${pie}\n\n${hashtags.join(" ")}`, alt_text: "Parar el cuerpo no siempre es descansar" });

    // Reel: espera a que termine de procesarse y lleva la portada.
    const dbR = dbCon(aprobada({ formato: "reel", contenido: reel(), titular: "Entenderlo no basta para cambiarlo", imagenes: ["https://fake/portada.jpg"], video_url: "https://fake/videos/pub-1.mp4" }), true);
    const re = igFalso("production", { estados: ["IN_PROGRESS", "IN_PROGRESS", "FINISHED"] });
    assert.equal((await publicar({ admin: dbR.admin, ig: re.ig, entorno: "production", esperar: sinEspera }, "pub-1")).estado, "publicada");
    assert.deepEqual(re.llamadas.filter((l) => l.metodo === "POST")[0].cuerpo,
      { media_type: "REELS", video_url: "https://fake/videos/pub-1.mp4", caption: `${pie}\n\n${hashtags.join(" ")}`, cover_url: "https://fake/portada.jpg", share_to_feed: "true" });
    assert.equal(re.llamadas.filter((l) => l.ruta === "cont-1").length, 3);

    // Reel que sigue procesándose: se suelta y se retoma con el mismo contenedor.
    const dbL = dbCon(aprobada({ formato: "reel", contenido: reel(), imagenes: ["https://fake/portada.jpg"], video_url: "https://fake/v.mp4" }), true);
    const lento = igFalso("production", { estados: Array(50).fill("IN_PROGRESS") });
    assert.equal((await publicar({ admin: dbL.admin, ig: lento.ig, entorno: "production", esperar: sinEspera, esperaMaxima: 0 }, "pub-1")).estado, "en_proceso");
    assert.equal(fila(dbL).estado, "aprobada");
    assert.equal(fila(dbL).instagram_container_id, "cont-1");
    const sigue = igFalso("production");
    assert.equal((await publicar({ admin: dbL.admin, ig: sigue.ig, entorno: "production", esperar: sinEspera }, "pub-1")).estado, "publicada");
    assert.equal(sigue.llamadas.filter((l) => l.metodo === "POST" && l.ruta === "1789/media").length, 0, "no crea otro contenedor");
  });
});

test("dos ejecuciones a la vez no publican dos veces", async () => {
  await conRed(async () => {
    const db = dbCon(aprobada(), true);
    const { ig, llamadas } = igFalso("production");
    const d = { admin: db.admin, ig, entorno: "production", esperar: sinEspera };
    const [a, b] = await Promise.all([publicar(d, "pub-1"), publicar(d, "pub-1")]);
    assert.deepEqual([a.estado, b.estado].sort(), ["ocupada", "publicada"]);
    assert.equal(llamadas.filter((l) => l.ruta === "1789/media_publish").length, 1);
    assert.equal((await publicar(d, "pub-1")).estado, "ocupada", "ya publicada: no se vuelve a enviar");
  });
});

test("si media_publish no responde, se comprueba si salió antes de dar error; nunca se reintenta a ciegas", async () => {
  await conRed(async (correos) => {
    // Salió en realidad.
    const db = dbCon(aprobada(), true);
    const salio = igFalso("production", { fallaPublicar: true, reciente: true });
    const r = await publicar({ admin: db.admin, ig: salio.ig, entorno: "production", esperar: sinEspera }, "pub-1");
    assert.deepEqual(r, { estado: "publicada", permalink: "https://www.instagram.com/p/XYZ/" });
    assert.equal(salio.llamadas.filter((l) => l.ruta === "1789/media_publish").length, 1);
    // No salió: error visible, con aviso, y sin segundo intento.
    const db2 = dbCon(aprobada(), true);
    const no = igFalso("production", { fallaPublicar: true });
    const r2 = await publicar({ admin: db2.admin, ig: no.ig, entorno: "production", esperar: sinEspera }, "pub-1");
    assert.equal(r2.estado, "error");
    assert.equal(no.llamadas.filter((l) => l.ruta === "1789/media_publish").length, 1);
    assert.equal(fila(db2).estado, "error");
    assert.match(fila(db2).error!, /Instagram no ha respondido/);
    assert.ok(correos.some((c) => /No se ha podido publicar/.test(c.subject)));
    assert.ok(!JSON.stringify([db2.tablas, correos]).includes(TOKEN));
  });
});

// ── Tarea diaria (criterio 10) ──────────────────────────────────────────────
test("tarea diaria: antes de las 20:00 no hace nada; después publica la aprobada y marca la no aprobada", async () => {
  await conRed(async (correos) => {
    const a19 = new Date("2026-12-08T18:00:00Z"); // 19:00 en Madrid
    const a20 = new Date("2026-12-08T19:00:00Z"); // 20:00 en Madrid
    const db = dbCon(aprobada(), false);
    const { ig } = igFalso("production");
    assert.deepEqual((await tareaDiaria({ admin: db.admin, ig, entorno: "production", ahora: a19, esperar: sinEspera })).acciones, ["antes de la hora de publicación"]);
    assert.equal(fila(db).estado, "aprobada");
    assert.deepEqual((await tareaDiaria({ admin: db.admin, ig, entorno: "production", ahora: a20, esperar: sinEspera })).acciones, ["publicar: simulada"]);

    const db2 = dbCon(aprobada({ estado: "pendiente" }), true);
    const r = await tareaDiaria({ admin: db2.admin, ig, entorno: "production", ahora: a20, esperar: sinEspera });
    assert.deepEqual(r.acciones, ["no_publicada"]);
    assert.equal(fila(db2).estado, "no_publicada");
    const aviso = correos.find((c) => /No se ha publicado/.test(c.subject))!;
    assert.match(aviso.text, /No estaba aprobada a su hora/);
    assert.match(aviso.text, /Cambiar fecha/);
    // La de otro día no se toca.
    const db3 = dbCon(aprobada({ fecha_publicacion: "2026-12-09" }), true);
    assert.deepEqual((await tareaDiaria({ admin: db3.admin, ig, entorno: "production", ahora: a20, esperar: sinEspera })).acciones, ["nada que publicar hoy"]);
    // Miércoles por la noche: recordatorio del vídeo del reel de mañana (una sola vez).
    const db4 = dbCon(aprobada({ estado: "pendiente", formato: "reel", fecha_publicacion: "2026-12-10", contenido: reel() }), true);
    const miercoles = new Date("2026-12-09T19:00:00Z");
    assert.ok((await tareaDiaria({ admin: db4.admin, ig, entorno: "production", ahora: miercoles, esperar: sinEspera })).acciones.includes("recordatorio de vídeo"));
    assert.ok(!(await tareaDiaria({ admin: db4.admin, ig, entorno: "production", ahora: miercoles, esperar: sinEspera })).acciones.includes("recordatorio de vídeo"));
    assert.equal(correos.filter((c) => /vídeo del reel/.test(c.subject)).length, 1);
  });
});

test("plan de envío de un reel", () => {
  const plan = planDeEnvio(aprobada({ formato: "reel", contenido: reel(), imagenes: ["https://fake/portada.jpg"], video_url: "https://fake/v.mp4" }));
  assert.equal(plan[0].media_type, "REELS");
  assert.equal(plan[0].cover_url, "https://fake/portada.jpg");
});

// ── Rutas (criterios 11 y 12) ───────────────────────────────────────────────
test("las tareas programadas rechazan las llamadas sin CRON_SECRET", async () => {
  const url = "https://x.test/api/contenido/cron?tarea=publicar";
  delete process.env.CRON_SECRET;
  assert.equal((await cron.fetch(new Request(url))).status, 401, "sin la variable definida no pasa nadie");
  assert.equal((await cron.fetch(new Request(url, { headers: { Authorization: "Bearer undefined" } }))).status, 401);
  process.env.CRON_SECRET = "secreto-largo";
  try {
    assert.equal((await cron.fetch(new Request(url))).status, 401);
    assert.equal((await cron.fetch(new Request(url, { headers: { Authorization: "Bearer otro" } }))).status, 401);
    assert.equal((await cron.fetch(new Request(url, { method: "POST" }))).status, 405);
    // Con el secreto correcto pasa la puerta (y aquí se para porque no hay base de datos configurada).
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    assert.equal((await cron.fetch(new Request(url, { headers: { Authorization: "Bearer secreto-largo" } }))).status, 500);
  } finally {
    delete process.env.CRON_SECRET;
  }
});

test("la ruta del panel exige sesión", async () => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
  try {
    assert.equal((await panel.fetch(new Request("https://x.test/api/contenido/panel", { method: "GET" }))).status, 405);
    const anon = await panel.fetch(new Request("https://x.test/api/contenido/panel", { method: "POST", body: '{"accion":"listar"}' }));
    assert.equal(anon.status, 401);
  } finally {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  }
});
