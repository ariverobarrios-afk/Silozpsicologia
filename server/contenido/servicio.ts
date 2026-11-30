// Contenido para Instagram: cliente de Supabase con la clave de servicio para
// las tareas programadas (no hay sesión de usuaria).
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { SUPABASE_PUBLIC_URL } from "../../shared/supabasePublic.js";
import { crearClienteInstagram, type ClienteInstagram } from "./instagram.js";

export function crearAdmin(): SupabaseClient | null {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceKey) return null;
  return createClient(
    process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || SUPABASE_PUBLIC_URL,
    serviceKey,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );
}

export function instagramDelEntorno(): ClienteInstagram {
  return crearClienteInstagram({
    token: process.env.INSTAGRAM_ACCESS_TOKEN,
    cuentaId: process.env.INSTAGRAM_ACCOUNT_ID,
    entorno: process.env.VERCEL_ENV,
  });
}
