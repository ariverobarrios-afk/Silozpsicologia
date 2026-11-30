// Contenido para Instagram: la publicación que llega (JSON del prompt de
// sistema v2) y su validación. Solo los campos que usan las plantillas; el
// resto (pie de foto, hashtags, notas) se ignora aquí.

export type Publicacion =
  | { formato: "carrusel"; diapositivas: Array<{ texto: string }> }
  | { formato: "foto"; titular: string; subtitulo?: string; foto_url: string }
  | { formato: "reel"; titulo_portada: string };

export const DIAPOSITIVAS_MIN = 5;
export const DIAPOSITIVAS_MAX = 8;

// Error de la publicación (datos que faltan o texto que no cabe). El mensaje
// es para personas, en español.
export class ErrorPublicacion extends Error {
  readonly codigo: "invalida" | "no_cabe" | "foto";
  constructor(codigo: "invalida" | "no_cabe" | "foto", mensaje: string) {
    super(mensaje);
    this.name = "ErrorPublicacion";
    this.codigo = codigo;
  }
}

const texto = (v: unknown) => (typeof v === "string" ? v.trim() : "");

// Comprueba la forma y devuelve solo lo que usan las plantillas.
export function validarPublicacion(entrada: unknown): Publicacion {
  const p = (entrada ?? {}) as Record<string, unknown>;
  switch (p.formato) {
    case "carrusel": {
      if (!Array.isArray(p.diapositivas)) throw new ErrorPublicacion("invalida", "El carrusel no trae diapositivas.");
      const diapositivas = p.diapositivas.map((d) => ({ texto: texto((d as { texto?: unknown })?.texto) }));
      if (diapositivas.length < DIAPOSITIVAS_MIN || diapositivas.length > DIAPOSITIVAS_MAX) {
        throw new ErrorPublicacion(
          "invalida",
          `El carrusel tiene ${diapositivas.length} diapositivas; tienen que ser entre ${DIAPOSITIVAS_MIN} y ${DIAPOSITIVAS_MAX}.`
        );
      }
      const vacia = diapositivas.findIndex((d) => !d.texto);
      if (vacia >= 0) throw new ErrorPublicacion("invalida", `La diapositiva ${vacia + 1} no tiene texto.`);
      return { formato: "carrusel", diapositivas };
    }
    case "foto": {
      const titular = texto(p.titular);
      const foto_url = texto(p.foto_url);
      if (!titular) throw new ErrorPublicacion("invalida", "La publicación de foto no tiene titular.");
      if (!/^https:\/\//.test(foto_url)) throw new ErrorPublicacion("invalida", "La publicación de foto no tiene una foto_url válida (https).");
      return { formato: "foto", titular, subtitulo: texto(p.subtitulo), foto_url };
    }
    case "reel": {
      const titulo_portada = texto(p.titulo_portada);
      if (!titulo_portada) throw new ErrorPublicacion("invalida", "El reel no tiene título de portada.");
      return { formato: "reel", titulo_portada };
    }
    default:
      throw new ErrorPublicacion("invalida", `Formato desconocido: ${String(p.formato)}. Tiene que ser carrusel, foto o reel.`);
  }
}
