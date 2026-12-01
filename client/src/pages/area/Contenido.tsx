import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, ImageIcon, LayoutTemplate, PlayCircle, RefreshCw, Upload } from "lucide-react";
import { Link } from "wouter";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  CATEGORIA, ESTADO, FORMATO, HORA_PUBLICACION, PILARES, api, fechaLarga, lunesDe, subirFoto,
  type Ajustes, type CreditoFoto, type Foto, type Listado, type Publicacion, type Tema,
} from "@/lib/contenido";
import { cn } from "@/lib/utils";
import { AreaLayout, RequireRole } from "./AreaLayout";
import { ContenidoDetalle, ESTADO_CLASE } from "./ContenidoDetalle";

// Sección «Contenido» del panel (/panel/contenido), solo para administración:
// las publicaciones de Instagram que se generan cada semana, para revisarlas y
// aprobarlas, y el banco de temas, el de fotos y los ajustes.
// Ver docs/contenido-publicacion.md.

const capitalizar = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const selectClase = "h-9 rounded-md border border-input bg-transparent px-3 text-sm";

function Fila({ p, onAbrir }: { p: Publicacion; onAbrir: () => void }) {
  const alerta = p.estado === "error" || p.necesita_atencion;
  return (
    <li>
      <button type="button" onClick={onAbrir}
        className={cn("flex w-full items-center gap-4 rounded-2xl border border-border bg-card p-3 text-left transition hover:border-primary/50",
          p.estado === "descartada" && "opacity-60", alerta && "border-amber-400")}>
        <div className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground">
          {p.imagenes[0]
            ? <img src={`${p.imagenes[0]}?v=${encodeURIComponent(p.updated_at)}`} alt="" loading="lazy" className="size-full object-cover" />
            : p.formato === "reel" ? <PlayCircle className="size-7" /> : <ImageIcon className="size-7" />}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm text-muted-foreground">{capitalizar(fechaLarga(p.fecha_publicacion))} · {FORMATO[p.formato]}</p>
          <p className="truncate font-medium text-foreground">{p.titular || "(sin titular)"}</p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <Badge variant="outline" className={ESTADO_CLASE[p.estado]}>{ESTADO[p.estado]}</Badge>
            {p.necesita_atencion && <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-800"><AlertTriangle className="size-3.5" /> Necesita atención</span>}
            {p.formato === "reel" && !p.video_url && ["pendiente", "aprobada"].includes(p.estado) && <span className="text-xs text-muted-foreground">Falta el vídeo</span>}
          </div>
        </div>
      </button>
    </li>
  );
}

function Publicaciones({ listado, onAbrir, onRecargar }: { listado: Listado; onAbrir: (id: string) => void; onRecargar: () => void }) {
  const pubs = listado.publicaciones;
  const esperan = pubs.filter((p) => p.estado === "pendiente" || p.estado === "error" || p.estado === "no_publicada")
    .sort((a, b) => a.fecha_publicacion.localeCompare(b.fecha_publicacion));
  const avisos = pubs.filter((p) => p.estado === "error" || (p.necesita_atencion && p.estado === "pendiente"));
  const semanas = new Map<string, Publicacion[]>();
  for (const p of pubs) semanas.set(lunesDe(p.fecha_publicacion), [...(semanas.get(lunesDe(p.fecha_publicacion)) ?? []), p]);

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      {avisos.length > 0 && (
        <div role="alert" className="flex gap-3 rounded-2xl border border-amber-400 bg-amber-50 p-4 text-sm text-amber-950">
          <AlertTriangle className="mt-0.5 size-5 shrink-0" />
          <p>
            <strong>{avisos.length === 1 ? "Hay una publicación" : `Hay ${avisos.length} publicaciones`} que {avisos.length === 1 ? "necesita" : "necesitan"} tu atención</strong>{" "}
            (un error o un texto que no cumple los límites). Ábrela{avisos.length === 1 ? "" : "s"} para ver el motivo.
          </p>
        </div>
      )}
      {!listado.ajustes.publicacion_real && (
        <p className="rounded-2xl border border-sky-300 bg-sky-50 p-3 text-sm text-sky-950">
          La publicación real está <strong>apagada</strong>: lo aprobado recorre todo el proceso pero no sale en Instagram (queda como «Simulada»). Se enciende en Ajustes.
        </p>
      )}

      <section>
        <h2 className="mb-3 font-serif text-2xl font-semibold">Esperan tu revisión</h2>
        {esperan.length === 0
          ? <p className="text-muted-foreground">No hay nada pendiente de revisar.</p>
          : <ul className="flex flex-col gap-3">{esperan.map((p) => <Fila key={p.id} p={p} onAbrir={() => onAbrir(p.id)} />)}</ul>}
      </section>

      <section className="flex flex-col gap-6">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-serif text-2xl font-semibold">Por semanas</h2>
          <Button variant="ghost" size="sm" onClick={onRecargar}><RefreshCw className="size-4" /> Actualizar</Button>
        </div>
        {pubs.length === 0 && (
          <p className="text-muted-foreground">Todavía no hay publicaciones. Se generan solas los viernes; también puedes pulsar «Generar la semana ahora» en Ajustes.</p>
        )}
        {Array.from(semanas.entries()).sort((a, b) => b[0].localeCompare(a[0])).map(([lunes, lista]) => (
          <div key={lunes}>
            <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">Semana del {fechaLarga(lunes).replace(/^lunes /, "")}</h3>
            <ul className="flex flex-col gap-3">
              {lista.sort((a, b) => a.fecha_publicacion.localeCompare(b.fecha_publicacion) || a.estado.localeCompare(b.estado))
                .map((p) => <Fila key={p.id} p={p} onAbrir={() => onAbrir(p.id)} />)}
            </ul>
          </div>
        ))}
      </section>
    </div>
  );
}

function Temas() {
  const [temas, setTemas] = useState<Tema[] | null>(null);
  const [nuevo, setNuevo] = useState({ categoria: "divulgacion", pilar: PILARES[0], tema: "" });
  const [guardando, setGuardando] = useState(false);
  const cargar = useCallback(() => api<{ temas: Tema[] }>("temas").then((r) => setTemas(r.ok ? r.temas : [])), []);
  useEffect(() => { void cargar(); }, [cargar]);

  const crear = async () => {
    setGuardando(true);
    const r = await api("tema_crear", nuevo);
    setGuardando(false);
    if (!r.ok) return void toast.error(r.mensaje);
    toast.success("Tema añadido.");
    setNuevo({ ...nuevo, tema: "" });
    void cargar();
  };
  const activar = async (t: Tema, activo: boolean) => {
    setTemas((ts) => ts?.map((x) => (x.id === t.id ? { ...x, activo } : x)) ?? null);
    const r = await api("tema_activar", { id: t.id, activo });
    if (!r.ok) { toast.error(r.mensaje); void cargar(); }
  };

  if (!temas) return <Spinner className="size-6 text-primary" />;
  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <p className="text-muted-foreground">De aquí salen los temas de cada semana. Un tema no se repite antes de 8 semanas; los desactivados no se eligen.</p>
      <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4">
        <p className="font-medium">Añadir un tema</p>
        <div className="flex flex-wrap gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="t-cat">Categoría</Label>
            <select id="t-cat" className={selectClase} value={nuevo.categoria} onChange={(e) => setNuevo({ ...nuevo, categoria: e.target.value })}>
              {Object.entries(CATEGORIA).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="t-pilar">Pilar</Label>
            <select id="t-pilar" className={selectClase} value={nuevo.pilar} onChange={(e) => setNuevo({ ...nuevo, pilar: e.target.value })}>
              {PILARES.map((p) => <option key={p}>{p}</option>)}
            </select>
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="t-tema">Tema (tal como se le pasa a Claude, en minúscula y sin punto final)</Label>
          <Textarea id="t-tema" rows={2} value={nuevo.tema} onChange={(e) => setNuevo({ ...nuevo, tema: e.target.value })}
            placeholder="por qué cuesta pedir ayuda aunque se necesite" />
        </div>
        <Button className="self-start rounded-full" disabled={guardando || nuevo.tema.trim().length < 5} onClick={() => void crear()}>Añadir</Button>
      </div>

      {Object.entries(CATEGORIA).map(([cat, nombre]) => {
        const lista = temas.filter((t) => t.categoria === cat);
        return (
          <section key={cat}>
            <h2 className="mb-2 font-serif text-xl font-semibold">{nombre} <span className="text-base font-normal text-muted-foreground">({lista.filter((t) => t.activo).length} activos)</span></h2>
            <ul className="flex flex-col divide-y divide-border rounded-2xl border border-border bg-card">
              {lista.map((t) => (
                <li key={t.id} className="flex items-center gap-3 p-3">
                  <Switch checked={t.activo} onCheckedChange={(v) => void activar(t, v)} aria-label={t.activo ? "Desactivar tema" : "Activar tema"} />
                  <div className={cn("min-w-0 flex-1", !t.activo && "opacity-60")}>
                    <p className="text-foreground">{t.tema}</p>
                    <p className="text-xs text-muted-foreground">
                      {t.pilar} · {t.ultima_vez ? `usado ${t.veces_usado} ${t.veces_usado === 1 ? "vez" : "veces"}, la última el ${new Date(`${t.ultima_vez}T12:00:00Z`).toLocaleDateString("es-ES")}` : "sin usar"}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function Fotos() {
  const [fotos, setFotos] = useState<Foto[] | null>(null);
  const [subiendo, setSubiendo] = useState<string | null>(null);
  const [descripcion, setDescripcion] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const cargar = useCallback(() => api<{ fotos: Foto[] }>("fotos").then((r) => setFotos(r.ok ? r.fotos : [])), []);
  useEffect(() => { void cargar(); }, [cargar]);

  const subir = async (archivos: FileList | null) => {
    if (!archivos?.length) return;
    const lista = Array.from(archivos);
    for (let i = 0; i < lista.length; i++) {
      const archivo = lista[i];
      setSubiendo(`Subiendo ${i + 1} de ${lista.length}…`);
      const r = await subirFoto(archivo, archivos.length === 1 ? descripcion : "");
      if (!r.ok) toast.error(`${archivo.name}: ${r.mensaje}`);
      else if (r.aviso) toast.warning(`${archivo.name}: ${r.aviso}`);
    }
    setSubiendo(null);
    setDescripcion("");
    toast.success("Fotos subidas.");
    void cargar();
  };
  const activar = async (f: Foto, activa: boolean) => {
    setFotos((fs) => fs?.map((x) => (x.id === f.id ? { ...x, activa } : x)) ?? null);
    const r = await api("foto_activar", { id: f.id, activa });
    if (!r.ok) { toast.error(r.mensaje); void cargar(); }
  };

  if (!fotos) return <Spinner className="size-6 text-primary" />;
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <p className="max-w-3xl text-muted-foreground">
        Fotos para las publicaciones de los miércoles. Se usa siempre la que lleva más tiempo sin salir. Mejor apaisadas, de al menos 1080 px de ancho
        (lo ideal, 1600 o más), sin personas reconocibles: objetos, luz, paisaje, interiores.
      </p>
      <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="f-desc">Descripción (opcional, si subes una sola)</Label>
          <Input id="f-desc" value={descripcion} onChange={(e) => setDescripcion(e.target.value)} placeholder="Taza sobre una mesa de madera, luz de mañana" />
        </div>
        <input ref={input} type="file" multiple accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => { void subir(e.target.files); e.target.value = ""; }} />
        <Button className="self-start rounded-full" disabled={Boolean(subiendo)} onClick={() => input.current?.click()}>
          {subiendo ? <><Spinner className="size-4" /> {subiendo}</> : <><Upload className="size-4" /> Subir fotos</>}
        </Button>
      </div>
      {fotos.length === 0 ? (
        <p className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          El banco está vacío. Hasta que subas alguna foto, las publicaciones de tipo «foto» llegarán con el aviso «Falta foto».
        </p>
      ) : (
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          {fotos.map((f) => (
            <li key={f.id} className={cn("flex flex-col gap-2 rounded-2xl border border-border bg-card p-2", !f.activa && "opacity-60")}>
              <img src={f.url} alt={f.descripcion ?? "Foto del banco"} loading="lazy" className="aspect-[3/2] w-full rounded-lg object-cover" />
              <div className="flex items-center justify-between gap-2 px-1">
                <div className="min-w-0 text-xs text-muted-foreground">
                  {f.descripcion && <p className="truncate text-foreground">{f.descripcion}</p>}
                  {f.origen === "pixabay" && (
                    <p>Imagen de <a href={f.autor_url ?? "https://pixabay.com/"} target="_blank" rel="noopener" className="underline">{f.autor || "Pixabay"}</a> en Pixabay</p>
                  )}
                  <p className={cn(f.ancho < 1080 && "font-medium text-amber-700")}>{f.ancho} × {f.alto} px{f.ancho < 1080 ? " · pequeña: se verá borrosa" : ""}</p>
                  <p>{f.ultima_vez ? `Usada el ${new Date(f.ultima_vez).toLocaleDateString("es-ES")}` : "Sin usar"}</p>
                </div>
                <Switch checked={f.activa} onCheckedChange={(v) => void activar(f, v)} aria-label={f.activa ? "Desactivar foto" : "Activar foto"} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AjustesTab({ listado, onRecargar }: { listado: Listado; onRecargar: () => void }) {
  const [ajustes, setAjustes] = useState<Ajustes>(listado.ajustes);
  const [ocupada, setOcupada] = useState<string | null>(null);
  const [conexion, setConexion] = useState<{ ok: boolean; mensaje: string } | null>(null);

  const cambiar = async (campo: "generacion_activa" | "publicacion_real", valor: boolean) => {
    if (campo === "publicacion_real" && valor && !window.confirm("Con esto encendido, lo que apruebes se publicará DE VERDAD en Instagram a su hora. ¿Encender la publicación real?")) return;
    const r = await api<{ ajustes: Ajustes }>("ajustes_guardar", { [campo]: valor });
    if (!r.ok) return void toast.error(r.mensaje);
    setAjustes(r.ajustes);
    onRecargar();
  };
  const generar = async () => {
    setOcupada("generar");
    const r = await api<{ resumen: { creadas: unknown[]; saltadas: string[] } }>("generar_semana");
    setOcupada(null);
    if (!r.ok) return void toast.error(r.mensaje);
    toast.success(r.resumen.creadas.length
      ? `Generadas ${r.resumen.creadas.length} publicaciones para la semana que viene.`
      : "La semana que viene ya tenía sus publicaciones: no se ha creado nada nuevo.");
    onRecargar();
  };
  const comprobar = async () => {
    setOcupada("instagram");
    const r = await api<{ message: string }>("comprobar_instagram");
    setOcupada(null);
    setConexion(r.ok ? { ok: true, mensaje: r.message } : { ok: false, mensaje: r.mensaje });
  };

  const interruptor = (campo: "generacion_activa" | "publicacion_real", titulo: string, texto: string) => (
    <div className="flex items-start gap-3 rounded-2xl border border-border bg-card p-4">
      <Switch id={campo} checked={ajustes[campo]} onCheckedChange={(v) => void cambiar(campo, v)} className="mt-1" />
      <Label htmlFor={campo} className="flex flex-col items-start gap-1 font-normal">
        <span className="font-medium">{titulo}</span>
        <span className="text-sm text-muted-foreground">{texto}</span>
      </Label>
    </div>
  );

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      {interruptor("generacion_activa", "Generación semanal", "Cada viernes por la mañana se preparan las tres publicaciones de la semana siguiente (martes carrusel, miércoles foto, jueves reel) y te llega un correo.")}
      {interruptor("publicacion_real", "Publicación real en Instagram",
        `Encendido: lo aprobado se publica en @silozpsicologia el día que toca, ${HORA_PUBLICACION} (hora de Madrid). Apagado: se hace todo el proceso menos publicar, y queda como «Simulada».`)}
      {!listado.entorno.produccion && (
        <p className="rounded-2xl border border-sky-300 bg-sky-50 p-3 text-sm text-sky-950">
          Estás en una versión de prueba: desde aquí no se publica nada en Instagram en ningún caso, esté como esté el interruptor.
        </p>
      )}
      <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4">
        <p className="font-medium">Generar la semana ahora</p>
        <p className="text-sm text-muted-foreground">Prepara las publicaciones de la semana que viene que falten. Si ya están, no crea duplicados. Tarda alrededor de un minuto.</p>
        <Button className="self-start rounded-full" disabled={Boolean(ocupada)} onClick={() => void generar()}>
          {ocupada === "generar" ? <><Spinner className="size-4" /> Generando…</> : "Generar la semana ahora"}
        </Button>
      </div>
      <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4">
        <p className="font-medium">Conexión con Instagram</p>
        <p className="text-sm text-muted-foreground">Solo lee el nombre de la cuenta y cuánto se ha publicado hoy. No crea nada.</p>
        <Button variant="outline" className="self-start rounded-full" disabled={Boolean(ocupada)} onClick={() => void comprobar()}>
          {ocupada === "instagram" ? <><Spinner className="size-4" /> Comprobando…</> : "Comprobar conexión con Instagram"}
        </Button>
        {conexion && <p role="status" className={cn("text-sm font-medium", conexion.ok ? "text-primary" : "text-destructive")}>{conexion.mensaje}</p>}
      </div>
      <Button asChild variant="outline" className="self-start rounded-full">
        <Link href="/panel/contenido/plantillas"><LayoutTemplate className="size-4" /> Plantillas (previsualización)</Link>
      </Button>
    </div>
  );
}

function Seccion() {
  const [listado, setListado] = useState<Listado | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [abierta, setAbierta] = useState<string | null>(() => (window.location.hash.startsWith("#pub/") ? window.location.hash.slice(5) : null));
  const [tab, setTab] = useState("publicaciones");

  const cargar = useCallback(async () => {
    const r = await api<Listado>("listar");
    if (!r.ok) return setError(r.mensaje);
    setError(null);
    setListado(r);
  }, []);
  useEffect(() => { void cargar(); }, [cargar]);

  const abrir = (id: string | null) => {
    setAbierta(id);
    window.history.replaceState(null, "", id ? `#pub/${id}` : window.location.pathname);
    window.scrollTo({ top: 0 });
  };
  const actualizar = (p: Publicacion | null, foto?: CreditoFoto) => {
    // El crédito de la foto nueva entra a la vez que la publicación.
    if (foto) setListado((l) => (l ? { ...l, fotos: [...(l.fotos ?? []).filter((f) => f.id !== foto.id), foto] } : l));
    if (p) setListado((l) => (l ? { ...l, publicaciones: l.publicaciones.some((x) => x.id === p.id) ? l.publicaciones.map((x) => (x.id === p.id ? p : x)) : [p, ...l.publicaciones] } : l));
    if (p && p.id !== abierta) abrir(p.id);
    void cargar();
  };

  const detalle = abierta ? listado?.publicaciones.find((p) => p.id === abierta) : null;
  return (
    <AreaLayout title="Contenido">
      {error && <p role="alert" className="mb-4 text-destructive">{error}</p>}
      {!listado && !error && <Spinner className="size-6 text-primary" />}
      {listado && detalle && <ContenidoDetalle p={detalle} listado={listado} onCambio={actualizar} onVolver={() => abrir(null)} />}
      {listado && !detalle && (
        <>
          <Button asChild variant="ghost" size="sm" className="-ml-3 -mt-2 mb-4 md:-mt-4">
            <Link href="/panel"><ArrowLeft className="size-4" /> Panel</Link>
          </Button>
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList className="mb-6 max-w-full justify-start overflow-x-auto">
              <TabsTrigger value="publicaciones">Publicaciones</TabsTrigger>
              <TabsTrigger value="temas">Temas</TabsTrigger>
              <TabsTrigger value="fotos">Fotos</TabsTrigger>
              <TabsTrigger value="ajustes">Ajustes</TabsTrigger>
              <Link href="/panel/contenido/plantillas"
                className="inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-sm font-medium text-foreground hover:bg-background/60">
                Plantillas
              </Link>
            </TabsList>
            <TabsContent value="publicaciones"><Publicaciones listado={listado} onAbrir={abrir} onRecargar={() => void cargar()} /></TabsContent>
            <TabsContent value="temas"><Temas /></TabsContent>
            <TabsContent value="fotos"><Fotos /></TabsContent>
            <TabsContent value="ajustes"><AjustesTab listado={listado} onRecargar={() => void cargar()} /></TabsContent>
          </Tabs>
        </>
      )}
    </AreaLayout>
  );
}

export default function Contenido() {
  return (
    <RequireRole role="admin">
      <Seccion />
    </RequireRole>
  );
}
