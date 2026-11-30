// Función serverless de Vercel (Edge): uno de los dos cuelga la videollamada.
//
//   POST /api/videollamada/finalizar   Authorization: Bearer <token de sesión>
//   { "appointmentId": "uuid" }
//
// Marca como terminada la llamada abierta de la cita (tabla videollamadas).
// Solo la psicóloga o el paciente de la cita (función videollamada_finalizar).
import { authenticate, json } from "../../server/booking";

export const config = { runtime: "edge" };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req: Request): Promise<Response> {
  const auth = await authenticate(req);
  if ("response" in auth) return auth.response;

  let appointmentId = "";
  try {
    appointmentId = String(((await req.json()) as { appointmentId?: unknown }).appointmentId ?? "");
  } catch {
    return json({ success: false, message: "Petición inválida." }, 400);
  }
  if (!UUID_RE.test(appointmentId)) return json({ success: false, code: "not_allowed", message: "No autorizado." }, 403);

  const { error } = await auth.admin.rpc("videollamada_finalizar", { p_appointment: appointmentId, p_user: auth.patientId });
  if (error) {
    if (error.message.includes("NOT_ALLOWED")) return json({ success: false, code: "not_allowed", message: "No autorizado." }, 403);
    console.error("Videollamada: no se pudo registrar el final", error.code);
    return json({ success: false, message: "No se pudo registrar el final de la llamada." }, 500);
  }
  return json({ success: true });
}
