import { useCallback, useEffect, useRef, useState } from "react";
import { Redirect, useLocation, useRoute } from "wouter";
import {
  AlertTriangle, ArrowLeft, ExternalLink, Mic, MicOff, NotebookPen, PhoneOff, RefreshCw, SwitchCamera, Video, VideoOff, Volume2, WifiOff, X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";
import { supabase, supabaseConfigured, type Appointment } from "@/lib/supabase";
import {
  VideoCall, finalizarVideollamada, pedirCamaraYMicro, prepararVideollamada, stopStream, videoConstraints,
  type CallRole, type CallStatus, type MediaErrorKind, type RemoteMedia,
} from "@/lib/videollamada";
import { capitalize, madridLongDay, madridTime } from "../../../../shared/madrid";
import { AreaLayout, FullPageSpinner, NotConfigured, homeFor } from "./AreaLayout";
import { SessionNotesForm, useSessionNotes } from "./SessionNotesEditor";

// Videollamada de una cita (/videollamada/<id de la cita>), para la psicóloga
// y para el paciente. Primero una pantalla previa (permisos y vista propia) y
// después la sala. Todo lo técnico está en lib/videollamada.ts.

const MEDIA_ERROR: Record<MediaErrorKind, { title: string; text: string }> = {
  denegado: {
    title: "No tenemos permiso para usar la cámara y el micrófono",
    text:
      "Para activarlo, pulsa el icono del candado o de la cámara que hay junto a la dirección de la web, permite la cámara y el micrófono y pulsa «Reintentar». " +
      "En iPhone: Ajustes → Apps → Safari → Cámara y Micrófono → «Preguntar» o «Permitir». En Android: Ajustes del navegador → Configuración de sitios → Cámara y Micrófono.",
  },
  sin_dispositivos: {
    title: "No se ha encontrado cámara ni micrófono",
    text: "Conecta un micrófono (o unos auriculares con micrófono) y pulsa «Reintentar».",
  },
  en_uso: {
    title: "La cámara o el micrófono los está usando otra aplicación",
    text: "Cierra otras aplicaciones de videollamada (Zoom, Meet, Teams, FaceTime…) u otras pestañas que los estén usando y pulsa «Reintentar».",
  },
  no_soportado: {
    title: "Este navegador no permite videollamadas",
    text: "Abre esta página con una versión actual de Chrome, Edge, Firefox o Safari.",
  },
  otro: {
    title: "No se ha podido activar la cámara y el micrófono",
    text: "Pulsa «Reintentar». Si sigue pasando, recarga la página.",
  },
};

// Panel de notas de la psicóloga dentro de la llamada (mismo editor y mismo
// guardado automático que la página de la sesión). Se queda montado aunque se
// oculte, para no perder nada de lo escrito.
const NOTES_OPEN_KEY = "siloz:videollamada-notas";

function NotesPanel({ appointmentId, open, onClose }: { appointmentId: string; open: boolean; onClose: () => void }) {
  const notes = useSessionNotes(appointmentId);
  const name = notes.patient?.full_name || notes.patient?.email || "";
  return (
    <aside aria-label="Panel de notas"
      className={cn(
        "min-h-0 flex-1 flex-col border-t border-white/10 bg-background text-foreground lg:w-[400px] lg:flex-none lg:border-l lg:border-t-0 xl:w-[460px]",
        open ? "flex" : "hidden"
      )}>
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2">
        <p className="min-w-0 truncate font-serif text-lg font-semibold">Notas{name ? ` · ${name}` : ""}</p>
        <div className="flex shrink-0 items-center gap-1">
          <Button asChild variant="ghost" size="sm" className="text-muted-foreground">
            <a href={`/panel/sesion/${appointmentId}`} target="_blank" rel="noopener" title="Abrir la página de la sesión (highlights, tareas…) en otra pestaña">
              <ExternalLink className="size-4" /> Sesión
            </a>
          </Button>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Ocultar notas"><X className="size-5" /></Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
        {notes.state === "loading" && <Spinner className="size-6 text-primary" />}
        {(notes.state === "error" || notes.state === "notfound") && (
          <p className="text-sm text-muted-foreground">No se pudieron cargar las notas. Ábrelas desde la página de la sesión.</p>
        )}
        {notes.state === "ready" && <SessionNotesForm s={notes} compact />}
      </div>
    </aside>
  );
}

type Phase =
  | { kind: "previa" }
  | { kind: "preparando" }
  | { kind: "sala" }
  | { kind: "error"; message: string; retry: boolean };

function useVideo(stream: MediaStream | null, onBlocked?: () => void) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || el.srcObject === stream) return;
    el.srcObject = stream;
    // Safari en iPhone: playsinline + autoplay, y play() tras el gesto de «Entrar».
    if (stream) el.play().catch(() => onBlocked?.());
  });
  return ref;
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("") || "·";
}

function Pill({ children, tone = "dark" }: { children: React.ReactNode; tone?: "dark" | "warn" }) {
  return (
    <span className={cn(
      "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium backdrop-blur",
      tone === "warn" ? "bg-amber-100/90 text-amber-950" : "bg-black/55 text-white"
    )}>{children}</span>
  );
}

function RoundButton({ label, onClick, active = true, danger = false, children }: {
  label: string; onClick: () => void; active?: boolean; danger?: boolean; children: React.ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} aria-pressed={!active}
      className={cn(
        "flex size-14 items-center justify-center rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 [&_svg]:size-6",
        danger ? "bg-red-600 text-white hover:bg-red-700"
          : active ? "bg-white/15 text-white hover:bg-white/25" : "bg-white text-neutral-900 hover:bg-white/90"
      )}>
      {children}
    </button>
  );
}

function VideollamadaContent({ id, role }: { id: string; role: CallRole }) {
  const [, setLocation] = useLocation();
  const [appointment, setAppointment] = useState<Appointment | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "previa" });
  const [media, setMedia] = useState<{ state: "pidiendo" } | { state: "ok"; audioOnly: boolean; reason?: string } | { state: "error"; kind: MediaErrorKind }>({ state: "pidiendo" });
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [facing, setFacing] = useState<"user" | "environment">("user");
  const [canSwitch, setCanSwitch] = useState(false);
  const [status, setStatus] = useState<CallStatus>("esperando");
  const [statusDetail, setStatusDetail] = useState<{ byRemote?: boolean; remoteLeft?: boolean }>({});
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [remoteMedia, setRemoteMedia] = useState<RemoteMedia | null>(null);
  const [remoteHasVideo, setRemoteHasVideo] = useState(false);
  const [needsTap, setNeedsTap] = useState(false);
  const [otherName, setOtherName] = useState("");
  const [forcedRelay, setForcedRelay] = useState(false);
  const [notesOpen, setNotesOpenState] = useState(() => {
    try { return localStorage.getItem(NOTES_OPEN_KEY) !== "0"; } catch { return true; }
  });
  const setNotesOpen = (open: boolean) => {
    setNotesOpenState(open);
    try { localStorage.setItem(NOTES_OPEN_KEY, open ? "1" : "0"); } catch { /* sin almacenamiento */ }
  };
  const callRef = useRef<VideoCall | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  streamRef.current = localStream;

  const localRef = useVideo(localStream);
  const remoteRef = useVideo(remoteStream, () => setNeedsTap(true));

  // Datos de la cita para la cabecera (RLS: solo si es suya o es la psicóloga).
  useEffect(() => {
    supabase?.from("appointments").select("*").eq("id", id).maybeSingle()
      .then(({ data }) => setAppointment((data as Appointment | null) ?? null));
  }, [id]);

  const mediaRequest = useRef(0);
  const requestMedia = useCallback(async () => {
    const n = ++mediaRequest.current;
    stopStream(streamRef.current);
    streamRef.current = null;
    setLocalStream(null);
    setMedia({ state: "pidiendo" });
    const r = await pedirCamaraYMicro();
    // Si mientras tanto se ha pedido otra vez (o se ha salido), esta se suelta.
    if (n !== mediaRequest.current) {
      if (r.ok) stopStream(r.stream);
      return;
    }
    if (!r.ok) return setMedia({ state: "error", kind: r.kind });
    streamRef.current = r.stream;
    setLocalStream(r.stream);
    setMicOn(true);
    setCamOn(!r.audioOnly);
    setFacing("user");
    setMedia({ state: "ok", audioOnly: r.audioOnly, reason: r.audioOnlyReason });
    // ¿Hay más de una cámara (móvil: frontal y trasera)?
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices.filter((d) => d.kind === "videoinput").length;
      const touch = window.matchMedia?.("(pointer: coarse)").matches;
      setCanSwitch(!r.audioOnly && cams > 1 && Boolean(touch));
    } catch { setCanSwitch(false); }
  }, []);

  useEffect(() => { void requestMedia(); }, [requestMedia]);

  // Al salir de la página o cerrar la pestaña: se libera todo (se apaga la luz de la cámara).
  const releaseAll = useCallback(() => {
    mediaRequest.current++;
    callRef.current?.destroy();
    callRef.current = null;
    stopStream(streamRef.current);
  }, []);
  useEffect(() => {
    window.addEventListener("pagehide", releaseAll);
    return () => {
      window.removeEventListener("pagehide", releaseAll);
      releaseAll();
    };
  }, [releaseAll]);

  // Mientras hay llamada, avisar antes de cerrar la pestaña por error.
  useEffect(() => {
    if (phase.kind !== "sala" || status === "finalizada") return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [phase.kind, status]);

  const enter = async () => {
    const stream = streamRef.current;
    if (!stream || stream.getTracks().every((t) => t.readyState === "ended")) {
      setPhase({ kind: "previa" });
      return void requestMedia();
    }
    setPhase({ kind: "preparando" });
    const prep = await prepararVideollamada(id);
    if (!prep.ok) {
      setPhase({ kind: "error", message: prep.message, retry: prep.code !== "not_allowed" && prep.code !== "fuera_de_horario" });
      return;
    }
    setOtherName(prep.otherName);
    const forceRelay = prep.relayDebugAllowed && new URLSearchParams(window.location.search).get("forzar_rele") === "1";
    setForcedRelay(forceRelay);
    callRef.current?.destroy();
    setStatus("esperando");
    setStatusDetail({});
    setNeedsTap(false);
    const call = new VideoCall({
      appointmentId: id,
      role: prep.role,
      iceServers: prep.iceServers,
      forceRelay,
      localStream: stream,
      debug: prep.relayDebugAllowed,
      onStatus: (s, detail) => {
        setStatus(s);
        setStatusDetail(detail ?? {});
        if (s === "finalizada" && detail?.byRemote) {
          // El otro ha colgado: se apagan cámara y micrófono.
          callRef.current?.destroy();
          callRef.current = null;
          stopStream(streamRef.current);
        }
      },
      onRemoteStream: (rs) => {
        setRemoteStream(rs ? new MediaStream(rs.getTracks()) : null);
        setRemoteHasVideo(Boolean(rs?.getVideoTracks().length));
      },
      onRemoteMedia: setRemoteMedia,
      onChannelError: () => {
        callRef.current?.destroy();
        callRef.current = null;
        setPhase({ kind: "error", message: "No se ha podido preparar la videollamada, inténtalo de nuevo.", retry: true });
      },
    });
    callRef.current = call;
    call.setMic(micOn);
    call.setCam(camOn && !(media.state === "ok" && media.audioOnly));
    try {
      await call.start();
      setPhase({ kind: "sala" });
    } catch {
      call.destroy();
      callRef.current = null;
      setPhase({ kind: "error", message: "No se ha podido preparar la videollamada, inténtalo de nuevo.", retry: true });
    }
  };

  const hangUp = () => {
    callRef.current?.hangUp();
    callRef.current?.destroy();
    callRef.current = null;
    stopStream(streamRef.current);
    void finalizarVideollamada(id);
  };

  const restart = () => {
    // Tras colgar o perder la conexión: vuelta a la pantalla previa.
    callRef.current?.destroy();
    callRef.current = null;
    setRemoteStream(null);
    setRemoteMedia(null);
    setPhase({ kind: "previa" });
    if (!streamRef.current || streamRef.current.getTracks().every((t) => t.readyState === "ended")) void requestMedia();
  };

  const toggleMic = () => {
    const on = !micOn;
    setMicOn(on);
    for (const t of localStream?.getAudioTracks() ?? []) t.enabled = on;
    callRef.current?.setMic(on);
  };
  const toggleCam = () => {
    if (media.state === "ok" && media.audioOnly) return;
    const on = !camOn;
    setCamOn(on);
    for (const t of localStream?.getVideoTracks() ?? []) t.enabled = on;
    callRef.current?.setCam(on);
  };
  const switchCamera = async () => {
    const stream = streamRef.current;
    if (!stream) return;
    const next: "user" | "environment" = facing === "user" ? "environment" : "user";
    const old = stream.getVideoTracks()[0];
    // En iPhone no se pueden abrir dos cámaras a la vez: primero se suelta la actual.
    old?.stop();
    const take = async (mode: "user" | "environment") => {
      const s = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(mode), audio: false });
      return s.getVideoTracks()[0];
    };
    let track: MediaStreamTrack | undefined;
    let mode = next;
    try { track = await take(next); } catch {
      mode = facing;
      try { track = await take(facing); } catch { track = undefined; }
    }
    if (old) stream.removeTrack(old);
    if (!track) { setCamOn(false); callRef.current?.setCam(false); return; }
    track.enabled = camOn;
    stream.addTrack(track);
    setFacing(mode);
    setLocalStream(new MediaStream(stream.getTracks()));
    streamRef.current = stream;
    await callRef.current?.replaceVideoTrack(track);
  };

  const back = () => { releaseAll(); setLocation(homeFor(role === "psicologa" ? "admin" : "patient")); };
  const when = appointment ? `${capitalize(madridLongDay(appointment.starts_at))}, ${madridTime(appointment.starts_at)}` : "";
  const audioOnly = media.state === "ok" && media.audioOnly;

  // ── Pantalla previa / preparando / error ─────────────────────────────────
  if (phase.kind !== "sala") {
    return (
      <AreaLayout title="Videollamada">
        <div className="flex max-w-2xl flex-col gap-5">
          <Button variant="ghost" size="sm" className="-ml-3 -mt-2 self-start md:-mt-4" onClick={back}>
            <ArrowLeft className="size-4" /> {role === "psicologa" ? "Agenda" : "Mi área"}
          </Button>
          {when && <p className="-mt-2 text-muted-foreground">Sesión del {when}</p>}

          <div className="relative aspect-video w-full overflow-hidden rounded-3xl bg-neutral-900">
            {localStream && !audioOnly && (
              <video ref={localRef} autoPlay playsInline muted
                className={cn("size-full object-cover", facing === "user" && "-scale-x-100", !camOn && "invisible")} />
            )}
            {(audioOnly || !camOn || !localStream) && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-white/80">
                {media.state === "pidiendo" ? (
                  <><Spinner className="size-8" /><p>Pidiendo permiso para usar la cámara y el micrófono…</p></>
                ) : media.state === "error" ? (
                  <AlertTriangle className="size-10 text-amber-300" />
                ) : (
                  <><VideoOff className="size-10" /><p>{audioOnly ? "Entrarás solo con audio." : "Cámara apagada"}</p></>
                )}
              </div>
            )}
            {localStream && (
              <div className="absolute inset-x-0 bottom-3 flex justify-center gap-3">
                <RoundButton label={micOn ? "Silenciar micrófono" : "Activar micrófono"} active={micOn} onClick={toggleMic}>
                  {micOn ? <Mic /> : <MicOff />}
                </RoundButton>
                {!audioOnly && (
                  <RoundButton label={camOn ? "Apagar cámara" : "Encender cámara"} active={camOn} onClick={toggleCam}>
                    {camOn ? <Video /> : <VideoOff />}
                  </RoundButton>
                )}
              </div>
            )}
          </div>

          {media.state === "error" && (
            <div role="alert" className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
              <p className="font-semibold">{MEDIA_ERROR[media.kind].title}</p>
              <p className="mt-1">{MEDIA_ERROR[media.kind].text}</p>
              <Button size="sm" variant="outline" className="mt-3 rounded-full" onClick={() => void requestMedia()}>
                <RefreshCw className="size-4" /> Reintentar
              </Button>
            </div>
          )}
          {media.state === "ok" && media.audioOnly && (
            <p className="rounded-2xl border border-border bg-card p-4 text-sm text-muted-foreground">
              {media.reason === "camara_en_uso"
                ? "La cámara la está usando otra aplicación. Puedes entrar solo con audio o cerrarla y pulsar «Reintentar»."
                : "No se ha encontrado ninguna cámara. Puedes entrar solo con audio."}{" "}
              <button type="button" className="font-medium text-primary underline" onClick={() => void requestMedia()}>Reintentar</button>
            </p>
          )}
          {phase.kind === "error" && (
            <div role="alert" className="rounded-2xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
              <p className="font-medium">{phase.message}</p>
            </div>
          )}

          <Button size="lg" className="rounded-full" onClick={() => void enter()}
            disabled={media.state !== "ok" || phase.kind === "preparando" || (phase.kind === "error" && !phase.retry)}>
            {phase.kind === "preparando" ? <><Spinner className="size-4" /> Preparando…</>
              : phase.kind === "error" && phase.retry ? "Intentarlo de nuevo"
              : role === "psicologa" ? "Iniciar videollamada" : "Entrar en la videollamada"}
          </Button>
          <p className="text-xs text-muted-foreground">
            La videollamada va cifrada y directa entre los dos dispositivos. No se graba ni se guarda nada de su contenido.
          </p>
        </div>
      </AreaLayout>
    );
  }

  // ── Sala ─────────────────────────────────────────────────────────────────
  const name = otherName || (role === "psicologa" ? "el paciente" : "tu psicóloga");
  const showNotes = role === "psicologa" && notesOpen;
  const showRemoteVideo = status === "conectado" || status === "reconectando";
  const remoteCamOff = remoteMedia?.camOff || !remoteHasVideo;
  let overlay: React.ReactNode = null;
  if (status === "esperando") {
    overlay = (
      <>
        <Spinner className="size-8" />
        <p className="max-w-sm text-lg">
          {role === "psicologa"
            ? statusDetail.remoteLeft ? `${name} ha salido de la videollamada. Esperando a que vuelva a entrar…` : `Esperando a que entre ${name}…`
            : statusDetail.remoteLeft
              ? "Tu psicóloga ha salido de la videollamada. Espera aquí, volverás a conectar automáticamente."
              : "Tu psicóloga todavía no ha iniciado la sesión. Espera aquí, entrarás automáticamente."}
        </p>
      </>
    );
  } else if (status === "conectando") {
    overlay = <><Spinner className="size-8" /><p className="text-lg">Conectando…</p></>;
  } else if (status === "fallida") {
    overlay = (
      <>
        <WifiOff className="size-10 text-amber-300" />
        <p className="max-w-sm text-lg">Se ha perdido la conexión y no se ha podido recuperar.</p>
        <Button className="rounded-full" onClick={() => void enter()}><RefreshCw className="size-4" /> Volver a entrar</Button>
      </>
    );
  } else if (status === "finalizada") {
    overlay = (
      <>
        <PhoneOff className="size-10" />
        <p className="text-lg">La videollamada ha finalizado</p>
        <div className="flex flex-wrap justify-center gap-2">
          {role === "psicologa" && <Button className="rounded-full" onClick={restart}>Volver a iniciarla</Button>}
          <Button variant="outline" className="rounded-full border-white/40 bg-transparent text-white hover:bg-white/10 hover:text-white" onClick={back}>
            {role === "psicologa" ? "Volver a la agenda" : "Volver a mi área"}
          </Button>
        </div>
      </>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex h-[100dvh] flex-col bg-neutral-950 text-white">
      {/* Con las notas abiertas: en pantallas anchas (iPad en horizontal, ordenador)
          vídeo a la izquierda y notas a la derecha; en vertical, vídeo arriba y notas debajo. */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <div className={cn("relative min-h-0 overflow-hidden", showNotes ? "h-[40%] flex-none lg:h-auto lg:flex-1" : "flex-1")}>
        {/* Vídeo del otro, en grande */}
        <video ref={remoteRef} autoPlay playsInline
          className={cn("absolute inset-0 size-full object-contain", (!showRemoteVideo || remoteCamOff) && "invisible")} />
        {showRemoteVideo && remoteCamOff && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
            <div className="flex size-28 items-center justify-center rounded-full bg-primary font-serif text-4xl text-primary-foreground">
              {initials(otherName || "?")}
            </div>
            <p className="text-white/80">{otherName ? `${otherName} tiene la cámara apagada` : "Cámara apagada"}</p>
          </div>
        )}
        {overlay && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-neutral-950/85 p-6 text-center">{overlay}</div>
        )}

        {/* Cabecera: estado e indicadores del otro */}
        <div className="absolute inset-x-0 top-0 flex flex-wrap items-center gap-2 p-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
          <span className="font-serif text-lg font-semibold drop-shadow">Siloz Psicología</span>
          {status === "conectado" && <Pill><span className="size-2 rounded-full bg-emerald-400" /> Conectado</Pill>}
          {status === "reconectando" && <Pill tone="warn"><Spinner className="size-3" /> Reconectando…</Pill>}
          {showRemoteVideo && remoteMedia?.micOff && <Pill><MicOff className="size-3.5" /> {otherName || "El otro"} tiene el micro silenciado</Pill>}
          {showRemoteVideo && remoteMedia?.camOff && <Pill><VideoOff className="size-3.5" /> Cámara apagada</Pill>}
          {forcedRelay && <Pill tone="warn">Relé forzado (depuración)</Pill>}
        </div>

        {needsTap && showRemoteVideo && (
          <button type="button" onClick={() => { remoteRef.current?.play().then(() => setNeedsTap(false)).catch(() => {}); }}
            className="absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center gap-2 rounded-full bg-white px-5 py-3 font-medium text-neutral-900 shadow-lg">
            <Volume2 className="size-5" /> Pulsa para activar el sonido
          </button>
        )}

        {/* Vídeo propio, pequeño y en espejo */}
        {status !== "finalizada" && localStream && (
          <div className={cn("absolute bottom-3 right-3 aspect-[3/4] w-24 overflow-hidden rounded-2xl border border-white/20 bg-neutral-800 shadow-lg sm:aspect-video",
            showNotes ? "sm:w-40 lg:w-48" : "sm:w-56")}>
            {!audioOnly && (
              <video ref={localRef} autoPlay playsInline muted
                className={cn("size-full object-cover", facing === "user" && "-scale-x-100", !camOn && "invisible")} />
            )}
            {(audioOnly || !camOn) && (
              <div className="absolute inset-0 flex items-center justify-center text-white/70"><VideoOff className="size-6" /></div>
            )}
            {!micOn && <span className="absolute left-1.5 top-1.5 rounded-full bg-black/60 p-1"><MicOff className="size-3.5" /></span>}
          </div>
        )}
      </div>
      {role === "psicologa" && <NotesPanel appointmentId={id} open={showNotes} onClose={() => setNotesOpen(false)} />}
      </div>

      {/* Controles */}
      {status !== "finalizada" && (
        <div className="flex items-center justify-center gap-3 bg-neutral-950 px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 sm:gap-4">
          <RoundButton label={micOn ? "Silenciar micrófono" : "Activar micrófono"} active={micOn} onClick={toggleMic}>
            {micOn ? <Mic /> : <MicOff />}
          </RoundButton>
          {!audioOnly && (
            <RoundButton label={camOn ? "Apagar cámara" : "Encender cámara"} active={camOn} onClick={toggleCam}>
              {camOn ? <Video /> : <VideoOff />}
            </RoundButton>
          )}
          {canSwitch && (
            <RoundButton label="Cambiar de cámara" onClick={() => void switchCamera()}><SwitchCamera /></RoundButton>
          )}
          {role === "psicologa" && (
            <RoundButton label={notesOpen ? "Ocultar notas de la sesión" : "Notas de la sesión"} active={!notesOpen} onClick={() => setNotesOpen(!notesOpen)}>
              <NotebookPen />
            </RoundButton>
          )}
          <RoundButton label="Colgar" danger onClick={hangUp}><PhoneOff /></RoundButton>
        </div>
      )}
    </div>
  );
}

export default function Videollamada() {
  const [, params] = useRoute("/videollamada/:id");
  const { session, profile, loading } = useAuth();
  if (!supabaseConfigured) return <NotConfigured />;
  if (loading) return <FullPageSpinner />;
  if (!session) return <Redirect to="/acceso" />;
  if (!profile || !profile.active || !params?.id) {
    return (
      <AreaLayout title="Videollamada">
        <p className="text-muted-foreground">No tienes acceso a esta videollamada.</p>
      </AreaLayout>
    );
  }
  return <VideollamadaContent key={params.id} id={params.id} role={profile.role === "admin" ? "psicologa" : "paciente"} />;
}
