# Contenido para Instagram · paso 3: plantillas de imágenes

Convierte el texto de una publicación (el JSON del prompt de sistema v2) en
imágenes JPEG listas para Instagram, con el aspecto de Siloz, y las guarda en
una dirección pública. No llama a Claude ni publica en Instagram (eso es el
paso 4).

## Uso desde código

```ts
import { renderizarPublicacion } from "../server/contenido/renderizar";
import { renderizarYSubir } from "../server/contenido/almacenamiento";

const imagenes = await renderizarPublicacion(publicacion); // [{ jpeg, ancho, alto, bytes, texto }]
const { urls } = await renderizarYSubir(admin, idPublicacion, publicacion); // URL públicas, en orden
```

- `publicacion`: `{ formato: "carrusel", diapositivas: [{ texto }] }` (5 a 8),
  `{ formato: "foto", titular, subtitulo?, foto_url }` o
  `{ formato: "reel", titulo_portada }`. El resto de campos se ignoran.
- Si un texto no cabe ni con el tamaño mínimo, lanza `ErrorPublicacion`
  (`codigo: "no_cabe"`) con un mensaje como «La diapositiva 3 no cabe ni con
  el tamaño mínimo (44 px): tiene 412 caracteres.» y no genera ninguna imagen.
- `admin` es el cliente de Supabase con `service_role` (como en el resto de
  `api/`).

## Cómo funciona

| Pieza | Archivo |
|---|---|
| Validación de la entrada | `server/contenido/publicacion.ts` |
| Medida y reparto del texto en líneas, ajuste por pasos | `server/contenido/texto.ts` |
| Plantillas (carrusel, foto, portada de reel) | `server/contenido/plantillas.ts` |
| Dibujo y paso a JPEG | `server/contenido/renderizar.ts` |
| Subida a Storage | `server/contenido/almacenamiento.ts` |
| Ejemplos fijos | `server/contenido/ejemplos/*.json`, `server/contenido/ejemplos.ts` |
| Tipografías y foto de ejemplo | `server/contenido/recursos/` |
| Previsualización (servidor) | `api/contenido/previsualizar.ts` |
| Previsualización (página) | `client/src/pages/area/ContenidoPrevisualizacion.tsx` → `/panel/contenido` |

- **satori** dibuja cada plantilla (solo flexbox) como SVG con el texto en
  trazos, a partir de las fuentes TTF del repositorio cargadas en memoria.
- **sharp** pasa el SVG a JPEG: calidad 90, sRGB con perfil ICC, tamaño
  exacto, menos de 8 MB. También recorta la foto (1080 × 744, «cover»,
  centrada) y la incrusta: la foto se descarga, no se enlaza.
- **opentype.js** mide el texto con las métricas reales de la fuente. El texto
  se parte en líneas aquí, palabra a palabra (sin guiones), y cada línea se
  dibuja sin que el motor la vuelva a partir: lo medido es lo que se ve. Si no
  cabe, se prueba el siguiente tamaño (104 → 92 → 80, 56 → 50 → 44,
  72 → 64 → 56, 76 → 66 → 58, 96 → 84 → 72).
- La función es de **runtime Node.js** (el resto de `api/` es Edge): sharp no
  funciona en Edge. En Node, Vercel carga cada archivo como módulo ES sin
  empaquetar, así que las importaciones de `server/contenido/` llevan `.js` y
  la comprobación de sesión está en `server/contenido/sesion.ts` (misma lógica
  que `server/booking.ts`, que no lleva extensiones). `vercel.json` incluye en la función las tipografías, la foto
  y los ejemplos (`includeFiles`) y le da hasta 60 s.

## Almacenamiento

Bucket público `contenido-instagram` (migración
`supabase/migrations/20261130_contenido_instagram.sql`, aplicada el
30/11/2026): `publicaciones/<id>/<n>.jpg` (n desde 1) y `fotos/`. Sin
políticas en `storage.objects`: solo escribe el servidor; cualquiera puede
abrir un archivo por su URL (Instagram las descarga así), pero nadie puede
listar, subir ni borrar desde la web.

## Previsualización

`/panel/contenido` (solo la psicóloga con sesión iniciada, como el resto del
panel). Botón por ejemplo; muestra las imágenes en fila con su tamaño y la
letra usada (en ámbar si se ha reducido). La casilla «Subir también a
Storage» las guarda en `publicaciones/previsualizacion-<ejemplo>/` y enseña
sus URL públicas; sin marcarla no se sube nada. También permite probar un
JSON propio. La primera vez que se sube el ejemplo de foto, se sube también
la foto genérica a `fotos/cafe.jpg`.

Para revisar los ejemplos sin desplegar:

```bash
npx tsx scripts/render-contenido-ejemplos.ts /tmp/ejemplos
```

## Tipografías y foto

Playfair Display y Lora (OFL), peso 400, en `server/contenido/recursos/fuentes/`
(ver su `LEEME.md`). Foto de ejemplo: `cafe.jpg`, CC0, 600 × 400 px (ver
`recursos/fotos/LICENCIA.md`); al ampliarse a 1080 × 744 se ve algo blanda:
es solo para el ejemplo.
