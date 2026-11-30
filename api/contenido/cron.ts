// Función serverless de Vercel (Node.js): tareas programadas del contenido de
// Instagram. Ver docs/contenido-publicacion.md («Tareas programadas»).
//
//   GET /api/contenido/cron?tarea=generar     viernes por la mañana
//   GET /api/contenido/cron?tarea=publicar    cada día a las 18, 19 y 20 UTC
//
// Las llama Vercel (vercel.json → crons, solo en producción) con la cabecera
// «Authorization: Bearer <CRON_SECRET>». Sin esa cabecera, o si CRON_SECRET no
// está definida, se responde 401 y no se hace nada.
import { timingSafeEqual } from "node:crypto";
import { crearLlamadaClaude } from "../../server/contenido/claude.js";
import { leerAjustes, registrar } from "../../server/contenido/datos.js";
import { avisarGeneracion, generarSemana } from "../../server/contenido/generar.js";
import { tareaDiaria } from "../../server/contenido/publicar.js";
import { crearAdmin, instagramDelEntorno } from "../../server/contenido/servicio.js";
import { json } from "../../server/contenido/sesion.js";

export const config = { runtime: "nodejs" };

function autorizada(req: Request): boolean {
  const secreto = process.env.CRON_SECRET;
  if (!secreto) return false;
  const recibido = Buffer.from(req.headers.get("authorization") ?? "");
  const esperado = Buffer.from(`Bearer ${secreto}`);
  return recibido.length === esperado.length && timingSafeEqual(recibido, esperado);
}

async function handler(req: Request): Promise<Response> {
  if (req.method !== "GET") return json({ success: false, message: "Método no permitido" }, 405);
  if (!autorizada(req)) return json({ success: false, message: "No autorizado" }, 401);
  const admin = crearAdmin();
  if (!admin) return json({ success: false, message: "Falta SUPABASE_SERVICE_ROLE_KEY." }, 500);

  const tarea = new URL(req.url).searchParams.get("tarea");
  try {
    if (tarea === "generar") {
      const ajustes = await leerAjustes(admin);
      if (!ajustes.generacion_activa) return json({ success: true, tarea, resultado: "generación desactivada" });
      const resumen = await generarSemana({ admin, claude: crearLlamadaClaude() });
      await avisarGeneracion(admin, resumen);
      console.log("Contenido: generación semanal", JSON.stringify({ creadas: resumen.creadas.length, saltadas: resumen.saltadas.length }));
      return json({ success: true, tarea, creadas: resumen.creadas.length, saltadas: resumen.saltadas.length });
    }
    if (tarea === "publicar") {
      const resumen = await tareaDiaria({ admin, ig: instagramDelEntorno(), entorno: process.env.VERCEL_ENV });
      console.log("Contenido: tarea diaria", JSON.stringify(resumen));
      return json({ success: true, tarea, ...resumen });
    }
    return json({ success: false, message: "Tarea desconocida." }, 400);
  } catch (e) {
    console.error("Contenido: fallo en la tarea programada", tarea, (e as Error)?.message);
    await registrar(admin, null, "error", "sistema", { fase: `tarea ${tarea}`, mensaje: "Fallo inesperado en la tarea programada." });
    return json({ success: false, message: "Fallo en la tarea programada." }, 500);
  }
}

export default { fetch: handler };
