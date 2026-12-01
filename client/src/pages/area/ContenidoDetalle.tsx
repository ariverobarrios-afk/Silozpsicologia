import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle, ArrowLeft, CalendarDays, Check, ExternalLink, ImageIcon, Pencil, RefreshCw, Send, Shuffle, Trash2, Upload, VideoOff,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import {
  CATEGORIA, ESTADO, FORMATO, HORA_PUBLICACION, api, comprobarVideo, fechaLarga, subirFoto, subirVideo,
  type ContenidoJson, type CreditoFoto, type Entrada, type Estado, type Foto, type Listado, type Publicacion,
} from "@/lib/contenido";
import { cn } from "@/lib/utils";

// Detalle de una publicación de la sección «Contenido»: imágenes, textos,
// avisos y todas las acciones (aprobar, editar, regenerar, cambiar de tema o
// de foto, subir el vídeo, cambiar la fecha, descartar y publicar ahora).

export const ESTADO_CLASE: Record<Estado, string> = {
  pendiente: "border-amber-300 bg-amber-50 text-amber-900",
  aprobada: "border-primary/30 bg-primary/10 text-primary",
  publicando: "border-primary/30 bg-primary/10 text-primary",
  publicada: "border-border bg-secondary text-secondary-foreground",
  simulada: "border-sky-300 bg-sky-50 text-sky-900",
  no_publicada: "border-destructive/30 bg-destructive/10 text-destructive",
  descartada: "border-border bg-muted text-muted-foreground",
  error: "border-destructive/30 bg-destructive/10 text-destructive",
};

// Descarga las imágenes de una publicación antes de enseñarlas, para que al
// cambiar la pantalla ya estén en la caché del navegador y se vean al momento.
// Nunca falla: si una no carga en 20 s, se sigue adelante.
function precargar(pub: Publicacion): Promise<void> {
  const version = encodeURIComponent(pub.updated_at);
  return Promise.all(pub.imagenes.map((url) => new Promise<void>((resolve) => {
    const img = new Image();
    const fin = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(fin, 20_000);
    img.onload = fin;
    img.onerror = fin;
    img.src = `${url}?v=${version}`;
  }))).then(() => undefined);
}

const EDITABLES: Estado[] = ["pendiente", "aprobada", "no_publicada", "error"];
const capitalizar = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Seccion({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{titulo}</h3>
      {children}
    </section>
  );
}

function Editor({ p, onGuardado, onCancelar }: { p: Publicacion; onGuardado: (p: Publicacion) => void; onCancelar: () => void }) {
  const c = p.contenido;
  const [diapositivas, setDiapositivas] = useState<string[]>((c.diapositivas ?? []).map((d) => d.texto));
  const [titular, setTitular] = useState(c.titular ?? "");
  const [subtitulo, setSubtitulo] = useState(c.subtitulo ?? "");
  const [portada, setPortada] = useState(c.titulo_portada ?? "");
  const [guion, setGuion] = useState({ gancho: c.guion?.gancho ?? "", desarrollo: c.guion?.desarrollo ?? "", cierre: c.guion?.cierre ?? "" });
  const [pie, setPie] = useState(c.pie_de_foto ?? "");
  const [hashtags, setHashtags] = useState((c.hashtags ?? []).join(" "));
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const guardar = async () => {
    setGuardando(true);
    setError(null);
    const cambios: Record<string, unknown> = { pie_de_foto: pie, hashtags: hashtags.split(/[\s,]+/).filter(Boolean) };
    if (p.formato === "carrusel") cambios.diapositivas = diapositivas;
    if (p.formato === "foto") Object.assign(cambios, { titular, subtitulo });
    if (p.formato === "reel") Object.assign(cambios, { titulo_portada: portada, guion });
    const r = await api<{ publicacion: Publicacion }>("editar", { id: p.id, cambios });
    setGuardando(false);
    if (!r.ok) return setError(r.mensaje);
    onGuardado(r.publicacion);
  };

  const campo = (id: string, etiqueta: string, valor: string, set: (v: string) => void, filas = 2) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{etiqueta}</Label>
      <Textarea id={id} rows={filas} value={valor} onChange={(e) => set(e.target.value)} />
    </div>
  );

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-4">
      <p className="font-medium">Editar los textos</p>
      {p.formato === "carrusel" && (
        <>
          {diapositivas.map((t, i) => (
            <div key={i} className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor={`d${i}`}>{i === 0 ? "Portada" : i === diapositivas.length - 1 ? `Cierre (${i + 1})` : `Diapositiva ${i + 1}`}</Label>
                {diapositivas.length > 5 && i > 0 && (
                  <button type="button" className="text-xs text-destructive underline" onClick={() => setDiapositivas(diapositivas.filter((_, j) => j !== i))}>Quitar</button>
                )}
              </div>
              <Textarea id={`d${i}`} rows={i === 0 ? 2 : 3} value={t} onChange={(e) => setDiapositivas(diapositivas.map((x, j) => (j === i ? e.target.value : x)))} />
            </div>
          ))}
          {diapositivas.length < 8 && (
            <Button type="button" variant="outline" size="sm" className="self-start rounded-full"
              onClick={() => setDiapositivas([...diapositivas.slice(0, -1), "", ...diapositivas.slice(-1)])}>
              Añadir una diapositiva antes del cierre
            </Button>
          )}
        </>
      )}
      {p.formato === "foto" && (<>{campo("titular", "Titular", titular, setTitular)}{campo("subtitulo", "Subtítulo (opcional)", subtitulo, setSubtitulo)}</>)}
      {p.formato === "reel" && (
        <>
          {campo("portada", "Título de la portada", portada, setPortada)}
          {campo("gancho", "Guion · gancho", guion.gancho, (v) => setGuion({ ...guion, gancho: v }))}
          {campo("desarrollo", "Guion · desarrollo", guion.desarrollo, (v) => setGuion({ ...guion, desarrollo: v }), 6)}
          {campo("cierre", "Guion · cierre", guion.cierre, (v) => setGuion({ ...guion, cierre: v }))}
        </>
      )}
      {campo("pie", "Pie de foto", pie, setPie, 8)}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="hashtags">Hashtags (separados por espacios)</Label>
        <Input id="hashtags" value={hashtags} onChange={(e) => setHashtags(e.target.value)} />
      </div>
      {error && <p role="alert" className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
      {p.estado === "aprobada" && <p className="text-sm text-muted-foreground">Al guardar volverá a «Pendiente de revisar» y tendrás que aprobarla otra vez.</p>}
      <div className="flex flex-wrap gap-2">
        <Button className="rounded-full" onClick={() => void guardar()} disabled={guardando}>
          {guardando ? <><Spinner className="size-4" /> Guardando y generando imágenes…</> : "Guardar"}
        </Button>
        <Button variant="ghost" onClick={onCancelar} disabled={guardando}>Cancelar</Button>
      </div>
    </div>
  );
}

function SelectorFoto({ p, onCambiada, onCerrar }: { p: Publicacion; onCambiada: (p: Publicacion, foto?: Foto) => void; onCerrar: () => void }) {
  const [fotos, setFotos] = useState<Foto[] | null>(null);
  const [ocupada, setOcupada] = useState(false);
  const [eligiendo, setEligiendo] = useState<string | null>(null); // foto que se está aplicando
  const enCurso = useRef(false); // una sola operación a la vez
  const input = useRef<HTMLInputElement>(null);
  const cargar = () => api<{ fotos: Foto[] }>("fotos").then((r) => setFotos(r.ok ? r.fotos.filter((f) => f.activa) : []));
  useEffect(() => { void cargar(); }, []);

  const aplicarFoto = async (fotoId: string, foto?: Foto) => {
    setEligiendo(fotoId);
    const r = await api<{ publicacion: Publicacion }>("cambiar_foto", { id: p.id, foto_id: fotoId });
    setEligiendo(null);
    if (!r.ok) return void toast.error(r.mensaje);
    onCambiada(r.publicacion, foto ?? fotos?.find((f) => f.id === fotoId));
  };
  const usar = async (fotoId: string) => {
    if (enCurso.current) return;
    enCurso.current = true;
    setOcupada(true);
    try { await aplicarFoto(fotoId); } finally { enCurso.current = false; setOcupada(false); }
  };
  const subir = async (archivo: File | undefined) => {
    if (!archivo || enCurso.current) return;
    enCurso.current = true;
    setOcupada(true);
    try {
      const r = await subirFoto(archivo, "");
      if (!r.ok) return void toast.error(r.mensaje);
      if (r.aviso) toast.warning(r.aviso);
      await aplicarFoto(r.foto.id, r.foto);
    } finally { enCurso.current = false; setOcupada(false); }
  };

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium">Elegir otra foto</p>
        <Button variant="ghost" size="sm" onClick={onCerrar}>Cerrar</Button>
      </div>
      {p.contenido.descripcion_foto && <p className="text-sm text-muted-foreground">Pista de Claude: «{p.contenido.descripcion_foto}».</p>}
      {!fotos ? <Spinner className="size-5 text-primary" /> : fotos.length === 0 ? (
        <p className="text-sm text-muted-foreground">Todavía no hay fotos en el banco. Sube una.</p>
      ) : (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {fotos.map((f) => (
            <button key={f.id} type="button" disabled={ocupada} onClick={() => void usar(f.id)} title={f.descripcion ?? ""}
              className={cn("relative overflow-hidden rounded-lg border-2 transition hover:opacity-90", f.id === p.foto_id ? "border-primary" : "border-transparent",
                ocupada && eligiendo !== f.id && "opacity-50")}>
              <img src={f.url} alt={f.descripcion ?? "Foto del banco"} loading="lazy" className="aspect-[3/2] w-full object-cover" />
              {eligiendo === f.id && (
                <span className="absolute inset-0 flex items-center justify-center bg-background/70"><Spinner className="size-6 text-primary" /></span>
              )}
            </button>
          ))}
        </div>
      )}
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => void subir(e.target.files?.[0])} />
      <Button variant="outline" className="self-start rounded-full" disabled={ocupada} onClick={() => input.current?.click()}>
        {ocupada && !eligiendo ? <><Spinner className="size-4" /> Subiendo la foto…</> : <><Upload className="size-4" /> Subir una foto y usarla</>}
      </Button>
      {eligiendo && <p className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite"><Spinner className="size-4" /> Cambiando la foto…</p>}
    </div>
  );
}

export function ContenidoDetalle({ p, listado, onCambio, onVolver }: {
  p: Publicacion; listado: Listado; onCambio: (p: Publicacion | null, foto?: CreditoFoto) => void; onVolver: () => void;
}) {
  const [ocupada, setOcupada] = useState<string | null>(null);
  const [clave, setClave] = useState<string | null>(null); // qué botón está trabajando
  const [cargandoImagen, setCargandoImagen] = useState(false); // la imagen nueva aún no se ve
  const enCurso = useRef(false); // una sola operación a la vez, aunque se pulse dos veces
  const ultimoCredito = useRef<{ fotoId: string; credito: CreditoFoto } | null>(null);
  const [modo, setModo] = useState<"ver" | "editar" | "foto" | "fecha">("ver");
  const [fecha, setFecha] = useState("");
  const [registro, setRegistro] = useState<Entrada[] | null>(null);
  const inputVideo = useRef<HTMLInputElement>(null);
  const c: ContenidoJson = p.contenido ?? {};
  const editable = EDITABLES.includes(p.estado);
  const version = encodeURIComponent(p.updated_at);
  // Crédito de la foto. Si el de la foto nueva aún no ha llegado, se mantiene
  // el anterior en vez de dejar el hueco vacío.
  const creditoActual = p.foto_id ? listado.fotos?.find((f) => f.id === p.foto_id) : undefined;
  if (creditoActual && p.foto_id) ultimoCredito.current = { fotoId: p.foto_id, credito: creditoActual };
  const credito = creditoActual ?? (p.foto_id && p.formato === "foto" ? ultimoCredito.current?.credito : undefined);
  const errorDePublicacion = p.estado === "error" && p.imagenes.length > 0 && Boolean(p.aprobada_por);

  useEffect(() => { setModo("ver"); setRegistro(null); }, [p.id]);

  // Enseña la publicación nueva cuando sus imágenes ya están descargadas, y
  // solo entonces avisa de que ha ido bien. Mientras, se ve la anterior con un
  // indicador de carga encima.
  const mostrar = async (nueva: Publicacion, mensaje: string, foto?: CreditoFoto) => {
    setCargandoImagen(true);
    await precargar(nueva);
    onCambio(nueva, foto);
    setCargandoImagen(false);
    toast.success(mensaje);
  };

  // `imagen`: la acción cambia las imágenes (se espera a que se vean).
  const accion = async (nombre: string, etiqueta: string, params: Record<string, unknown> = {}, hecho?: string, imagen = false) => {
    if (enCurso.current) return false;
    enCurso.current = true;
    setOcupada(etiqueta);
    setClave(nombre + (params.otroTema ? ":tema" : ""));
    if (imagen) setCargandoImagen(true);
    try {
      const r = await api<{ publicacion: Publicacion; resultado?: string; foto?: CreditoFoto }>(nombre, { id: p.id, ...params });
      if (!r.ok) {
        // Si falla, se queda lo que había.
        setCargandoImagen(false);
        toast.error(r.mensaje);
        if (r.datos.publicacion) onCambio(r.datos.publicacion as Publicacion);
        return false;
      }
      const mensaje = r.resultado === "simulada" ? "Ensayo completado: ha quedado como «Simulada» (la publicación real está apagada)."
        : r.resultado === "en_proceso" ? "Instagram sigue procesando el vídeo. Se publicará sola en la próxima comprobación."
        : hecho ?? "Hecho.";
      setModo("ver");
      if (imagen) await mostrar(r.publicacion, mensaje, r.foto);
      else { onCambio(r.publicacion); toast.success(mensaje); }
      return true;
    } finally {
      enCurso.current = false;
      setOcupada(null);
      setClave(null);
      setCargandoImagen(false);
    }
  };

  const subirElVideo = async (archivo: File | undefined) => {
    if (!archivo) return;
    setOcupada("Comprobando el vídeo…");
    const v = await comprobarVideo(archivo, listado.limites.archivoMb);
    if (!v.ok) { setOcupada(null); return void toast.error(v.mensaje); }
    if (v.aviso) toast.warning(v.aviso);
    setOcupada("Subiendo el vídeo…");
    const r = await subirVideo(p.id, archivo);
    setOcupada(null);
    if (!r.ok) return void toast.error(r.mensaje);
    toast.success("Vídeo subido.");
    onCambio(r.publicacion);
  };

  const verRegistro = async () => {
    const r = await api<{ registro: Entrada[] }>("registro", { id: p.id });
    setRegistro(r.ok ? r.registro : []);
  };

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <Button variant="ghost" size="sm" className="-ml-3 -mt-2 self-start" onClick={onVolver}><ArrowLeft className="size-4" /> Todas las publicaciones</Button>

      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className={ESTADO_CLASE[p.estado]}>{ESTADO[p.estado]}</Badge>
          <Badge variant="outline">{FORMATO[p.formato]}</Badge>
          {p.mencionar_consulta && <Badge variant="outline">Menciona la consulta</Badge>}
        </div>
        <h2 className="font-serif text-2xl font-semibold text-foreground">{p.titular || "(sin titular)"}</h2>
        <p className="text-muted-foreground">
          {capitalizar(fechaLarga(p.fecha_publicacion))}, {HORA_PUBLICACION} (hora de Madrid)
        </p>
        <p className="text-sm text-muted-foreground">Tema: {p.tema || "—"} · {p.pilar} · {CATEGORIA[p.categoria] ?? p.categoria}</p>
      </header>

      {p.estado === "error" && p.error && (
        <div role="alert" className="flex gap-3 rounded-2xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 size-5 shrink-0" />
          <div><p className="font-semibold">{errorDePublicacion ? "No se ha podido publicar" : "No se ha podido generar"}</p><p className="mt-1">{p.error}</p></div>
        </div>
      )}
      {p.necesita_atencion && p.motivo_atencion && (
        <div role="alert" className="flex gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <AlertTriangle className="mt-0.5 size-5 shrink-0" />
          <div><p className="font-semibold">Necesita tu atención</p><p className="mt-1">{p.motivo_atencion}</p></div>
        </div>
      )}
      {p.estado === "no_publicada" && (
        <p className="rounded-2xl border border-border bg-card p-4 text-sm">No se publicó en su día. Para que salga, cámbiale la fecha a un día libre y apruébala.</p>
      )}
      {p.estado === "publicada" && p.instagram_permalink && (
        <a href={p.instagram_permalink} target="_blank" rel="noopener" className="inline-flex items-center gap-1.5 self-start text-primary underline">
          Ver la publicación en Instagram <ExternalLink className="size-4" />
        </a>
      )}

      {/* Acciones */}
      {modo === "ver" && (
        <div className="flex flex-wrap gap-2">
          {p.estado === "pendiente" && (
            <Button className="rounded-full" disabled={Boolean(ocupada)} onClick={() => void accion("aprobar", "Aprobando…", {}, "Aprobada. Se publicará en su fecha.")}>
              <Check className="size-4" /> Aprobar
            </Button>
          )}
          {p.estado === "aprobada" && listado.entorno.produccion && (
            <Button className="rounded-full" disabled={Boolean(ocupada)} onClick={() => {
              const aviso = listado.ajustes.publicacion_real
                ? "Se va a publicar AHORA en Instagram, de verdad. ¿Continuar?"
                : "La publicación real está apagada: se hará un ensayo completo sin publicar nada y quedará como «Simulada». ¿Continuar?";
              if (window.confirm(aviso)) void accion("publicar_ahora", "Publicando…", {}, "Publicada en Instagram.");
            }}><Send className="size-4" /> Publicar ahora</Button>
          )}
          {errorDePublicacion && listado.entorno.produccion && (
            <Button className="rounded-full" disabled={Boolean(ocupada)} onClick={() => {
              if (window.confirm("Antes de reintentar, comprueba en Instagram que no ha salido. ¿Reintentar la publicación?")) void accion("publicar_ahora", "Publicando…", { reintentar: true }, "Publicada en Instagram.");
            }}><RefreshCw className="size-4" /> Reintentar</Button>
          )}
          {editable && c.pie_de_foto !== undefined && (
            <Button variant="outline" className="rounded-full" disabled={Boolean(ocupada)} onClick={() => setModo("editar")}><Pencil className="size-4" /> Editar</Button>
          )}
          {editable && (
            <>
              <Button variant="outline" className="rounded-full" disabled={Boolean(ocupada)} onClick={() => {
                if (window.confirm("Se pedirá a Claude otra versión del mismo tema y se perderán los textos actuales. ¿Continuar?")) void accion("regenerar", "Generando otra versión…", {}, "Nueva versión generada.", true);
              }}>{clave === "regenerar" ? <><Spinner className="size-4" /> Generando otra versión…</> : <><RefreshCw className="size-4" /> Regenerar</>}</Button>
              <Button variant="outline" className="rounded-full" disabled={Boolean(ocupada)} onClick={() => {
                if (window.confirm("Se elegirá otro tema de la misma categoría y se generará de nuevo. ¿Continuar?")) void accion("regenerar", "Generando con otro tema…", { otroTema: true }, "Generada con otro tema.", true);
              }}>{clave === "regenerar:tema" ? <><Spinner className="size-4" /> Generando con otro tema…</> : <><Shuffle className="size-4" /> Cambiar de tema</>}</Button>
            </>
          )}
          {editable && p.formato === "foto" && (
            <Button variant="outline" className="rounded-full" disabled={Boolean(ocupada)} onClick={() => setModo("foto")}><ImageIcon className="size-4" /> Cambiar foto</Button>
          )}
          {editable && p.formato === "foto" && listado.pixabay && (
            <Button variant="outline" className="rounded-full" disabled={Boolean(ocupada)}
              onClick={() => void accion("otra_foto", "Buscando otra foto…", {}, "Foto cambiada por la siguiente de la búsqueda.", true)}>
              {clave === "otra_foto" ? <><Spinner className="size-4" /> Buscando otra foto…</> : <><RefreshCw className="size-4" /> Otra foto</>}
            </Button>
          )}
          {editable && p.formato === "reel" && (
            <>
              <input ref={inputVideo} type="file" accept="video/mp4,video/quicktime,.mp4,.mov" className="hidden"
                onChange={(e) => { void subirElVideo(e.target.files?.[0]); e.target.value = ""; }} />
              <Button variant="outline" className="rounded-full" disabled={Boolean(ocupada)} onClick={() => inputVideo.current?.click()}>
                <Upload className="size-4" /> {p.video_url ? "Cambiar el vídeo" : "Subir vídeo"}
              </Button>
              {p.estado !== "no_publicada" && (
                <Button variant="outline" className="rounded-full" disabled={Boolean(ocupada)} onClick={() => {
                  if (window.confirm("Se descartará el reel y se preparará un carrusel del mismo tema para ese día. ¿Continuar?")) void accion("no_grabo", "Preparando un carrusel…", {}, "Listo: hay un carrusel en lugar del reel.", true);
                }}>{clave === "no_grabo" ? <><Spinner className="size-4" /> Preparando un carrusel…</> : <><VideoOff className="size-4" /> Esta semana no grabo</>}</Button>
              )}
            </>
          )}
          {editable && (
            <Button variant="outline" className="rounded-full" disabled={Boolean(ocupada)} onClick={() => { setFecha(""); setModo("fecha"); }}><CalendarDays className="size-4" /> Cambiar fecha</Button>
          )}
          {!["publicada", "publicando", "descartada"].includes(p.estado) && (
            <Button variant="ghost" className="rounded-full text-destructive hover:text-destructive" disabled={Boolean(ocupada)} onClick={async () => {
              if (window.confirm("¿Descartar esta publicación? No se publicará.") && (await accion("descartar", "Descartando…", {}, "Descartada."))) onVolver();
            }}><Trash2 className="size-4" /> Descartar</Button>
          )}
        </div>
      )}
      {ocupada && <p className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite"><Spinner className="size-4" /> {ocupada} Puede tardar un minuto.</p>}
      {p.estado === "aprobada" && !listado.entorno.produccion && (
        <p className="text-sm text-muted-foreground">«Publicar ahora» solo aparece en la web publicada (producción). Aquí, en la versión de prueba, no se publica nada en Instagram.</p>
      )}
      {editable && <p className="-mt-3 text-xs text-muted-foreground">Regeneraciones en las últimas 24 horas: {listado.regeneraciones.usadas} de {listado.regeneraciones.maximo}.</p>}

      {modo === "editar" && <Editor p={p} onGuardado={(n) => { setModo("ver"); void mostrar(n, "Guardado. Las imágenes se han vuelto a generar."); }} onCancelar={() => setModo("ver")} />}
      {modo === "foto" && <SelectorFoto p={p} onCambiada={(n, foto) => { setModo("ver"); void mostrar(n, "Foto cambiada.", foto); }} onCerrar={() => setModo("ver")} />}
      {modo === "fecha" && (
        <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4">
          <Label htmlFor="nueva-fecha">Nuevo día (futuro, sin otra publicación y con menos de tres esa semana)</Label>
          <Input id="nueva-fecha" type="date" className="max-w-52" value={fecha} min={listado.hoy} onChange={(e) => setFecha(e.target.value)} />
          <div className="flex gap-2">
            <Button className="rounded-full" disabled={!fecha || Boolean(ocupada)} onClick={() => void accion("cambiar_fecha", "Cambiando la fecha…", { fecha }, "Fecha cambiada.")}>Cambiar</Button>
            <Button variant="ghost" onClick={() => setModo("ver")}>Cancelar</Button>
          </div>
        </div>
      )}

      {/* Contenido */}
      {modo !== "editar" && (
        <>
          <Seccion titulo={p.formato === "reel" ? "Portada del reel" : p.imagenes.length > 1 ? `Imágenes (${p.imagenes.length}), en el orden en que saldrán` : "Imagen"}>
            {p.imagenes.length === 0 ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                {cargandoImagen ? <><Spinner className="size-4" /> Preparando la imagen…</> : "Todavía no hay imágenes."}
              </p>
            ) : (
              <div className="relative self-start max-w-full" aria-busy={cargandoImagen}>
              {cargandoImagen && (
                <div role="status" className="absolute inset-0 z-10 mb-3 flex items-center justify-center gap-2 rounded-lg bg-background/75 text-sm font-medium text-foreground">
                  <Spinner className="size-6 text-primary" /> {ocupada ?? "Cargando la imagen nueva…"}
                </div>
              )}
              <div className="flex gap-4 overflow-x-auto pb-3">
                {p.imagenes.map((url, i) => (
                  <a key={url} href={`${url}?v=${version}`} target="_blank" rel="noopener" title="Abrir a tamaño real" className="shrink-0">
                    <img src={`${url}?v=${version}`} alt={`Imagen ${i + 1}`} loading="lazy"
                      className={cn("rounded-lg border border-border", p.formato === "reel" ? "w-60 sm:w-72" : "w-72 sm:w-[420px]")} />
                  </a>
                ))}
              </div>
              </div>
            )}
            {credito?.origen === "pixabay" && (
              <p className="text-sm text-muted-foreground">
                Imagen de{" "}
                <a href={credito.autor_url ?? "https://pixabay.com/"} target="_blank" rel="noopener" className="text-primary underline">{credito.autor || "Pixabay"}</a>{" "}
                en <a href={credito.pagina_url ?? "https://pixabay.com/"} target="_blank" rel="noopener" className="text-primary underline">Pixabay</a>.
                {" "}Este crédito no se añade al pie de Instagram.
              </p>
            )}
            {p.formato === "foto" && c.descripcion_foto && <p className="text-sm text-muted-foreground">Foto que sugiere Claude: «{c.descripcion_foto}».</p>}
          </Seccion>

          {p.formato === "reel" && (
            <>
              <Seccion titulo="Vídeo">
                {p.video_url ? (
                  <video src={`${p.video_url}?v=${version}`} controls playsInline preload="metadata" className="max-h-[480px] w-60 rounded-lg border border-border bg-black sm:w-72" />
                ) : (
                  <p className="text-sm text-muted-foreground">Falta el vídeo. Grábalo con el guion de abajo y súbelo (MP4 o MOV, vertical, hasta {listado.limites.archivoMb} MB). Sin vídeo no se puede aprobar.</p>
                )}
              </Seccion>
              <Seccion titulo="Guion para decir a cámara">
                <div className="flex flex-col gap-2 rounded-2xl border border-border bg-card p-4">
                  <p><span className="font-semibold">Gancho.</span> {c.guion?.gancho}</p>
                  <p className="whitespace-pre-line"><span className="font-semibold">Desarrollo.</span> {c.guion?.desarrollo}</p>
                  <p><span className="font-semibold">Cierre.</span> {c.guion?.cierre}</p>
                </div>
              </Seccion>
            </>
          )}

          <Seccion titulo="Pie de foto, tal como quedará en Instagram">
            <div className="rounded-2xl border border-border bg-white p-4 text-[15px] leading-relaxed text-neutral-900">
              <p className="whitespace-pre-line"><span className="font-semibold">silozpsicologia</span> {c.pie_de_foto}</p>
              {c.hashtags?.length ? <p className="mt-4 text-sky-900">{c.hashtags.join(" ")}</p> : null}
            </div>
          </Seccion>

          <Seccion titulo="Información para ti">
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
              <dt className="text-muted-foreground">Tipo de afirmación</dt><dd>{c.tipo_de_afirmacion || "—"}</dd>
              <dt className="text-muted-foreground">Concepto</dt><dd>{c.concepto || "—"}</dd>
              <dt className="text-muted-foreground">Qué debe comprender quien lee</dt><dd>{c.que_debe_comprender || "—"}</dd>
              <dt className="text-muted-foreground">Notas de revisión</dt>
              <dd>{c.notas_revision?.length ? <ul className="list-disc pl-5">{c.notas_revision.map((n, i) => <li key={i}>{n}</li>)}</ul> : "Ninguna."}</dd>
            </dl>
          </Seccion>

          <details className="rounded-2xl border border-border p-4" onToggle={(e) => { if ((e.target as HTMLDetailsElement).open && !registro) void verRegistro(); }}>
            <summary className="cursor-pointer text-sm font-medium">Historial de esta publicación</summary>
            {!registro ? <Spinner className="mt-3 size-4 text-primary" /> : registro.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">Sin anotaciones.</p> : (
              <ul className="mt-3 flex flex-col gap-2 text-sm">
                {registro.map((r, i) => (
                  <li key={i}>
                    <span className="text-muted-foreground">{new Date(r.creado_en).toLocaleString("es-ES", { dateStyle: "short", timeStyle: "short" })}</span>{" "}
                    · <span className="font-medium">{r.accion.replace(/_/g, " ")}</span> · {r.quien}
                    {r.accion === "simulada" && r.detalle ? (
                      <details className="mt-1"><summary className="cursor-pointer text-xs text-primary">Qué se habría enviado a Instagram</summary>
                        <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-2 text-xs">{JSON.stringify(r.detalle, null, 2)}</pre>
                      </details>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </details>
        </>
      )}
    </div>
  );
}
