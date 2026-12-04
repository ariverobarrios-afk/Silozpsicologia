export interface ContactPayload {
  name: string;
  email: string;
  phone?: string;
  message: string;
  sessionType?: string;
  whatToWork?: string;
  previousTherapy?: string;
  wantsProcess?: string;
  formLocation?: string;
  // Honeypot anti-spam (campo oculto). Si viene relleno, es un bot.
  website?: string;
}

/**
 * Envía el formulario de contacto a la función serverless `/api/contact`,
 * que guarda el lead y lo apunta en la hoja de Google. Devuelve el token de
 * la página /reservar/<token>, donde elige hueco para la primera sesión (null
 * si el lead no se pudo guardar: entonces se avisó por email a la consulta).
 */
export async function sendContact(data: ContactPayload): Promise<string | null> {
  const response = await fetch("/api/contact", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(data),
  });

  let result: { success?: boolean; message?: string; token?: string } = {};
  try {
    result = await response.json();
  } catch {
    // Respuesta no-JSON (p. ej. error de plataforma): tratamos por el status.
  }

  if (!response.ok || !result.success) {
    throw new Error(result.message || "No se pudo enviar el mensaje");
  }
  return typeof result.token === "string" ? result.token : null;
}
