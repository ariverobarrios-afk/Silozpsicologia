// Función serverless de Vercel (Edge): «¿Has olvidado tu contraseña?».
//
// Las cuentas de gestión entran con un usuario que no es un buzón real
// (alberto@admin.com…), así que el enlace se envía a su email de avisos
// (profiles.notification_email) con Resend. El resto de cuentas siguen como
// siempre: el email lo manda Supabase a su propio correo.
//
// Responde siempre lo mismo, exista o no la cuenta, para no revelar quién es
// paciente.

import { createClient } from "@supabase/supabase-js";
import { SUPABASE_PUBLIC_URL } from "../shared/supabasePublic";
import { appUrl, json } from "../server/booking";
import { emailSencillo, enviarEmail, env } from "../server/email";

export const config = { runtime: "edge" };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") return json({ ok: false }, 405);
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceKey) return json({ ok: false, fallback: true }, 500);

  let email = "";
  try {
    email = String(((await req.json()) as { email?: string }).email ?? "").trim().toLowerCase();
  } catch {
    return json({ ok: false }, 400);
  }
  if (!EMAIL_RE.test(email)) return json({ ok: true });

  const admin = createClient(env("SUPABASE_URL") || SUPABASE_PUBLIC_URL, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const redirectTo = `${appUrl(req)}/acceso/nueva-contrasena`;

  const { data: profile } = await admin
    .from("profiles")
    .select("notification_email, active")
    .ilike("email", email)
    .maybeSingle();

  if (profile?.notification_email) {
    if (!profile.active) return json({ ok: true });
    const { data, error } = await admin.auth.admin.generateLink({
      type: "recovery",
      email,
      options: { redirectTo },
    });
    if (error || !data?.properties?.action_link) {
      console.error("No se pudo generar el enlace de recuperación:", error?.message);
      return json({ ok: true });
    }
    const { html, texto } = emailSencillo({
      titulo: "Nueva contraseña",
      filas: [["Usuario", email]],
      parrafos: [
        "Has pedido crear una nueva contraseña para tu cuenta de Siloz Psicología.",
        "Si no has sido tú, ignora este correo: tu contraseña no cambia.",
      ],
      enlace: { texto: "Crear nueva contraseña", url: data.properties.action_link },
    });
    await enviarEmail({ para: profile.notification_email, asunto: "Siloz · Nueva contraseña", html, texto });
    return json({ ok: true });
  }

  // Cuenta normal: el email lo envía Supabase al propio correo.
  await admin.auth.resetPasswordForEmail(email, { redirectTo });
  return json({ ok: true });
}
