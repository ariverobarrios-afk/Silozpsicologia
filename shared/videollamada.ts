// Videollamada: reglas compartidas por el navegador, el servidor y las pruebas.
// La regla que manda es la de la base de datos (videollamada_acceso en
// supabase/migrations/20261130_videollamada.sql); esto solo sirve para pintar
// el botón del paciente activo o desactivado sin preguntar al servidor.

// El paciente puede entrar desde 10 min antes de la cita hasta 30 min después
// de su fin (o en cualquier momento si la psicóloga ya la ha iniciado).
export const VIDEOLLAMADA_ANTES_MIN = 10;
export const VIDEOLLAMADA_DESPUES_MIN = 30;
// Una llamada abierta deja de contar como «en curso» a las 4 horas.
export const VIDEOLLAMADA_ABIERTA_HORAS = 4;

export function canalVideollamada(appointmentId: string): string {
  return `videollamada:${appointmentId}`;
}

export function dentroDeVentana(
  a: { starts_at: string; duration_minutes: number },
  now: number = Date.now()
): boolean {
  const start = new Date(a.starts_at).getTime();
  const from = start - VIDEOLLAMADA_ANTES_MIN * 60_000;
  const to = start + (a.duration_minutes + VIDEOLLAMADA_DESPUES_MIN) * 60_000;
  return now >= from && now <= to;
}

// ¿Sigue la cita «en curso o próxima» para el paciente? (Hasta que se cierra
// la ventana de la videollamada no pasa al historial.)
export function citaAunAbierta(
  a: { starts_at: string; duration_minutes: number },
  now: number = Date.now()
): boolean {
  const start = new Date(a.starts_at).getTime();
  return now <= start + (a.duration_minutes + VIDEOLLAMADA_DESPUES_MIN) * 60_000;
}

export function llamadaEnCurso(
  v: { started_at: string; ended_at: string | null } | null | undefined,
  now: number = Date.now()
): boolean {
  if (!v || v.ended_at) return false;
  return now - new Date(v.started_at).getTime() < VIDEOLLAMADA_ABIERTA_HORAS * 3_600_000;
}

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

// Quita las URLs con el puerto 53 (los navegadores lo bloquean y la conexión
// se queda esperando hasta agotar el tiempo) y los servidores sin URLs.
export function filtrarIceServers(servers: unknown): IceServer[] {
  if (!Array.isArray(servers)) return [];
  const out: IceServer[] = [];
  for (const s of servers) {
    if (!s || typeof s !== "object") continue;
    const raw = (s as { urls?: unknown }).urls;
    const list = (Array.isArray(raw) ? raw : [raw]).filter((u): u is string => typeof u === "string");
    const urls = list.filter((u) => !/:53(\?|$)/.test(u));
    if (!urls.length) continue;
    const { username, credential } = s as { username?: unknown; credential?: unknown };
    out.push({
      urls,
      ...(typeof username === "string" ? { username } : {}),
      ...(typeof credential === "string" ? { credential } : {}),
    });
  }
  return out;
}
