// Contenido para Instagram: llamada a Claude para redactar una publicación.
// Misma forma de llamar que los highlights de sesión (server/anthropic.ts, con
// fetch y ANTHROPIC_API_KEY). Aquí no viaja ningún dato de pacientes.
//
// Modelo: Sonnet 5.5, configurable con CONTENIDO_MODELO. El prompt de sistema
// es el del anexo A de la especificación, literal (prompt-sistema.md).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createMessage } from "../anthropic.js";
import type { LlamadaClaude } from "./generar.js";

export const MODELO_POR_DEFECTO = "claude-sonnet-5-5";

let promptSistema: string | null = null;
export function leerPromptSistema(): string {
  promptSistema ??= readFileSync(join(process.cwd(), "server", "contenido", "prompt-sistema.md"), "utf8").trim();
  return promptSistema;
}

export function crearLlamadaClaude(): LlamadaClaude {
  return async (mensajeUsuario) => {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return { ok: false, error: "La generación con IA no está configurada (falta ANTHROPIC_API_KEY en Vercel)." };
    const r = await createMessage(apiKey, {
      model: process.env.CONTENIDO_MODELO || MODELO_POR_DEFECTO,
      max_tokens: 4000,
      // Instrucciones largas y fijas: en caché para que repetir cueste menos.
      system: [{ type: "text", text: leerPromptSistema(), cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: mensajeUsuario }],
    }, { timeoutMs: 90_000 });
    if (r.ok === false) {
      console.error("Contenido: fallo de la API de Anthropic", r.status, r.errorType ?? "");
      if (r.status === 401 || r.status === 403) return { ok: false, error: "La clave de Anthropic no es válida. Revísala en Vercel." };
      if (r.status === 404) return { ok: false, error: "El modelo configurado para el contenido no existe (revisa CONTENIDO_MODELO)." };
      if (r.status === 429) return { ok: false, error: "Demasiadas peticiones a la IA. Espera un minuto y vuelve a probar." };
      return { ok: false, error: "La IA no ha respondido. Inténtalo de nuevo en un momento." };
    }
    if (r.message.stop_reason === "refusal") return { ok: false, error: "La IA ha declinado escribir este tema. Prueba con «Cambiar de tema»." };
    return { ok: true, texto: r.message.content.map((b) => (b.type === "text" ? b.text ?? "" : "")).join("") };
  };
}
