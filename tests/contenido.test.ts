import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { EJEMPLOS, cargarEjemplo, fotoEjemploLocal } from "../server/contenido/ejemplos";
import { ErrorPublicacion, validarPublicacion } from "../server/contenido/publicacion";
import { PASOS, disenoDiapositiva } from "../server/contenido/plantillas";
import { MAX_BYTES, renderizarPublicacion } from "../server/contenido/renderizar";
import { anchoTexto, partirEnLineas } from "../server/contenido/texto";
import { BUCKET, rutaImagen, subirImagenes } from "../server/contenido/almacenamiento";
import previsualizar from "../api/contenido/previsualizar";

const fotoLocal = { descargarFoto: async () => readFileSync(fotoEjemploLocal()) };

test("validación: formatos, número de diapositivas y campos obligatorios", () => {
  assert.throws(() => validarPublicacion({ formato: "historia" }), /Formato desconocido/);
  const cuatro = { formato: "carrusel", diapositivas: Array.from({ length: 4 }, () => ({ texto: "x" })) };
  assert.throws(() => validarPublicacion(cuatro), /4 diapositivas; tienen que ser entre 5 y 8/);
  const nueve = { formato: "carrusel", diapositivas: Array.from({ length: 9 }, () => ({ texto: "x" })) };
  assert.throws(() => validarPublicacion(nueve), /entre 5 y 8/);
  assert.throws(() => validarPublicacion({ formato: "foto", titular: "Hola", foto_url: "" }), /foto_url/);
  assert.throws(() => validarPublicacion({ formato: "reel", titulo_portada: "  " }), /título de portada/);
  // Los campos que no usan las plantillas se ignoran.
  assert.deepEqual(validarPublicacion({ formato: "reel", titulo_portada: "Hola", pie: "x", hashtags: ["#a"] }), {
    formato: "reel",
    titulo_portada: "Hola",
  });
  // Subtítulo vacío permitido.
  assert.equal(validarPublicacion({ formato: "foto", titular: "T", subtitulo: "", foto_url: "https://x/y.jpg" }).formato, "foto");
});

test("las líneas nunca superan el ancho y no se parte ninguna palabra", () => {
  const texto = "Por eso «relájate» ayuda poco cuando ya estás fuera. ¿Qué ha estrechado hoy tu margen? ¡Ñandú!";
  for (const [familia, px] of [["Lora", 56], ["Playfair Display", 104]] as const) {
    const lineas = partirEnLineas(texto, familia, px, 888)!;
    assert.ok(lineas.length > 1);
    for (const l of lineas) assert.ok(anchoTexto(l, familia, px) <= 888, `«${l}» cabe en 888 px`);
    assert.equal(lineas.join(" "), texto, "mismas palabras, sin guiones ni cortes");
  }
  // Una palabra más ancha que el hueco: no se parte, no cabe.
  assert.equal(partirEnLineas("Electroencefalografistas", "Playfair Display", 104, 400), null);
});

test("la diapositiva de texto-largo se reduce en vez de cortarse", () => {
  const ej = cargarEjemplo("texto-largo") as { diapositivas: Array<{ texto: string }> };
  const larga = ej.diapositivas[1].texto;
  assert.equal(larga.split(/\s+/).length, 35);
  const d = disenoDiapositiva(larga, 1, ej.diapositivas.length);
  assert.ok(d.texto.px < PASOS.interior[0], `se ha reducido (${d.texto.px} px)`);
  assert.ok(d.texto.px >= PASOS.interior[PASOS.interior.length - 1]);
  // Las demás diapositivas mantienen el tamaño base.
  assert.equal(disenoDiapositiva(ej.diapositivas[2].texto, 2, ej.diapositivas.length).texto.px, PASOS.interior[0]);
});

test("un texto que no cabe ni con el mínimo da error y no genera imágenes", async () => {
  const enorme = Array.from({ length: 140 }, () => "extraordinariamente").join(" ");
  const pub = {
    formato: "carrusel",
    diapositivas: [{ texto: "Portada" }, { texto: "Bien" }, { texto: enorme }, { texto: "Bien" }, { texto: "Cierre" }],
  };
  await assert.rejects(renderizarPublicacion(pub), (e: unknown) => {
    assert.ok(e instanceof ErrorPublicacion);
    assert.equal(e.codigo, "no_cabe");
    assert.equal(e.message, `La diapositiva 3 no cabe ni con el tamaño mínimo (44 px): tiene ${enorme.length} caracteres.`);
    return true;
  });
  await assert.rejects(
    renderizarPublicacion({ formato: "reel", titulo_portada: enorme }),
    /El título de la portada del reel no cabe ni con el tamaño mínimo \(72 px\)/
  );
  await assert.rejects(
    renderizarPublicacion({ formato: "foto", titular: enorme, foto_url: "https://x/y.jpg" }, fotoLocal),
    /El titular no cabe ni con el tamaño mínimo \(58 px\)/
  );
});

test("los seis ejemplos se renderizan: JPEG sRGB del tamaño exacto y de menos de 8 MB", async () => {
  const esperado: Record<string, [number, number, number]> = {
    "culpa-limite": [7, 1080, 1350],
    autoexigencia: [7, 1080, 1350],
    "ventana-tolerancia": [7, 1080, 1350],
    descanso: [1, 1080, 1350],
    "entenderlo-no-basta": [1, 1080, 1920],
    "texto-largo": [5, 1080, 1350],
  };
  for (const nombre of EJEMPLOS) {
    const imagenes = await renderizarPublicacion(cargarEjemplo(nombre), fotoLocal);
    const [n, ancho, alto] = esperado[nombre];
    assert.equal(imagenes.length, n, nombre);
    for (const img of imagenes) {
      const meta = await sharp(img.jpeg).metadata();
      assert.equal(meta.format, "jpeg");
      assert.equal(meta.width, ancho);
      assert.equal(meta.height, alto);
      assert.equal(meta.space, "srgb");
      assert.ok(meta.icc, "con perfil ICC sRGB");
      assert.ok(img.jpeg.length < MAX_BYTES);
    }
  }
});

test("subida a Storage: rutas publicaciones/<id>/<n>.jpg y URL públicas en orden", async () => {
  const subidas: string[] = [];
  const borradas: string[][] = [];
  const fake = {
    storage: {
      from(bucket: string) {
        assert.equal(bucket, BUCKET);
        return {
          upload: async (ruta: string, _datos: Buffer, opts: { contentType: string; upsert: boolean }) => {
            assert.equal(opts.contentType, "image/jpeg");
            assert.equal(opts.upsert, true);
            subidas.push(ruta);
            return { error: null };
          },
          getPublicUrl: (ruta: string) => ({ data: { publicUrl: `https://x.supabase.co/storage/v1/object/public/${BUCKET}/${ruta}` } }),
          list: async () => ({ data: [{ name: "1.jpg" }, { name: "2.jpg" }, { name: "3.jpg" }, { name: "4.jpg" }] }),
          remove: async (rutas: string[]) => { borradas.push(rutas); return { error: null }; },
        };
      },
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const urls = await subirImagenes(fake as any, "abc-123", [Buffer.from("a"), Buffer.from("b")]);
  assert.deepEqual(subidas, ["publicaciones/abc-123/1.jpg", "publicaciones/abc-123/2.jpg"]);
  assert.deepEqual(urls, subidas.map((r) => `https://x.supabase.co/storage/v1/object/public/${BUCKET}/${r}`));
  assert.deepEqual(borradas, [["publicaciones/abc-123/3.jpg", "publicaciones/abc-123/4.jpg"]], "se borran las que sobran");
  assert.equal(rutaImagen("x", 1), "publicaciones/x/1.jpg");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await assert.rejects(subirImagenes(fake as any, "../fuera", [Buffer.from("a")]), /Id de publicación no válido/);
});

test("la previsualización exige sesión", async () => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
  try {
    const get = await previsualizar.fetch(new Request("https://x.test/api/contenido/previsualizar", { method: "GET" }));
    assert.equal(get.status, 405);
    const anon = await previsualizar.fetch(new Request("https://x.test/api/contenido/previsualizar", { method: "POST", body: "{}" }));
    assert.equal(anon.status, 401);
  } finally {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  }
});
