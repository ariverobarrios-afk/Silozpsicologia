// Renderiza los ejemplos fijos de contenido para Instagram a una carpeta local
// (para revisarlos sin desplegar). La foto del ejemplo de foto se toma del
// repositorio en vez de descargarla.
//
//   npx tsx scripts/render-contenido-ejemplos.ts <carpeta de salida>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EJEMPLOS, cargarEjemplo, fotoEjemploLocal } from "../server/contenido/ejemplos";
import { renderizarPublicacion } from "../server/contenido/renderizar";

const salida = process.argv[2];
if (!salida) {
  console.error("Uso: npx tsx scripts/render-contenido-ejemplos.ts <carpeta de salida>");
  process.exit(1);
}
mkdirSync(salida, { recursive: true });
for (const nombre of EJEMPLOS) {
  const imagenes = await renderizarPublicacion(cargarEjemplo(nombre), {
    descargarFoto: async () => readFileSync(fotoEjemploLocal()),
  });
  imagenes.forEach((img, i) => {
    writeFileSync(join(salida, `${nombre}-${i + 1}.jpg`), img.jpeg);
    console.log(`${nombre} ${i + 1}: ${img.ancho}×${img.alto}, ${(img.bytes / 1024).toFixed(0)} KB, letra ${img.texto.px}/${img.texto.base} px`);
  });
}
