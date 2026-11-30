// Videollamada: credenciales temporales del relé TURN de Cloudflare.
// Ver docs/videollamada.md.
//
// Variables (secretos de servidor, NUNCA con prefijo público):
//   CLOUDFLARE_TURN_KEY_ID, CLOUDFLARE_TURN_API_TOKEN
//
// Nunca se escriben en los logs ni las claves ni las credenciales generadas.
import { filtrarIceServers, type IceServer } from "../shared/videollamada";
import { env } from "./email";

export const TURN_TTL_SECONDS = 14400; // 4 horas

export type IceResult =
  | { ok: true; iceServers: IceServer[] }
  | { ok: false; reason: "not_configured" | "cloudflare_error" };

export async function generarIceServers(): Promise<IceResult> {
  const keyId = env("CLOUDFLARE_TURN_KEY_ID");
  const token = env("CLOUDFLARE_TURN_API_TOKEN");
  if (!keyId || !token) return { ok: false, reason: "not_configured" };
  // Sin AbortSignal.timeout: no todos los runtimes Edge lo traen.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ttl: TURN_TTL_SECONDS }),
        signal: ctrl.signal,
      }
    );
    if (!res.ok) {
      // Solo el estado: nunca la respuesta (podría llevar credenciales).
      console.error("Videollamada: Cloudflare TURN respondió", res.status);
      return { ok: false, reason: "cloudflare_error" };
    }
    const body = (await res.json()) as { iceServers?: unknown };
    const iceServers = filtrarIceServers(body.iceServers);
    if (!iceServers.length) {
      console.error("Videollamada: Cloudflare TURN no devolvió servidores");
      return { ok: false, reason: "cloudflare_error" };
    }
    return { ok: true, iceServers };
  } catch (e) {
    console.error("Videollamada: no se pudo contactar con Cloudflare TURN", (e as Error)?.name ?? "");
    return { ok: false, reason: "cloudflare_error" };
  } finally {
    clearTimeout(timer);
  }
}
