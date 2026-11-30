// Videollamada nativa (WebRTC del navegador). Ver docs/videollamada.md.
//
// · Audio y vídeo: RTCPeerConnection directa y cifrada entre los dos
//   navegadores. Si no se puede, va por el relé TURN de Cloudflare (también
//   cifrada de extremo a extremo: el relé no ve el contenido).
// · Señalización: canal PRIVADO de Supabase Realtime «videollamada:<cita>».
//   Presence dice quién está en la sala (y si tiene micro o cámara apagados);
//   Broadcast lleva offer / answer / ice-candidate / colgar. Nada se guarda.
// · «Perfect negotiation»: la psicóloga es «impolite» y el paciente «polite»,
//   así no chocan si los dos negocian a la vez.
//
// Nunca se escribe en la consola el contenido de la señalización (SDP,
// candidatos); con `debug` (solo Preview) se registran los cambios de estado.
import type { RealtimeChannel } from "@supabase/supabase-js";
import { canalVideollamada, type IceServer } from "../../../shared/videollamada";
import { supabase } from "./supabase";

export type CallRole = "psicologa" | "paciente";
export type CallStatus =
  | "esperando" // el otro aún no está en la sala
  | "conectando"
  | "conectado"
  | "reconectando"
  | "fallida" // no se ha podido recuperar en ~30 s
  | "finalizada"; // alguien ha colgado

export interface RemoteMedia {
  micOff: boolean;
  camOff: boolean;
}

interface PresenceInfo extends RemoteMedia {
  role: CallRole;
  sessionId: string;
}

export interface VideoCallOptions {
  appointmentId: string;
  role: CallRole;
  iceServers: IceServer[];
  forceRelay: boolean;
  localStream: MediaStream;
  debug?: boolean;
  onStatus: (status: CallStatus, detail?: { byRemote?: boolean; remoteLeft?: boolean }) => void;
  onRemoteStream: (stream: MediaStream | null) => void;
  onRemoteMedia: (media: RemoteMedia | null) => void;
  onChannelError: () => void; // no se ha podido entrar en el canal (permisos o red)
}

const RECOVER_MS = 30_000; // tiempo para recuperar la conexión antes de darla por perdida
const RESTART_RETRY_MS = 8_000;
const DISCONNECTED_GRACE_MS = 2_000;

export class VideoCall {
  private readonly opts: VideoCallOptions;
  private readonly polite: boolean;
  private readonly sessionId = crypto.randomUUID();
  private channel: RealtimeChannel | null = null;
  private pc: RTCPeerConnection | null = null;
  private remoteSession: string | null = null;
  private remoteStream: MediaStream | null = null;
  private makingOffer = false;
  private ignoreOffer = false;
  private settingRemoteAnswer = false;
  private status: CallStatus = "esperando";
  private recoverTimer: ReturnType<typeof setTimeout> | null = null;
  private restartTimer: ReturnType<typeof setInterval> | null = null;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private media: RemoteMedia;
  private subscribed = false;
  private destroyed = false;

  constructor(opts: VideoCallOptions) {
    this.opts = opts;
    this.polite = opts.role === "paciente";
    this.media = {
      micOff: !opts.localStream.getAudioTracks().some((t) => t.enabled),
      camOff: !opts.localStream.getVideoTracks().some((t) => t.enabled),
    };
    window.addEventListener("online", this.onOnline);
  }

  private log(...args: unknown[]) {
    if (this.opts.debug) console.debug("[videollamada]", ...args);
  }

  private setStatus(s: CallStatus, detail?: { byRemote?: boolean; remoteLeft?: boolean }) {
    if (this.destroyed) return;
    if (s === this.status && !detail) return;
    this.status = s;
    this.log("estado:", s);
    this.opts.onStatus(s, detail);
  }

  // ── Canal de señalización ────────────────────────────────────────────────
  async start(): Promise<void> {
    if (!supabase) throw new Error("Supabase no configurado");
    // Realtime Authorization: el canal privado se autoriza con el token del usuario.
    await supabase.realtime.setAuth();
    const ch = supabase.channel(canalVideollamada(this.opts.appointmentId), {
      config: { private: true, broadcast: { self: false }, presence: { key: this.sessionId } },
    });
    this.channel = ch;
    for (const event of ["offer", "answer", "ice-candidate", "colgar"] as const) {
      ch.on("broadcast", { event }, ({ payload }) => void this.onSignal(event, payload as Record<string, unknown>));
    }
    ch.on("presence", { event: "sync" }, () => this.onPresence());
    ch.subscribe((state) => {
      this.log("canal:", state);
      if (state === "SUBSCRIBED") {
        this.subscribed = true;
        void this.trackPresence();
        this.onPresence();
      } else if ((state === "CHANNEL_ERROR" || state === "TIMED_OUT") && !this.subscribed) {
        this.opts.onChannelError();
      }
    });
  }

  private trackPresence() {
    const info: PresenceInfo = { role: this.opts.role, sessionId: this.sessionId, ...this.media };
    return this.channel?.track(info);
  }

  private send(event: string, payload: Record<string, unknown>) {
    void this.channel?.send({
      type: "broadcast",
      event,
      payload: { ...payload, from: this.sessionId, to: this.remoteSession },
    });
  }

  // El otro participante según Presence (si tiene varias pestañas, la que ya
  // estaba conectada o, si no, la última en entrar).
  private remotePresence(): PresenceInfo | null {
    const state = (this.channel?.presenceState() ?? {}) as Record<string, PresenceInfo[]>;
    const others = Object.values(state).flat().filter((p) => p && p.role && p.role !== this.opts.role);
    if (!others.length) return null;
    return others.find((p) => p.sessionId === this.remoteSession) ?? others[others.length - 1];
  }

  private onPresence() {
    if (this.destroyed) return;
    const other = this.remotePresence();
    this.opts.onRemoteMedia(other ? { micOff: Boolean(other.micOff), camOff: Boolean(other.camOff) } : null);
    if (this.status === "finalizada" || this.status === "fallida") return;
    if (!other) {
      // Si el audio y el vídeo siguen fluyendo (p. ej. un corte breve de
      // Realtime), no se toca nada: manda el estado de ICE.
      if (this.pc && this.isIceConnected()) return;
      if (this.pc || this.remoteSession) this.closePeer();
      this.setStatus("esperando", { remoteLeft: Boolean(this.remoteSession) });
      return;
    }
    if (other.sessionId !== this.remoteSession || !this.pc) this.connectTo(other.sessionId);
  }

  // ── Conexión WebRTC ──────────────────────────────────────────────────────
  private isIceConnected() {
    const s = this.pc?.iceConnectionState;
    return s === "connected" || s === "completed";
  }

  private connectTo(remoteSession: string) {
    this.closePeer();
    this.remoteSession = remoteSession;
    this.setStatus("conectando");
    const pc = new RTCPeerConnection({
      iceServers: this.opts.iceServers as RTCIceServer[],
      iceTransportPolicy: this.opts.forceRelay ? "relay" : "all",
    });
    this.pc = pc;
    this.makingOffer = false;
    this.ignoreOffer = false;
    this.settingRemoteAnswer = false;
    this.remoteStream = new MediaStream();
    this.opts.onRemoteStream(this.remoteStream);

    for (const track of this.opts.localStream.getTracks()) pc.addTrack(track, this.opts.localStream);

    pc.ontrack = ({ track }) => {
      if (pc !== this.pc || !this.remoteStream) return;
      this.remoteStream.addTrack(track);
      // Algunos navegadores (Safari) necesitan volver a asignar el stream.
      this.opts.onRemoteStream(this.remoteStream);
    };
    pc.onnegotiationneeded = async () => {
      try {
        this.makingOffer = true;
        await pc.setLocalDescription();
        if (pc !== this.pc || !pc.localDescription) return;
        this.send(pc.localDescription.type, { description: pc.localDescription.toJSON() });
      } catch (e) {
        this.log("error al negociar", (e as Error).name);
      } finally {
        this.makingOffer = false;
      }
    };
    pc.onicecandidate = ({ candidate }) => {
      if (pc !== this.pc) return;
      this.send("ice-candidate", { candidate: candidate ? candidate.toJSON() : null });
    };
    pc.oniceconnectionstatechange = () => this.onIceState(pc);
    this.startRecoverTimer();
  }

  private onIceState(pc: RTCPeerConnection) {
    if (pc !== this.pc) return;
    const s = pc.iceConnectionState;
    this.log("ice:", s);
    if (s === "connected" || s === "completed") {
      this.clearRecovery();
      this.setStatus("conectado");
    } else if (s === "disconnected") {
      // Suele volver solo en un par de segundos; si no, ICE restart.
      this.setStatus("reconectando");
      this.startRecoverTimer();
      if (this.graceTimer) clearTimeout(this.graceTimer);
      this.graceTimer = setTimeout(() => {
        if (this.pc === pc && pc.iceConnectionState === "disconnected") this.restartIce();
      }, DISCONNECTED_GRACE_MS);
    } else if (s === "failed") {
      this.setStatus("reconectando");
      this.startRecoverTimer();
      this.restartIce();
    }
  }

  private restartIce() {
    const pc = this.pc;
    if (!pc || this.destroyed) return;
    // Si el otro ya no está en la sala, no tiene sentido reintentar.
    if (!this.remotePresence()) {
      this.closePeer();
      this.setStatus("esperando", { remoteLeft: true });
      return;
    }
    this.log("ICE restart");
    try { pc.restartIce(); } catch { /* navegador antiguo */ }
    if (!this.restartTimer) {
      this.restartTimer = setInterval(() => {
        if (this.pc !== pc || this.isIceConnected()) return;
        this.log("ICE restart (reintento)");
        try { pc.restartIce(); } catch { /* navegador antiguo */ }
      }, RESTART_RETRY_MS);
    }
  }

  private onOnline = () => {
    if (this.pc && !this.isIceConnected()) this.restartIce();
  };

  private startRecoverTimer() {
    if (this.recoverTimer) return;
    this.recoverTimer = setTimeout(() => {
      this.recoverTimer = null;
      if (this.isIceConnected() || this.destroyed) return;
      this.closePeer();
      this.setStatus("fallida");
    }, RECOVER_MS);
  }

  private clearRecovery() {
    if (this.recoverTimer) clearTimeout(this.recoverTimer);
    if (this.restartTimer) clearInterval(this.restartTimer);
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.recoverTimer = this.restartTimer = this.graceTimer = null;
  }

  private async onSignal(event: string, payload: Record<string, unknown>) {
    if (this.destroyed) return;
    const from = typeof payload.from === "string" ? payload.from : null;
    if (!from || from === this.sessionId) return;
    if (payload.to && payload.to !== this.sessionId) return; // para otra pestaña

    if (event === "colgar") {
      if (from !== this.remoteSession) return;
      this.closePeer();
      this.setStatus("finalizada", { byRemote: true });
      return;
    }
    if (this.status === "finalizada" || this.status === "fallida") return;

    // Una oferta de una sesión nueva del otro (ha recargado la página, o nos ha
    // visto antes que nosotros a él): se empieza una conexión nueva.
    if (from !== this.remoteSession) {
      if (event !== "offer") return;
      this.connectTo(from);
    }
    const pc = this.pc;
    if (!pc) return;

    try {
      if (event === "offer" || event === "answer") {
        const description = payload.description as RTCSessionDescriptionInit | undefined;
        if (!description?.type) return;
        const readyForOffer = !this.makingOffer && (pc.signalingState === "stable" || this.settingRemoteAnswer);
        const collision = description.type === "offer" && !readyForOffer;
        this.ignoreOffer = !this.polite && collision;
        if (this.ignoreOffer) return;
        this.settingRemoteAnswer = description.type === "answer";
        await pc.setRemoteDescription(description);
        this.settingRemoteAnswer = false;
        if (description.type === "offer") {
          await pc.setLocalDescription();
          if (pc === this.pc && pc.localDescription) {
            this.send("answer", { description: pc.localDescription.toJSON() });
          }
        }
      } else if (event === "ice-candidate") {
        const candidate = payload.candidate as RTCIceCandidateInit | null | undefined;
        try {
          await pc.addIceCandidate(candidate ?? undefined);
        } catch (e) {
          if (!this.ignoreOffer) this.log("candidato rechazado", (e as Error).name);
        }
      }
    } catch (e) {
      this.settingRemoteAnswer = false;
      this.log("error de señalización", (e as Error).name);
    }
  }

  // ── Controles ────────────────────────────────────────────────────────────
  setMic(on: boolean) {
    for (const t of this.opts.localStream.getAudioTracks()) t.enabled = on;
    this.media = { ...this.media, micOff: !on };
    void this.trackPresence();
  }

  setCam(on: boolean) {
    for (const t of this.opts.localStream.getVideoTracks()) t.enabled = on;
    this.media = { ...this.media, camOff: !on };
    void this.trackPresence();
  }

  // Cambia la pista de vídeo (cámara frontal ↔ trasera) sin renegociar.
  async replaceVideoTrack(track: MediaStreamTrack) {
    const sender = this.pc?.getSenders().find((s) => s.track?.kind === "video");
    if (sender) await sender.replaceTrack(track);
  }

  hangUp() {
    if (this.remoteSession) this.send("colgar", {});
    this.closePeer();
    this.setStatus("finalizada");
  }

  private closePeer() {
    this.clearRecovery();
    if (this.pc) {
      const pc = this.pc;
      this.pc = null;
      pc.ontrack = pc.onnegotiationneeded = pc.onicecandidate = pc.oniceconnectionstatechange = null;
      try { pc.close(); } catch { /* ya cerrada */ }
    }
    this.remoteSession = null;
    if (this.remoteStream) {
      for (const t of this.remoteStream.getTracks()) t.stop();
      this.remoteStream = null;
      this.opts.onRemoteStream(null);
    }
  }

  // Libera todo (al colgar, salir de la página o cerrar la pestaña).
  destroy() {
    if (this.destroyed) return;
    this.closePeer();
    this.destroyed = true;
    window.removeEventListener("online", this.onOnline);
    const ch = this.channel;
    this.channel = null;
    if (ch) {
      void ch.untrack().catch(() => {});
      void supabase?.removeChannel(ch);
    }
  }
}

// ── API del servidor ───────────────────────────────────────────────────────
export type PrepareResult =
  | {
      ok: true;
      role: CallRole;
      otherName: string;
      iceServers: IceServer[];
      relayDebugAllowed: boolean;
    }
  | { ok: false; code: string; message: string };

async function accessToken(): Promise<string> {
  const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
  return data.session?.access_token ?? "";
}

export async function prepararVideollamada(appointmentId: string): Promise<PrepareResult> {
  const fallback = "No se ha podido preparar la videollamada, inténtalo de nuevo.";
  try {
    const resp = await fetch("/api/videollamada/ice-servers", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await accessToken()}` },
      body: JSON.stringify({ appointmentId }),
    });
    const body = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
    if (resp.ok && body.success && Array.isArray(body.iceServers)) {
      return {
        ok: true,
        role: body.role as CallRole,
        otherName: String(body.otherName ?? ""),
        iceServers: body.iceServers as IceServer[],
        relayDebugAllowed: Boolean(body.relayDebugAllowed),
      };
    }
    return { ok: false, code: String(body.code ?? "error"), message: String(body.message ?? fallback) };
  } catch {
    return { ok: false, code: "network", message: fallback };
  }
}

// Al colgar. `keepalive` para que llegue aunque se esté cerrando la pestaña.
export async function finalizarVideollamada(appointmentId: string): Promise<void> {
  try {
    await fetch("/api/videollamada/finalizar", {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await accessToken()}` },
      body: JSON.stringify({ appointmentId }),
    });
  } catch {
    /* no es crítico */
  }
}

// ── Cámara y micrófono ─────────────────────────────────────────────────────
export type MediaErrorKind = "denegado" | "sin_dispositivos" | "en_uso" | "no_soportado" | "otro";

export type MediaResult =
  | { ok: true; stream: MediaStream; audioOnly: boolean; audioOnlyReason?: "sin_camara" | "camara_en_uso" }
  | { ok: false; kind: MediaErrorKind };

const AUDIO: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
export const videoConstraints = (facingMode: "user" | "environment" = "user"): MediaTrackConstraints => ({
  width: { ideal: 1280, max: 1280 },
  height: { ideal: 720, max: 720 },
  frameRate: { ideal: 30, max: 30 },
  facingMode: { ideal: facingMode },
});

function errorKind(e: unknown): MediaErrorKind {
  const name = (e as { name?: string })?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") return "denegado";
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") return "sin_dispositivos";
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") return "en_uso";
  return "otro";
}

// Pide cámara y micrófono. Si no hay cámara (o la usa otra app) pero sí
// micrófono, se puede entrar solo con audio.
export async function pedirCamaraYMicro(): Promise<MediaResult> {
  if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") {
    return { ok: false, kind: "no_soportado" };
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO, video: videoConstraints("user") });
    return { ok: true, stream, audioOnly: false };
  } catch (e) {
    const kind = errorKind(e);
    if (kind === "denegado") return { ok: false, kind };
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO, video: false });
      return { ok: true, stream, audioOnly: true, audioOnlyReason: kind === "en_uso" ? "camara_en_uso" : "sin_camara" };
    } catch (e2) {
      return { ok: false, kind: errorKind(e2) === "denegado" ? "denegado" : kind };
    }
  }
}

export function stopStream(stream: MediaStream | null | undefined) {
  for (const t of stream?.getTracks() ?? []) t.stop();
}
