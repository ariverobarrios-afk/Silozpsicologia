// Función serverless de Vercel (Edge): un lead reserva su primera sesión.
// Ver docs/leads-reserva.md.
//
//   POST /api/lead-book  { token, startsAt }
//   200 { success, startsAt, endsAt }
//   409 slot_unavailable · already_booked · already_patient   404 not_found
// book_lead() lo hace todo en una transacción (crea la ficha del paciente y la
// cita de primera sesión). Después, ya guardado: email al lead con la cuenta
// para la transferencia y el WhatsApp, aviso a la consulta y hoja de Google.
import { appUrl, json } from "../server/booking";
import { enviarEmail, env } from "../server/email";
import {
  adminClient,
  emailConfirmacionLead,
  hojaReserva,
  isLeadToken,
  LEAD_COLUMNS,
  notifyLead,
  whatsappConsulta,
  type Lead,
  type LeadBooking,
} from "../server/leads";

export const config = { runtime: "edge" };

const ERRORS: Record<string, [number, string, string]> = {
  SLOT_UNAVAILABLE: [409, "slot_unavailable", "Esa hora ya no está libre. Elige otra, por favor."],
  LEAD_ALREADY_BOOKED: [409, "already_booked", "Ya tienes tu primera sesión reservada."],
  ALREADY_PATIENT: [409, "already_patient", "Ya tienes una ficha con nosotros. Escríbenos por WhatsApp y te damos cita."],
  LEAD_NOT_FOUND: [404, "not_found", "Enlace no válido."],
};

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") return json({ success: false, message: "Método no permitido" }, 405);
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceKey) return json({ success: false, message: "La reserva aún no está configurada." }, 500);

  let body: { token?: unknown; startsAt?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    // se rechaza abajo
  }
  const startsAt = typeof body.startsAt === "string" ? new Date(body.startsAt) : null;
  if (!isLeadToken(body.token)) return json({ success: false, code: "not_found", message: "Enlace no válido." }, 404);
  if (!startsAt || Number.isNaN(startsAt.getTime())) {
    return json({ success: false, code: "bad_request", message: "Hora no válida." }, 400);
  }

  const admin = adminClient(serviceKey);
  const { data, error } = await admin.rpc("book_lead", { p_token: body.token, p_starts_at: startsAt.toISOString() });
  if (error) {
    const known = Object.keys(ERRORS).find((k) => error.message.includes(k));
    if (known) {
      const [status, code, message] = ERRORS[known];
      return json({ success: false, code, message: code === "already_patient" ? `${message} (${whatsappConsulta()})` : message }, status);
    }
    console.error("book_lead:", error.message);
    return json({ success: false, code: "error", message: "No se pudo reservar. Inténtalo de nuevo." }, 502);
  }

  const booking = data as LeadBooking & { lead_id: string; appointment_id: string };
  const [{ data: lead }, { data: consent }] = await Promise.all([
    admin.from("leads").select(LEAD_COLUMNS).eq("id", booking.lead_id).single(),
    admin.from("consent_settings").select("responsable_nombre").eq("id", 1).maybeSingle(),
  ]);

  // Ya está guardado: los envíos no deshacen la reserva si fallan.
  if (lead) {
    await Promise.all([
      enviarEmail(emailConfirmacionLead(lead as Lead, booking, consent?.responsable_nombre)),
      notifyLead(admin, lead as Lead, appUrl(req), booking),
      hojaReserva(booking.lead_id, booking.starts_at),
    ]);
  }
  return json({ success: true, startsAt: booking.starts_at, endsAt: booking.ends_at });
}
