# Videollamada dentro de la sesión

La psicóloga y el paciente hacen la sesión por videollamada **dentro del área
privada**, sin Meet, Zoom ni ningún producto de vídeo de terceros embebido.
Solo dos personas: la psicóloga y el paciente de esa cita.

## Cómo se usa

| Quién | Dónde | Qué ve |
|---|---|---|
| Psicóloga | Agenda → cita → **Iniciar videollamada** (o en la página de la sesión, que la abre en otra pestaña para tener las notas al lado) | Pantalla previa con su cámara → «Esperando a que entre {paciente}…» |
| Paciente | Mi área → Mis próximas citas → **Entrar en la videollamada** | Activo desde 10 min antes hasta 30 min después del fin de la cita, o en cualquier momento si la psicóloga ya la ha iniciado. Si no: desactivado, «Disponible 10 minutos antes de tu sesión». |

La página es `/videollamada/<id de la cita>`. Durante la llamada: micro,
cámara, colgar y (en el móvil, si hay dos cámaras) cambiar de cámara. Se ve
cuando el otro tiene el micro silenciado o la cámara apagada, y los estados
conectando / conectado / reconectando / finalizada. Si se corta la red se
reintenta solo (ICE restart); si en ~30 s no vuelve, aparece «Volver a entrar».
Al colgar, salir de la página o cerrar la pestaña se apagan cámara y micrófono.

## Cómo funciona

| Pieza | Con qué |
|---|---|
| Audio y vídeo | WebRTC del navegador (`RTCPeerConnection`, `getUserMedia`): directo y cifrado (DTLS-SRTP) entre los dos dispositivos. |
| Señalización | Supabase Realtime, canal **privado** `videollamada:<cita>`: Presence (quién está, micro/cámara) y Broadcast (`offer`, `answer`, `ice-candidate`, `colgar`). Nada se guarda. |
| Relé de reserva | Cloudflare Realtime TURN, solo si la conexión directa no es posible. Va cifrado: el relé no ve el contenido. |
| Credenciales del relé | `api/videollamada/ice-servers.ts` pide a Cloudflare credenciales temporales (4 h) y quita las URLs del puerto 53. |

Negociación: patrón *perfect negotiation* (psicóloga «impolite», paciente
«polite»). Código: `client/src/lib/videollamada.ts` (motor) y
`client/src/pages/area/Videollamada.tsx` (pantallas).

### Permisos (en la base de datos)

Migración `supabase/migrations/20261130_videollamada.sql` (solo añade cosas):

- `videollamada_acceso(cita, usuario)`: `psicologa` (la psicóloga del paciente,
  con cuenta activa), `paciente` (el de la cita, activo y dentro de su ventana o
  con la llamada iniciada), `fuera_de_horario` o nada. Citas canceladas: nadie.
- Políticas nuevas en `realtime.messages`: solo quien tiene acceso puede
  escuchar y enviar en `videollamada:<cita>` (broadcast y presence).
- Tabla `videollamadas` (`appointment_id`, `started_by`, `started_at`,
  `ended_at`): solo dice que la llamada existió y cuándo. La leen la psicóloga y
  el paciente; escribe solo el servidor. Una llamada sin colgar deja de contar
  como «en curso» a las 4 horas.

El endpoint de credenciales usa la misma función, así que la ventana horaria se
valida en servidor (403 fuera de ella) y también al entrar en el canal.

### Privacidad

- No hay grabación ni ninguna función para grabar, transcribir o resumir.
- El audio y el vídeo no pasan por nuestros servidores.
- No se registra en logs el contenido de la señalización (SDP, candidatos) ni
  las credenciales. En Preview, la consola del navegador muestra solo los
  cambios de estado.

## Configuración

1. **Vercel → Environment Variables** (Preview y Production), marcadas como
   *Sensitive*, sin prefijo público:
   - `CLOUDFLARE_TURN_KEY_ID`
   - `CLOUDFLARE_TURN_API_TOKEN`
2. **Supabase → Realtime → Settings**: desactivar **«Allow public access»**.
   Según la documentación de Supabase es lo que obliga a que solo existan
   canales privados (con las políticas de arriba). Nada más de la web usa
   Realtime, así que no afecta a lo que ya funciona.
3. Base de datos: aplicar `20261130_videollamada.sql` (ya incluida en
   `supabase/schema.sql`).

## Probar el relé

En Preview (no en producción) se puede forzar que todo vaya por el relé de
Cloudflare añadiendo `?forzar_rele=1` a la dirección de la videollamada en los
dos lados, p. ej. `/videollamada/<cita>?forzar_rele=1`. Aparece la etiqueta
«Relé forzado (depuración)». Si conecta, el relé funciona.

## Pruebas

- `npm test` → `tests/videollamada.test.ts` (filtro del puerto 53, ventana
  horaria, llamada a Cloudflare sin filtrar claves a los logs, endpoints sin sesión).
- `npm run test:db` → `supabase/tests/videollamada.test.sql` (quién entra,
  ventana, iniciar/finalizar, RLS de la tabla y del canal de Realtime).
