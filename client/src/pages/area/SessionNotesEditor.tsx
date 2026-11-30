import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, CloudOff, Loader2, NotebookPen } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { supabase, type Appointment, type Profile, type SessionNotes } from "@/lib/supabase";
import { formatDayTitle, formatTime } from "./format";
import { nextSession, previousSession } from "./sessionNotes";

// Notas de una sesión (las de la sesión y las de la próxima), con guardado
// automático, borrador local y aviso de conflictos. Lo usan la página de la
// sesión (/panel/sesion/<cita>) y el panel de notas de la videollamada, así
// que las dos guardan exactamente igual.

export const MAX_NOTES = 50000; // por campo; mismo límite que la base de datos (appointment_notes)
const AUTOSAVE_MS = 1500; // se guarda al dejar de escribir este tiempo
const RETRY_MS = 5000;

// Borrador local mientras hay cambios sin guardar: si se cierra la pestaña o
// el móvil la descarta, se recupera al volver. Se borra al guardarse y al
// cerrar sesión (AuthContext). `base` = lo que había guardado al empezar a
// escribir, para no pisar cambios hechos después desde otro dispositivo.
export const DRAFT_PREFIX = "siloz:notas-borrador:";
type Draft = { notes: string; next: string; base: { notes: string; next: string }; at: string };
const readDraft = (id: string): Draft | null => {
  try { return JSON.parse(localStorage.getItem(DRAFT_PREFIX + id) || "null"); } catch { return null; }
};
const writeDraft = (id: string, d: Draft) => {
  try { localStorage.setItem(DRAFT_PREFIX + id, JSON.stringify(d)); } catch { /* sin almacenamiento */ }
};
const clearDraft = (id: string) => {
  try { localStorage.removeItem(DRAFT_PREFIX + id); } catch { /* sin almacenamiento */ }
};

type SaveState =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "saving" }
  | { kind: "saved"; at: Date }
  | { kind: "offline" }
  | { kind: "error" };

function SaveStatus({ state, dirty }: { state: SaveState; dirty: boolean }) {
  const base = "flex items-center gap-1.5 text-sm";
  if (state.kind === "saving") return <span className={`${base} text-muted-foreground`}><Loader2 className="size-4 animate-spin" /> Guardando…</span>;
  if (state.kind === "offline") return <span className={`${base} text-amber-700`}><CloudOff className="size-4" /> Sin conexión: se guardará al volver</span>;
  if (state.kind === "error") return <span className={`${base} text-destructive`}><AlertTriangle className="size-4" /> No se pudo guardar. Reintentando…</span>;
  if (dirty) return <span className={`${base} text-muted-foreground`}>Cambios sin guardar…</span>;
  if (state.kind === "saved") {
    const hh = state.at.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
    return <span className={`${base} text-primary`}><Check className="size-4" /> Guardado a las {hh}</span>;
  }
  return <span className={`${base} text-muted-foreground`}>Se guarda solo mientras escribes.</span>;
}

export function useSessionNotes(id: string) {
  const [appointment, setAppointment] = useState<Appointment | null>(null);
  const [patient, setPatient] = useState<Profile | null>(null);
  const [all, setAll] = useState<Appointment[]>([]);
  const [notesMap, setNotesMap] = useState<Map<string, SessionNotes>>(new Map());
  const [state, setState] = useState<"loading" | "ready" | "notfound" | "error">("loading");
  const [notes, setNotes] = useState("");
  const [nextNotes, setNextNotes] = useState("");
  const [saveState, setSaveState] = useState<SaveState>({ kind: "idle" });
  // Lo último guardado en la base de datos (recortado) y lo que hay escrito ahora.
  const saved = useRef({ notes: "", next: "" });
  const latest = useRef({ notes: "", next: "" });
  latest.current = { notes, next: nextNotes };
  const saving = useRef(false);
  const again = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Borrador de este dispositivo que no se recupera solo (las notas cambiaron en otro sitio).
  const [conflict, setConflict] = useState<Draft | null>(null);

  const load = useCallback(async () => {
    if (!supabase) return;
    setState("loading");
    const { data: a, error } = await supabase.from("appointments").select("*").eq("id", id).maybeSingle();
    if (error) return setState("error");
    if (!a) return setState("notfound");
    const appt = a as Appointment;
    const [p, list] = await Promise.all([
      supabase.from("profiles").select("*").eq("id", appt.patient_id).maybeSingle(),
      supabase.from("appointments").select("*").eq("patient_id", appt.patient_id).order("starts_at"),
    ]);
    if (p.error || list.error) return setState("error");
    const appts = (list.data as Appointment[]) ?? [];
    const n = await supabase
      .from("appointment_notes")
      .select("appointment_id, notes, next_notes")
      .in("appointment_id", appts.map((x) => x.id));
    if (n.error) return setState("error");
    const map = new Map(((n.data as SessionNotes[]) ?? []).map((x) => [x.appointment_id, x]));
    setAppointment(appt);
    setPatient((p.data as Profile | null) ?? null);
    setAll(appts);
    setNotesMap(map);
    const server = { notes: map.get(appt.id)?.notes ?? "", next: map.get(appt.id)?.next_notes ?? "" };
    saved.current = server;
    setNotes(server.notes);
    setNextNotes(server.next);
    // ¿Quedó algo sin guardar en este dispositivo?
    const draft = readDraft(appt.id);
    if (draft && (draft.notes.trim() !== server.notes || draft.next.trim() !== server.next)) {
      if (draft.base.notes === server.notes && draft.base.next === server.next) {
        setNotes(draft.notes);
        setNextNotes(draft.next);
        toast.info("Se han recuperado notas que no llegaron a guardarse. Se guardan ahora.");
      } else {
        setConflict(draft);
      }
    } else if (draft) {
      clearDraft(appt.id);
    }
    setState("ready");
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  const isDirty = () =>
    latest.current.notes.trim() !== saved.current.notes || latest.current.next.trim() !== saved.current.next;
  const dirty = state === "ready" && (notes.trim() !== saved.current.notes || nextNotes.trim() !== saved.current.next);

  // Guarda lo último escrito. Nunca hay dos guardados a la vez: si llega un
  // cambio mientras se guarda, se vuelve a guardar al terminar.
  const saveNow = useCallback(async (): Promise<boolean> => {
    if (retryTimer.current) { clearTimeout(retryTimer.current); retryTimer.current = null; }
    if (saving.current) { again.current = true; return false; }
    const row = { appointment_id: id, notes: latest.current.notes.trim(), next_notes: latest.current.next.trim() };
    if (row.notes === saved.current.notes && row.next_notes === saved.current.next) return true;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setSaveState({ kind: "offline" });
      return false;
    }
    saving.current = true;
    setSaveState({ kind: "saving" });
    const { error } = row.notes || row.next_notes
      ? await supabase!.from("appointment_notes").upsert(row)
      : await supabase!.from("appointment_notes").delete().eq("appointment_id", id);
    saving.current = false;
    if (error) {
      setSaveState({ kind: navigator.onLine === false ? "offline" : "error" });
      retryTimer.current = setTimeout(() => { void saveNow(); }, RETRY_MS);
      return false;
    }
    saved.current = { notes: row.notes, next: row.next_notes };
    setNotesMap((m) => new Map(m).set(id, row));
    setSaveState({ kind: "saved", at: new Date() });
    if (again.current) {
      again.current = false;
      return saveNow();
    }
    if (!isDirty()) clearDraft(id);
    return true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Al escribir: borrador local al momento y guardado al dejar de escribir.
  useEffect(() => {
    if (state !== "ready" || !isDirty()) return;
    const prev = readDraft(id);
    writeDraft(id, { notes, next: nextNotes, base: prev?.base ?? { ...saved.current }, at: new Date().toISOString() });
    setSaveState((s) => (s.kind === "saving" || s.kind === "offline" || s.kind === "error" ? s : { kind: "pending" }));
    const t = setTimeout(() => { void saveNow(); }, AUTOSAVE_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes, nextNotes, state, id, saveNow]);

  // Al recuperar la conexión, al ocultar la pestaña (cambiar de app en el
  // móvil), al salir o al cerrar el panel: se guarda en ese momento.
  useEffect(() => {
    const flush = () => { if (isDirty()) void saveNow(); };
    const onVisibility = () => { if (document.visibilityState === "hidden") flush(); };
    window.addEventListener("online", flush);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("online", flush);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      if (retryTimer.current) clearTimeout(retryTimer.current);
      flush();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saveNow]);

  // Aviso al cerrar la pestaña con cambios sin guardar.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const useDraft = () => {
    if (!conflict) return;
    setNotes(conflict.notes); setNextNotes(conflict.next);
    writeDraft(id, { ...conflict, base: { ...saved.current } });
    setConflict(null);
  };
  const discardDraft = () => { clearDraft(id); setConflict(null); };

  const prev = appointment ? previousSession(all, appointment) : undefined;
  const next = appointment ? nextSession(all, appointment) : undefined;

  return {
    id, state, appointment, patient, all, prev, next, notesMap,
    notes, setNotes, nextNotes, setNextNotes,
    saveState, dirty, saved, saveNow, isDirty,
    conflict, useDraft, discardDraft,
  };
}

export type SessionNotesState = ReturnType<typeof useSessionNotes>;

// Formulario de notas: «Para esta sesión» (lo que se apuntó en la anterior),
// conflicto de borrador, los dos campos y el estado del guardado.
// `compact`: versión para el panel de la videollamada (menos alto, sin textos de ayuda largos).
export function SessionNotesForm({ s, compact = false }: { s: SessionNotesState; compact?: boolean }) {
  const { appointment, prev, next, notesMap, conflict } = s;
  if (!appointment) return null;
  const inherited = prev ? notesMap.get(prev.id)?.next_notes.trim() ?? "" : "";
  const shortDate = (a: Appointment) => `${formatDayTitle(a.starts_at)}, ${formatTime(a.starts_at)}`;
  const idNotes = compact ? "call-session-notes" : "session-notes";
  const idNext = compact ? "call-next-notes" : "next-notes";

  return (
    <div className={cn("flex flex-col", compact ? "gap-4" : "gap-6")}>
      <section className={cn("rounded-2xl border border-primary/30 bg-primary/10", compact ? "p-3" : "p-4")}>
        <p className="flex items-center gap-2 font-medium text-foreground">
          <NotebookPen className="size-4 text-primary" /> Para esta sesión
        </p>
        {!prev ? (
          <p className="mt-1 text-sm text-muted-foreground">Es su primera sesión: no hay notas de una sesión anterior.</p>
        ) : inherited ? (
          <>
            <p className="mt-1 text-xs text-muted-foreground">Lo que apuntaste en la sesión anterior ({shortDate(prev)}):</p>
            <p className={cn("mt-2 whitespace-pre-line text-foreground", compact && "max-h-40 overflow-y-auto text-sm")}>{inherited}</p>
          </>
        ) : (
          <p className="mt-1 text-sm text-muted-foreground">
            No dejaste notas para esta sesión en la anterior ({shortDate(prev)}).
          </p>
        )}
      </section>

      {conflict && (
        <div role="alert" className="flex flex-col gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <p>
            <strong>Hay notas de este dispositivo que no llegaron a guardarse</strong> ({new Date(conflict.at).toLocaleString("es-ES")}),
            pero desde entonces las notas se han cambiado en otro sitio. ¿Qué quieres conservar?
          </p>
          <div className="max-h-40 overflow-y-auto whitespace-pre-line rounded-md border border-amber-200 bg-white/70 p-2 text-xs">
            {conflict.notes || "—"}{conflict.next ? `\n\nPara la próxima: ${conflict.next}` : ""}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={s.useDraft}>Usar el borrador</Button>
            <Button size="sm" variant="ghost" onClick={s.discardDraft}>Descartarlo</Button>
          </div>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <Label htmlFor={idNotes}>Notas de la sesión</Label>
        <Textarea id={idNotes} rows={compact ? 10 : 8} className={compact ? "min-h-48" : "min-h-40"} maxLength={MAX_NOTES} value={s.notes}
          onChange={(e) => s.setNotes(e.target.value)}
          placeholder="Qué se ha trabajado, cómo ha ido, cosas importantes…" />
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor={idNext}>Notas para la próxima sesión</Label>
        <Textarea id={idNext} rows={compact ? 4 : 5} className={compact ? "min-h-24" : "min-h-28"} maxLength={MAX_NOTES} value={s.nextNotes}
          onChange={(e) => s.setNextNotes(e.target.value)}
          placeholder="Objetivos para la siguiente, qué retomar, tareas que le has propuesto…" />
        <p className="text-xs text-muted-foreground">
          {!compact && (next
            ? `Aparecerán en su próxima cita (${shortDate(next)}). `
            : "Aparecerán en su próxima cita en cuanto se reserve, la reserves tú o el paciente. ")}
          Solo las ves tú: el paciente no.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3" aria-live="polite">
        <SaveStatus state={s.saveState} dirty={s.dirty} />
        <Button onClick={() => void s.saveNow()} disabled={!s.dirty || s.saveState.kind === "saving"} variant="outline" size={compact ? "sm" : "default"} className="rounded-full">
          Guardar ahora
        </Button>
      </div>
    </div>
  );
}
