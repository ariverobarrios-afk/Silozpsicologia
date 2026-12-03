// Función serverless de Vercel (Edge): huecos libres para la primera sesión de
// un lead que acaba de rellenar el formulario. Ver docs/leads-reserva.md.
//
//   GET /api/lead-slots?t=<token>
//   200 { success, name, booked: null | {startsAt, endsAt}, priceCents, whatsapp, slots: [{startsAt, endsAt}] }
//   404 si el token no existe.
// Los huecos los calcula lead_free_slots(): horario de lead_booking_settings,
// sin días de Psicolink y sin chocar con citas ni eventos de la agenda.
import { json } from "../server/booking";
import { env } from "../server/email";
import { adminClient, isLeadToken, whatsappConsulta } from "../server/leads";

export const config = { runtime: "edge" };

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "GET") return json({ success: false, message: "Método no permitido" }, 405);
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceKey) return json({ success: false, message: "La reserva aún no está configurada." }, 500);
  const token = new URL(req.url).searchParams.get("t");
  if (!isLeadToken(token)) return json({ success: false, code: "not_found", message: "Enlace no válido." }, 404);

  const admin = adminClient(serviceKey);
  const { data: lead } = await admin.from("leads").select("name, appointment_id").eq("token", token).maybeSingle();
  if (!lead) return json({ success: false, code: "not_found", message: "Enlace no válido." }, 404);

  const [{ data: cfg }, appt] = await Promise.all([
    admin.from("lead_booking_settings").select("price_cents").eq("id", 1).maybeSingle(),
    lead.appointment_id
      ? admin.from("appointments").select("starts_at, duration_minutes, status").eq("id", lead.appointment_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const base = {
    success: true,
    name: String(lead.name || "").split(/\s+/)[0],
    priceCents: cfg?.price_cents ?? 2500,
    whatsapp: whatsappConsulta(),
  };
  if (appt.data && appt.data.status !== "cancelada") {
    const end = new Date(new Date(appt.data.starts_at).getTime() + appt.data.duration_minutes * 60_000).toISOString();
    return json({ ...base, booked: { startsAt: appt.data.starts_at, endsAt: end }, slots: [] });
  }

  const { data: slots, error } = await admin.rpc("lead_free_slots");
  if (error) {
    console.error("lead_free_slots:", error.message);
    return json({ success: false, message: "No se pudieron cargar los huecos." }, 502);
  }
  return json({
    ...base,
    booked: null,
    slots: ((slots ?? []) as Array<{ starts_at: string; ends_at: string }>).map((s) => ({
      startsAt: new Date(s.starts_at).toISOString(),
      endsAt: new Date(s.ends_at).toISOString(),
    })),
  });
}
