// Función serverless de Vercel (Edge): prepara la videollamada de una cita.
//
//   POST /api/videollamada/ice-servers   Authorization: Bearer <token de sesión>
//   { "appointmentId": "uuid" }
//
// 1. Comprueba en la base de datos (videollamada_acceso) que quien llama es la
//    psicóloga o el paciente de esa cita, que no está cancelada y, si es el
//    paciente, que está en su ventana horaria (10 min antes – 30 min después
//    del fin) o que la psicóloga ya la ha iniciado. Si no: 403.
// 2. Pide a Cloudflare credenciales TURN temporales (4 h) y devuelve
//    `iceServers` sin las URLs del puerto 53. Las claves de Cloudflare nunca
//    salen del servidor.
// 3. Si es la psicóloga, registra que ha iniciado la llamada (tabla
//    videollamadas), para que el paciente pueda entrar aunque sea fuera de hora.
//
// Variables: SUPABASE_SERVICE_ROLE_KEY, CLOUDFLARE_TURN_KEY_ID, CLOUDFLARE_TURN_API_TOKEN.
import { authenticate, json } from "../../server/booking";
import { env } from "../../server/email";
import { TURN_TTL_SECONDS, generarIceServers } from "../../server/videollamada";

export const config = { runtime: "edge" };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (status: number, code: string, message: string) => json({ success: false, code, message }, status);
const NO_PREPARADA = "No se ha podido preparar la videollamada, inténtalo de nuevo.";

export default async function handler(req: Request): Promise<Response> {
  const auth = await authenticate(req);
  if ("response" in auth) return auth.response;
  const { admin, patientId: userId } = auth;

  let appointmentId = "";
  try {
    appointmentId = String(((await req.json()) as { appointmentId?: unknown }).appointmentId ?? "");
  } catch {
    return fail(400, "bad_request", "Petición inválida.");
  }
  if (!UUID_RE.test(appointmentId)) return fail(403, "not_allowed", "No tienes acceso a esta videollamada.");

  const { data: acceso, error } = await admin.rpc("videollamada_acceso", { p_appointment: appointmentId, p_user: userId });
  if (error) {
    console.error("Videollamada: error comprobando el acceso", error.code);
    return fail(500, "db", NO_PREPARADA);
  }
  if (acceso === "fuera_de_horario") {
    return fail(403, "fuera_de_horario", "Disponible 10 minutos antes de tu sesión.");
  }
  if (acceso !== "psicologa" && acceso !== "paciente") {
    return fail(403, "not_allowed", "No tienes acceso a esta videollamada.");
  }

  const ice = await generarIceServers();
  if (!ice.ok) {
    return ice.reason === "not_configured"
      ? fail(500, "not_configured", `${NO_PREPARADA} (Falta configurar el relé en Vercel.)`)
      : fail(502, "turn_error", NO_PREPARADA);
  }

  // Nombre del otro participante, para los mensajes de espera.
  const { data: appt } = await admin.from("appointments").select("patient_id").eq("id", appointmentId).maybeSingle();
  const { data: patient } = appt
    ? await admin.from("profiles").select("full_name, email, psychologist_id").eq("id", appt.patient_id).maybeSingle()
    : { data: null };
  let otherName = "";
  if (acceso === "psicologa") {
    otherName = patient?.full_name || patient?.email || "";
    const { error: startError } = await admin.rpc("videollamada_iniciar", { p_appointment: appointmentId, p_user: userId });
    if (startError) {
      console.error("Videollamada: no se pudo registrar el inicio", startError.code);
      return fail(500, "db", NO_PREPARADA);
    }
  } else if (patient?.psychologist_id) {
    const { data: psy } = await admin.from("profiles").select("full_name").eq("id", patient.psychologist_id).maybeSingle();
    otherName = psy?.full_name || "";
  }

  return new Response(
    JSON.stringify({
      success: true,
      role: acceso,
      otherName,
      iceServers: ice.iceServers,
      ttl: TURN_TTL_SECONDS,
      // ?forzar_rele=1 solo funciona fuera de producción (Preview y local).
      relayDebugAllowed: env("VERCEL_ENV") !== "production",
    }),
    // Credenciales temporales: que nadie las guarde en caché.
    { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }
  );
}
