# Contenido para Instagram · paso 4: generación, aprobación y publicación

Cada semana se generan solas tres publicaciones para @silozpsicologia, Silvia
las revisa y aprueba en **Panel → Contenido**, y las aprobadas se publican
solas el día que les toca. Lo que no esté aprobado no se publica nunca.

Las plantillas de imágenes son las del paso 3 (`docs/contenido-plantillas.md`).

## Flujo

1. **Viernes, 8:00 UTC**: se eligen tres temas, Claude escribe los textos y se
   generan las imágenes para el martes (carrusel), miércoles (foto) y jueves
   (reel) de la semana siguiente. Llega un correo.
2. Silvia aprueba, edita, regenera, cambia de tema o de foto, sube el vídeo del
   reel, cambia la fecha o descarta.
3. **Cada día** a las 18, 19 y 20 UTC se ejecuta la tarea de publicación, que
   solo actúa si en Madrid son las 20:00 o más: publica la aprobada de hoy
   (una como mucho). En el plan gratuito de Vercel las tareas tienen precisión
   de una hora, así que sale **entre las 20:00 y las 21:00 de Madrid** todo el
   año (18 UTC en verano, 19 UTC en invierno; la de las 20 UTC es de reserva
   para retomar un reel que Instagram aún estuviera procesando).
4. Si a esa hora la de hoy sigue pendiente (o es un reel sin vídeo), pasa a
   `no_publicada` y se avisa. El miércoles por la noche se recuerda el vídeo
   del reel del jueves.

## Estados

`pendiente` → `aprobada` → `publicando` → `publicada` (o `simulada` con la
publicación real apagada). También `no_publicada`, `descartada` y `error`.
Cualquier corrección sobre una aprobada la devuelve a pendiente.

## Protecciones

- **Solo producción**: fuera de `VERCEL_ENV=production` el cliente de Instagram
  se niega a hacer cualquier llamada que cree contenido, antes de tocar la red.
  «Publicar ahora» solo existe en producción. Las tareas programadas solo
  corren en producción.
- **Interruptor `publicacion_real`** (Ajustes; apagado al empezar): apagado, se
  recorre todo menos crear y publicar; queda `simulada` y el historial de la
  publicación enseña qué se habría enviado.
- **Sin duplicados**: `aprobada → publicando` es una actualización condicionada
  al estado; quien no cambia ninguna fila, abandona.
- **Reintentos prudentes**: si `media_publish` falla o no responde, se miran el
  contenedor y las últimas publicaciones de la cuenta antes de dar error.
  Nunca se reintenta solo: «Reintentar» lo pulsa Silvia.
- **Errores visibles**: estado `error` con texto legible y correo.
- **Secretos**: el identificador de acceso va en la cabecera `Authorization`,
  nunca en la URL, y se borra de los mensajes de error. No se registra.
- Límite de 15 regeneraciones cada 24 horas.

## Piezas

| Pieza | Archivo |
|---|---|
| Tablas `contenido_*` (RLS sin políticas: solo el servidor) y 30 temas | `supabase/migrations/20261130_contenido_publicacion.sql` |
| Prompt de sistema (anexo A, literal) | `server/contenido/prompt-sistema.md` |
| Llamada a Claude (`claude-sonnet-5-5`, `CONTENIDO_MODELO`) | `server/contenido/claude.ts` |
| Elección de categoría y tema | `server/contenido/temas.ts` |
| Validación de la respuesta | `server/contenido/validar.ts` |
| Generación semanal, regenerar, cambiar de tema | `server/contenido/generar.ts` |
| API de Instagram (`graph.facebook.com`, `v27.0`) | `server/contenido/instagram.ts` |
| Publicación y tarea diaria | `server/contenido/publicar.ts` |
| Fechas (Madrid), tipos, bitácora y avisos | `fechas.ts`, `datos.ts`, `servicio.ts` |
| Acciones del panel (solo administración) | `api/contenido/panel.ts` |
| Tareas programadas (`CRON_SECRET`) | `api/contenido/cron.ts`, `vercel.json` → `crons` |
| Pantallas | `client/src/pages/area/Contenido.tsx`, `ContenidoDetalle.tsx`, `client/src/lib/contenido.ts` |

Las plantillas del paso 3 siguen en `/panel/contenido/plantillas`.

## Variables de entorno (Vercel)

| Variable | Para qué | Obligatoria |
|---|---|---|
| `ANTHROPIC_API_KEY` | Textos (ya existe) | Sí |
| `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY` | Ya existen | Sí |
| `INSTAGRAM_ACCESS_TOKEN`, `INSTAGRAM_ACCOUNT_ID` | Publicar y comprobar conexión | Sí (Production; también Preview para «Comprobar conexión») |
| `CRON_SECRET` | Protege las tareas programadas; sin ella responden 401 y no se ejecutan | Sí (Production) |
| `CONTENIDO_AVISOS_EMAIL` | Destinatarios de los avisos, separados por comas | No (por defecto, las administradoras activas) |
| `CONTENIDO_MODELO` | Otro modelo de Claude | No |
| `PIXABAY_API_KEY` | Foto automática cuando no hay fotos propias | No |

## Archivos

Fotos y vídeos se suben del navegador a Storage con una URL firmada que da el
servidor a una administradora. Bucket `contenido-instagram`: `fotos/`,
`videos/<id>.<ext>`, `publicaciones/<id>/<n>.jpg`. Máximo por archivo: 50 MB
(plan gratuito de Supabase; Instagram admitiría 300 MB). Del vídeo se comprueba
en el navegador: MP4/MOV, vertical, de 3 s a 15 min y hasta 1920 px de ancho.
El códec (H.264/HEVC + AAC) no se puede comprobar ahí: si no vale, Instagram lo
rechaza al publicar y aparece como error legible.

El banco de fotos empieza **vacío**: hay que subirlas en Contenido → Fotos
(apaisadas, 1600 px o más de ancho, sin personas reconocibles). Mientras no
haya ninguna, las publicaciones de foto llegan con «Falta foto».

## Foto automática de Pixabay

Para el formato «foto»: si hay fotos **propias** activas en el banco, se usan
(la que lleve más tiempo sin salir). Si no hay ninguna y existe
`PIXABAY_API_KEY`, se busca en la API de Pixabay con `descripcion_foto` (en
español, solo fotografías, horizontal, búsqueda segura y al menos 1280 px de
ancho) y se coge el primer resultado que no se haya usado antes. Si no hay
resultados se prueba con una consulta más corta y después con cuatro genéricas
(luz natural interior, taza sobre una mesa, planta junto a una ventana, paisaje
con niebla). Si aun así no hay foto, queda el aviso «Falta foto». Sin la
variable, todo se comporta como si esto no existiera.

La foto se descarga a `fotos/pixabay-<id>.jpg` del bucket y se apunta en
`contenido_fotos` con origen `pixabay`, su identificador, el autor y los
enlaces a su página; nunca se guarda una dirección de imagen de Pixabay. En el
detalle de la publicación aparece «Imagen de <autor> en Pixabay» y el botón
«Otra foto», que pasa al siguiente resultado de la misma búsqueda. El crédito
no se añade al pie de Instagram.

Condiciones de la API (leídas el 30/11/2026 en pixabay.com/api/docs): hasta 100
peticiones por minuto; las respuestas se guardan 24 horas (tabla
`contenido_fotos_busquedas`); prohibido enlazar sus imágenes de forma
permanente; pide decir de dónde vienen las imágenes al enseñarlas. Con una
clave normal el tamaño máximo es 1280 px (`largeImageURL`); 1920 px y el
original solo con «acceso completo» aprobado por Pixabay. Se usa el mayor que
devuelva la clave. Código: `server/contenido/pixabay.ts`; migración
`20261201_contenido_pixabay.sql`; pruebas `tests/contenido-pixabay.test.ts`.

## Ensayo (paso 5)

Con `publicacion_real` apagado, en la web publicada: Contenido → Ajustes →
«Comprobar conexión con Instagram» y «Generar la semana ahora»; revisar y
aprobar una publicación; abrirla y pulsar «Publicar ahora». Queda `simulada` y
en «Historial de esta publicación» se ve qué se habría enviado.

## Pruebas

`npm test` (`tests/contenido-publicacion.test.ts`, con una base de datos e
Instagram simulados) y `npm run test:db`.
