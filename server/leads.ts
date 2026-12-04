// Leads del formulario de la web y reserva de la primera sesión.
// Ver docs/leads-reserva.md.
//
//   1. api/contact.ts guarda el lead (tabla leads), lo apunta en la hoja de
//      Google («Reservó sesión: No») y devuelve el token de /reservar/<token>.
//   2. En /reservar el lead ve los huecos libres de Silvia (api/lead-slots.ts)
//      y reserva uno (api/lead-book.ts → book_lead()).
//   3. El aviso a la consulta sale una sola vez y ya dice si ha reservado:
//        · al reservar, en ese momento;
//        · si no reserva, en la revisión de cada 15 min (api/reminders.ts),
//          cuando han pasado LEAD_GRACE_MINUTES desde el envío.
//      Si reserva después del aviso «sin reserva», llega otro aviso.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { SUPABASE_PUBLIC_URL } from "../shared/supabasePublic";
import { capitalize, madridLongDay, madridTime } from "../shared/madrid";
import { whatsappLinks } from "../shared/whatsapp";
import { emailSencillo, enviarEmail, env, type EmailInput } from "./email";

export const LEAD_GRACE_MINUTES = 15;
export const WHATSAPP_CONSULTA = "+34 620 450 696";
export const EMAIL_CONSULTA = "silozpsicologia@gmail.com";
const TOKEN_RE = /^[0-9a-f]{64}$/;

export const isLeadToken = (t: unknown): t is string => typeof t === "string" && TOKEN_RE.test(t);

export interface Lead {
  id: string;
  token?: string;
  created_at: string;
  name: string;
  email: string;
  phone: string | null;
  session_type: string | null;
  what_to_work: string | null;
  previous_therapy: string | null;
  wants_process: string | null;
  message: string | null;
  form_location: string | null;
  appointment_id: string | null;
  booked_at: string | null;
  notified_at: string | null;
  notified_status: "reservada" | "sin_reserva" | null;
}

export interface LeadBooking {
  starts_at: string;
  ends_at: string;
  duration_minutes: number;
  price_cents: number;
  iban: string | null;
  appointment_id?: string;
}

// A dónde llegan los avisos de leads (el mismo buzón que antes).
export function adminClient(serviceKey: string): SupabaseClient {
  return createClient(env("SUPABASE_URL") || SUPABASE_PUBLIC_URL, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export const avisosPara = () => env("CONTACT_TO_EMAIL") || "a.riverobarrios@gmail.com";
export const whatsappConsulta = () => env("LEAD_WHATSAPP") || WHATSAPP_CONSULTA;

export function euros(cents: number): string {
  return `${(cents / 100).toLocaleString("es-ES", { minimumFractionDigits: cents % 100 ? 2 : 0 })} €`;
}

// «ES12 3456 …» en grupos de 4 para que se lea bien.
export function formatIban(iban: string): string {
  return iban.replace(/\s+/g, "").toUpperCase().replace(/(.{4})(?=.)/g, "$1 ");
}

// «Martes 9 de diciembre a las 17:00»
export function cuandoLargo(iso: string): string {
  return `${capitalize(madridLongDay(iso, true))} a las ${madridTime(iso)}`;
}

const na = "No indicado";
function filasLead(l: Lead): Array<[string, string]> {
  return [
    ["Nombre completo", l.name || na],
    ["Teléfono", l.phone || na],
    ["Email", l.email || na],
    ["Tipo de sesión", l.session_type || na],
    ["¿Qué quiere trabajar?", l.what_to_work || na],
    ["Terapia previa", l.previous_therapy || na],
    ["¿Busca proceso terapéutico?", l.wants_process || na],
  ];
}

// Aviso a la consulta. Una de tres situaciones:
//   · «reservada»: el lead ha reservado (primer aviso).
//   · «sin_reserva»: ha rellenado el formulario y no ha reservado: hay que llamar.
//   · «reservada_tarde»: ya se avisó «sin reserva» y luego ha reservado.
export function emailAvisoLead(
  l: Lead,
  estado: "reservada" | "sin_reserva" | "reservada_tarde",
  baseUrl: string,
  booking?: { starts_at: string; appointment_id?: string } | null
): EmailInput {
  const contacto = l.phone || l.email;
  const cita = booking ? cuandoLargo(booking.starts_at) : "";
  const asunto =
    estado === "sin_reserva"
      ? `⚠️ Nuevo lead SIN reserva — llamar: ${l.name} — ${contacto}`
      : estado === "reservada"
        ? `✅ Nuevo lead CON reserva (${cita}): ${l.name} — ${contacto}`
        : `✅ ${l.name} ya ha reservado su primera sesión (${cita})`;
  const titulo =
    estado === "sin_reserva"
      ? "⚠️ Nuevo lead desde la web — NO ha reservado sesión"
      : estado === "reservada"
        ? "✅ Nuevo lead desde la web — HA RESERVADO sesión"
        : "✅ Un lead que no había reservado ya tiene sesión";
  const estadoFila: [string, string] = [
    "¿Ha reservado sesión?",
    booking ? `Sí: ${cita} (primera sesión, pendiente de pago)` : "No",
  ];
  const parrafos =
    estado === "sin_reserva"
      ? [
          "Ha rellenado el formulario pero no ha reservado sesión. Conviene llamarle o escribirle por WhatsApp cuanto antes.",
        ]
      : [
          "La cita ya está en la agenda como primera sesión. Le ha llegado un email con el número de cuenta para hacer la transferencia y el WhatsApp de la consulta.",
        ];
  const { html, texto } = emailSencillo({
    titulo,
    filas: [estadoFila, ...filasLead(l), ["Recibido", cuandoLargo(l.created_at)]],
    parrafos: [...parrafos, ...(l.message ? [`Mensaje:\n${l.message}`] : [])],
    enlace: booking?.appointment_id
      ? { texto: "Ver la cita en la agenda", url: `${baseUrl}/panel#cita/${booking.appointment_id}` }
      : undefined,
  });
  return {
    para: avisosPara(),
    asunto,
    html,
    texto,
    responderA: l.email || undefined,
    de: env("CONTACT_FROM_EMAIL") || undefined,
  };
}

// Confirmación al lead: día y hora, precio, cuenta para la transferencia y WhatsApp.
export function emailConfirmacionLead(l: Pick<Lead, "name" | "email">, b: LeadBooking, titular?: string | null): EmailInput {
  const nombre = (l.name || "").trim().split(/\s+/)[0] || "";
  const wa = whatsappConsulta();
  const waLink = whatsappLinks(wa)?.web;
  const filas: Array<[string, string]> = [
    ["Sesión", "Primera sesión (valoración), online por videollamada"],
    ["Fecha", capitalize(madridLongDay(b.starts_at, true))],
    ["Hora", `${madridTime(b.starts_at)} – ${madridTime(b.ends_at)} (hora peninsular)`],
    ["Precio", euros(b.price_cents)],
  ];
  const pago: Array<[string, string]> = b.iban
    ? [
        ["Pago por transferencia", formatIban(b.iban)],
        ...(titular ? [["Titular", titular] as [string, string]] : []),
        ["Concepto", `Primera sesión ${l.name}`.slice(0, 60)],
      ]
    : [];
  const { html: htmlBase, texto } = emailSencillo({
    titulo: `${nombre ? `${nombre}, tu` : "Tu"} primera sesión está reservada`,
    filas: [...filas, ...pago],
    parrafos: [
      b.iban
        ? `Como todavía no tenemos pago con tarjeta en la web, puedes pagar los ${euros(b.price_cents)} por transferencia a la cuenta de arriba antes de la sesión.`
        : `El pago de ${euros(b.price_cents)} se hace antes de la sesión; te enviaremos los datos.`,
      "Antes de la sesión te enviaremos el enlace de la videollamada.",
      `Si tienes cualquier duda o necesitas cambiar la cita, escríbenos por WhatsApp al ${wa}.`,
    ],
    enlace: waLink ? { texto: "Escribir por WhatsApp", url: waLink } : undefined,
  });
  // Un aviso visible para que no se pierda el número de cuenta.
  const html = htmlBase.replace(
    "</table>",
    `</table><p style="font-size:13px;color:#666;margin:8px 0 0">Si ya has hecho la transferencia, puedes mandarnos el justificante por WhatsApp.</p>`
  );
  return {
    para: l.email,
    asunto: `Tu primera sesión en Siloz Psicología: ${cuandoLargo(b.starts_at)}`,
    html,
    texto: `${texto}\n\nSi ya has hecho la transferencia, puedes mandarnos el justificante por WhatsApp.`,
    responderA: EMAIL_CONSULTA,
  };
}

// ── Hoja de Google (Apps Script, ver docs/leads-reserva.md) ──────────────────
// Nunca lanza: la hoja es un registro de apoyo; lo importante ya está guardado.
async function postSheet(payload: Record<string, unknown>): Promise<void> {
  const url = env("SHEETS_WEBHOOK_URL");
  if (!url) return;
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: env("SHEETS_WEBHOOK_SECRET") || "", ...payload }),
    });
    if (!resp.ok) console.error("Hoja de leads: HTTP", resp.status);
  } catch (err) {
    console.error("Hoja de leads falló:", err);
  }
}

export function hojaNuevoLead(l: Omit<Lead, "appointment_id" | "booked_at" | "notified_at" | "notified_status"> | Lead) {
  return postSheet({
    action: "append",
    leadId: l.id,
    timestamp: l.created_at,
    name: l.name,
    phone: l.phone || "",
    email: l.email,
    sessionType: l.session_type || "",
    whatToWork: l.what_to_work || "",
    previousTherapy: l.previous_therapy || "",
    wantsProcess: l.wants_process || "",
    message: l.message || "",
    booked: "No",
    appointment: "",
  });
}

export function hojaReserva(leadId: string, startsAt: string) {
  return postSheet({ action: "update", leadId, booked: "Sí", appointment: cuandoLargo(startsAt) });
}

// ── Avisos pendientes (los llama la revisión de cada 15 min) ────────────────
export interface LeadNoticeSummary {
  sent: number;
  failed: number;
}

export const LEAD_COLUMNS =
  "id, created_at, name, email, phone, session_type, what_to_work, previous_therapy, wants_process, message, form_location, appointment_id, booked_at, notified_at, notified_status";

// Marca el aviso como enviado solo si nadie se ha adelantado (otra ejecución o
// la reserva). Devuelve true si este proceso «se queda» el envío.
async function claimNotice(
  admin: SupabaseClient,
  l: Lead,
  status: "reservada" | "sin_reserva"
): Promise<boolean> {
  let q = admin.from("leads").update({ notified_at: new Date().toISOString(), notified_status: status }).eq("id", l.id);
  q = l.notified_status ? q.eq("notified_status", l.notified_status) : q.is("notified_status", null);
  const { data, error } = await q.select("id");
  return !error && (data?.length ?? 0) === 1;
}

async function releaseNotice(admin: SupabaseClient, l: Lead) {
  await admin.from("leads").update({ notified_at: l.notified_at, notified_status: l.notified_status }).eq("id", l.id);
}

// Envía el aviso que toque a un lead. `booking` si se acaba de reservar.
export async function notifyLead(
  admin: SupabaseClient,
  l: Lead,
  baseUrl: string,
  booking?: LeadBooking | null
): Promise<"sent" | "failed" | "skipped"> {
  let estado: "reservada" | "sin_reserva" | "reservada_tarde";
  if (booking || l.appointment_id) estado = l.notified_status === "sin_reserva" ? "reservada_tarde" : "reservada";
  else estado = "sin_reserva";
  if (l.notified_status === "reservada") return "skipped";
  if (estado === "sin_reserva" && l.notified_status === "sin_reserva") return "skipped";

  let info: { starts_at: string; appointment_id?: string } | null = booking ?? null;
  if (!info && l.appointment_id) {
    const { data } = await admin.from("appointments").select("id, starts_at").eq("id", l.appointment_id).maybeSingle();
    if (data) info = { starts_at: data.starts_at, appointment_id: data.id };
  }
  if (!(await claimNotice(admin, l, estado === "sin_reserva" ? "sin_reserva" : "reservada"))) return "skipped";
  const r = await enviarEmail(emailAvisoLead(l, estado, baseUrl, info));
  if (r.ok) return "sent";
  await releaseNotice(admin, l);
  return "failed";
}

export async function avisosDeLeads(admin: SupabaseClient, now: Date, baseUrl: string): Promise<LeadNoticeSummary> {
  const result = { sent: 0, failed: 0 };
  const limite = new Date(now.getTime() - LEAD_GRACE_MINUTES * 60_000).toISOString();
  const desde = new Date(now.getTime() - 14 * 86_400_000).toISOString(); // no reavisar leads antiguos
  const { data, error } = await admin
    .from("leads")
    .select(LEAD_COLUMNS)
    .gte("created_at", desde)
    .or(`and(notified_status.is.null,created_at.lte.${limite}),and(notified_status.eq.sin_reserva,booked_at.not.is.null)`)
    .order("created_at")
    .limit(20);
  if (error) throw new Error(`leads: ${error.message}`);
  for (const l of (data ?? []) as Lead[]) {
    const r = await notifyLead(admin, l, baseUrl);
    if (r === "sent") result.sent++;
    else if (r === "failed") result.failed++;
  }
  return result;
}

