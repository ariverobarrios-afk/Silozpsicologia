import { useState } from "react";
import { ArrowLeft, Download, ExternalLink, ImageIcon, Upload } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/lib/supabase";
import { cn } from "@/lib/utils";
import { AreaLayout, RequireRole } from "./AreaLayout";

// Previsualización de las plantillas de contenido para Instagram
// (/panel/contenido), solo para administración. Renderiza en el servidor los
// ejemplos fijos (api/contenido/previsualizar.ts) y los muestra en fila.
// Ver docs/contenido-plantillas.md.

const EJEMPLOS: Array<{ id: string; nombre: string }> = [
  { id: "culpa-limite", nombre: "Culpa y límite (carrusel)" },
  { id: "autoexigencia", nombre: "Autoexigencia (carrusel)" },
  { id: "ventana-tolerancia", nombre: "Ventana de tolerancia (carrusel)" },
  { id: "descanso", nombre: "Descanso (foto)" },
  { id: "entenderlo-no-basta", nombre: "Entenderlo no basta (reel)" },
  { id: "texto-largo", nombre: "Texto largo (carrusel, ajuste)" },
];

interface Imagen {
  dataUri: string;
  ancho: number;
  alto: number;
  bytes: number;
  texto: { px: number; base: number };
}
type Resultado =
  | { estado: "ok"; titulo: string; imagenes: Imagen[]; urls?: string[]; aviso?: string }
  | { estado: "error"; titulo: string; mensaje: string };

async function previsualizar(payload: Record<string, unknown>): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; mensaje: string }> {
  try {
    const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
    const resp = await fetch("/api/contenido/previsualizar", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` },
      body: JSON.stringify(payload),
    });
    const body = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
    if (resp.ok && body.success) return { ok: true, data: body };
    return { ok: false, mensaje: String(body.message ?? `Error ${resp.status}`) };
  } catch {
    return { ok: false, mensaje: "No se ha podido contactar con el servidor." };
  }
}

function Contenido() {
  const [subir, setSubir] = useState(false);
  const [cargando, setCargando] = useState<string | null>(null);
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const [jsonPropio, setJsonPropio] = useState("");

  const lanzar = async (titulo: string, payload: Record<string, unknown>) => {
    setCargando(titulo);
    setResultado(null);
    const r = await previsualizar({ ...payload, subir });
    setCargando(null);
    if (!r.ok) return setResultado({ estado: "error", titulo, mensaje: r.mensaje });
    setResultado({
      estado: "ok",
      titulo,
      imagenes: r.data.imagenes as Imagen[],
      urls: r.data.urls as string[] | undefined,
      aviso: r.data.aviso as string | undefined,
    });
  };

  const probarPropio = () => {
    let publicacion: unknown;
    try {
      publicacion = JSON.parse(jsonPropio);
    } catch {
      return setResultado({ estado: "error", titulo: "JSON propio", mensaje: "El JSON no es válido." });
    }
    void lanzar("JSON propio", { publicacion });
  };

  return (
    <AreaLayout title="Contenido · previsualización">
      <div className="flex flex-col gap-6">
        <Button asChild variant="ghost" size="sm" className="-ml-3 -mt-2 self-start md:-mt-4">
          <Link href="/panel"><ArrowLeft className="size-4" /> Panel</Link>
        </Button>
        <p className="max-w-2xl text-muted-foreground">
          Plantillas de las publicaciones de Instagram con los ejemplos fijos. Las imágenes se generan en el servidor tal
          como se publicarían (JPEG, tamaño real). No se publica nada en Instagram.
        </p>

        <div className="flex flex-wrap gap-2">
          {EJEMPLOS.map((e) => (
            <Button key={e.id} variant="outline" className="rounded-full" disabled={Boolean(cargando)}
              onClick={() => void lanzar(e.nombre, { ejemplo: e.id })}>
              <ImageIcon className="size-4" /> {e.nombre}
            </Button>
          ))}
        </div>

        <div className="flex items-start gap-2">
          <Checkbox id="subir" checked={subir} onCheckedChange={(v) => setSubir(v === true)} className="mt-0.5" />
          <Label htmlFor="subir" className="flex flex-col items-start gap-0.5 font-normal">
            <span className="flex items-center gap-1.5 font-medium"><Upload className="size-4" /> Subir también a Storage</span>
            <span className="text-sm text-muted-foreground">
              Guarda las imágenes en el bucket público «contenido-instagram» y muestra sus direcciones públicas.
            </span>
          </Label>
        </div>

        <details className="max-w-2xl rounded-2xl border border-border p-4">
          <summary className="cursor-pointer font-medium">Probar con un JSON propio</summary>
          <div className="mt-3 flex flex-col gap-2">
            <Textarea rows={6} value={jsonPropio} onChange={(e) => setJsonPropio(e.target.value)}
              className="font-mono text-sm"
              placeholder='{"formato": "reel", "titulo_portada": "Entenderlo no basta para cambiarlo"}' />
            <Button variant="outline" className="self-start rounded-full" disabled={Boolean(cargando) || !jsonPropio.trim()} onClick={probarPropio}>
              Generar
            </Button>
          </div>
        </details>

        {cargando && (
          <p className="flex items-center gap-2 text-muted-foreground"><Spinner className="size-4" /> Generando «{cargando}»…</p>
        )}

        {resultado?.estado === "error" && (
          <div role="alert" className="max-w-2xl rounded-2xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
            <p className="font-medium">{resultado.titulo}: no se han generado las imágenes.</p>
            <p className="mt-1">{resultado.mensaje}</p>
          </div>
        )}

        {resultado?.estado === "ok" && (
          <section className="flex flex-col gap-3">
            <h2 className="font-serif text-2xl font-semibold">{resultado.titulo}</h2>
            {resultado.aviso && (
              <p className="max-w-2xl rounded-2xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">{resultado.aviso}</p>
            )}
            <div className="flex gap-4 overflow-x-auto pb-4">
              {resultado.imagenes.map((img, i) => {
                const reducido = img.texto.px < img.texto.base;
                return (
                  <figure key={i} className="flex w-64 shrink-0 flex-col gap-2 sm:w-80">
                    <a href={img.dataUri} download={`${i + 1}.jpg`} title="Descargar">
                      <img src={img.dataUri} alt={`Imagen ${i + 1}`} className="w-full rounded-lg border border-border" />
                    </a>
                    <figcaption className="text-xs text-muted-foreground">
                      {i + 1} · {img.ancho} × {img.alto} px · {(img.bytes / 1024).toFixed(0)} KB ·{" "}
                      <span className={cn(reducido && "font-medium text-amber-700")}>
                        letra {img.texto.px} px{reducido ? ` (reducida desde ${img.texto.base})` : ""}
                      </span>
                      <a href={img.dataUri} download={`${i + 1}.jpg`} className="ml-1 inline-flex items-center gap-0.5 text-primary">
                        <Download className="size-3" /> JPEG
                      </a>
                    </figcaption>
                  </figure>
                );
              })}
            </div>
            {resultado.urls && (
              <div className="max-w-3xl rounded-2xl border border-border p-4 text-sm">
                <p className="mb-2 font-medium">Subidas a Storage (direcciones públicas):</p>
                <ol className="flex list-decimal flex-col gap-1 pl-5">
                  {resultado.urls.map((u) => (
                    <li key={u} className="break-all">
                      <a href={u} target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-primary underline">
                        {u} <ExternalLink className="size-3 shrink-0" />
                      </a>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </section>
        )}
      </div>
    </AreaLayout>
  );
}

export default function ContenidoPrevisualizacion() {
  return (
    <RequireRole role="admin">
      <Contenido />
    </RequireRole>
  );
}
