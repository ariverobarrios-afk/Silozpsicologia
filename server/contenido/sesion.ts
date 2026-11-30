// Contenido para Instagram: comprobación de sesión de la ruta de
// previsualización. Es la misma que server/booking.ts → authenticate (token
// de sesión de Supabase validado con la clave service_role, solo POST), más el
// rol de administración como en api/session-highlights.ts.
//
// Va aparte porque la ruta usa el runtime Node.js de Vercel, que carga los
// archivos como módulos ES sin empaquetar y exige extensiones en las
// importaciones; server/booking.ts (pensado para Edge) no las lleva.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { SUPABASE_PUBLIC_URL } from "../../shared/supabasePublic.js";

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

const env = (key: string) => process.env[key];

export type Admin = { admin: SupabaseClient; userId: string } | { response: Response };

export async function autenticarAdmin(req: Request): Promise<Admin> {
  if (req.method !== "POST") {
    return { response: json({ success: false, message: "Método no permitido" }, 405) };
  }
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceKey) {
    return {
      response: json(
        { success: false, message: "El área privada aún no está configurada (falta SUPABASE_SERVICE_ROLE_KEY)." },
        500
      ),
    };
  }
  const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return { response: json({ success: false, message: "No autorizado" }, 401) };

  const admin = createClient(
    env("SUPABASE_URL") || env("VITE_SUPABASE_URL") || env("NEXT_PUBLIC_SUPABASE_URL") || SUPABASE_PUBLIC_URL,
    serviceKey,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) {
    return { response: json({ success: false, message: "Sesión no válida" }, 401) };
  }
  const { data: perfil } = await admin.from("profiles").select("role, active").eq("id", data.user.id).maybeSingle();
  if (perfil?.role !== "admin" || !perfil.active) {
    return { response: json({ success: false, code: "not_allowed", message: "No autorizado." }, 403) };
  }
  return { admin, userId: data.user.id };
}
