// Función serverless de Vercel (Edge) que recibe el formulario de contacto.
// Ver docs/leads-reserva.md.
//
// Con cada envío:
//   1. Guarda el lead en Supabase (tabla leads), reserve o no.
//   2. Lo apunta en la hoja de Google («Reservó sesión: No»).
//   3. Devuelve el token para que el lead elija hueco en /reservar/<token>.
// El aviso por email a la consulta NO sale aquí: sale al reservar o, si no
// reserva, a los 15 minutos (server/leads.ts), y así ya dice si ha reservado.
// Si no se pudiera guardar el lead, se avisa por email al momento como antes.
//
// Variables de entorno (Vercel → Settings → Environment Variables):
//   RESEND_API_KEY            (obligatoria)  Clave de API de Resend.
//   SUPABASE_SERVICE_ROLE_KEY (obligatoria)  Para guardar el lead.
//   CONTACT_TO_EMAIL          (opcional)     Dónde llegan los avisos de leads.
//   CONTACT_FROM_EMAIL        (opcional)     Remitente de esos avisos.
//   SHEETS_WEBHOOK_URL / SHEETS_WEBHOOK_SECRET (opcionales) Hoja de Google.
import { createClient } from "@supabase/supabase-js";
import { SUPABASE_PUBLIC_URL } from "../shared/supabasePublic";
import { appUrl, json } from "../server/booking";
import { enviarEmail, env } from "../server/email";
import { emailAvisoLead, hojaNuevoLead, LEAD_COLUMNS, type Lead } from "../server/leads";

export const config = { runtime: "edge" };

interface ContactPayload {
  name?: string;
  email?: string;
  phone?: string;
  message?: string;
  sessionType?: string;
  whatToWork?: string;
  previousTherapy?: string;
  wantsProcess?: string;
  formLocation?: string;
  // Honeypot anti-spam: campo oculto que un humano nunca rellena.
  website?: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clip = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return json({ success: false, message: "Método no permitido" }, 405);
  }

  let data: ContactPayload;
  try {
    data = (await req.json()) as ContactPayload;
  } catch {
    return json({ success: false, message: "Petición inválida" }, 400);
  }

  // Trampa anti-spam: si el campo oculto viene relleno, es un bot.
  // Respondemos "ok" para no darle pistas, pero no guardamos nada.
  if (data.website && data.website.trim() !== "") {
    return json({ success: true });
  }

  const lead = {
    name: clip(data.name, 200),
    email: clip(data.email, 200).toLowerCase(),
    phone: clip(data.phone, 50) || null,
    message: clip(data.message, 5000) || null,
    session_type: clip(data.sessionType, 50) || null,
    what_to_work: clip(data.whatToWork, 500) || null,
    previous_therapy: clip(data.previousTherapy, 20) || null,
    wants_process: clip(data.wantsProcess, 20) || null,
    form_location: clip(data.formLocation, 30) || null,
  };
  if (!lead.name || !lead.email || !lead.message) {
    return json({ success: false, message: "Faltan campos obligatorios" }, 400);
  }
  if (!EMAIL_RE.test(lead.email)) {
    return json({ success: false, message: "El email no es válido." }, 400);
  }

  // 1) Guardar el lead.
  let saved: (Lead & { token: string }) | null = null;
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  if (serviceKey) {
    const admin = createClient(env("SUPABASE_URL") || SUPABASE_PUBLIC_URL, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: row, error } = await admin.from("leads").insert(lead).select(`token, ${LEAD_COLUMNS}`).single();
    if (error) console.error("No se pudo guardar el lead:", error.message);
    else saved = row as Lead & { token: string };
  } else {
    console.error("Lead sin guardar: falta SUPABASE_SERVICE_ROLE_KEY");
  }

  if (saved) {
    // 2) Hoja de Google. 3) Token para elegir hueco.
    await hojaNuevoLead(saved);
    return json({ success: true, token: saved.token });
  }

  // Plan B: sin base de datos, avisar ya por email (como antes) y a la hoja.
  const fallback: Lead = {
    id: "",
    created_at: new Date().toISOString(),
    ...lead,
    appointment_id: null,
    booked_at: null,
    notified_at: null,
    notified_status: null,
  };
  const r = await enviarEmail(emailAvisoLead(fallback, "sin_reserva", appUrl(req)));
  await hojaNuevoLead(fallback);
  if (!r.ok) {
    return json({ success: false, message: "No se pudo enviar el mensaje." }, 502);
  }
  return json({ success: true });
}
