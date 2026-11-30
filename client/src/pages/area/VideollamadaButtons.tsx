import { useEffect, useState, type MouseEvent } from "react";
import { useLocation } from "wouter";
import { Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { supabase, type Appointment } from "@/lib/supabase";
import { dentroDeVentana, llamadaEnCurso } from "../../../../shared/videollamada";

// Botones para entrar en la videollamada de una cita (/videollamada/<cita>).
// Quién puede entrar y cuándo lo decide el servidor; aquí solo se pinta.

function useNavLink(to: string) {
  const [, setLocation] = useLocation();
  return {
    href: to,
    onClick: (e: MouseEvent<HTMLAnchorElement>) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      setLocation(to);
    },
  };
}

// `newTab`: desde la página de la sesión se abre en otra pestaña, para tener
// a la vez la llamada y las notas (que se siguen guardando solas).
export function IniciarVideollamadaButton({ appointmentId, className, newTab = false }: {
  appointmentId: string; className?: string; newTab?: boolean;
}) {
  const to = `/videollamada/${appointmentId}`;
  const link = useNavLink(to);
  return (
    <Button asChild className={className ?? "w-full rounded-full"}>
      {newTab
        ? <a href={to} target="_blank" rel="noopener"><Video className="size-4" /> Iniciar videollamada</a>
        : <a {...link}><Video className="size-4" /> Iniciar videollamada</a>}
    </Button>
  );
}

// Citas del paciente con una videollamada iniciada por la psicóloga (y sin
// colgar). Se vuelve a mirar cada 30 s mientras la página está abierta.
export function useVideollamadasEnCurso(enabled: boolean): { active: Set<string>; now: number } {
  const [active, setActive] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled || !supabase) return;
    let cancelled = false;
    const load = async () => {
      setNow(Date.now());
      const { data } = await supabase!.from("videollamadas").select("appointment_id, started_at, ended_at").is("ended_at", null);
      if (cancelled) return;
      const rows = (data as Array<{ appointment_id: string; started_at: string; ended_at: string | null }> | null) ?? [];
      setActive(new Set(rows.filter((r) => llamadaEnCurso(r)).map((r) => r.appointment_id)));
    };
    void load();
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 30_000);
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled]);
  return { active, now };
}

export function EntrarVideollamadaButton({ appointment, started, now }: {
  appointment: Appointment; started: boolean; now: number;
}) {
  const link = useNavLink(`/videollamada/${appointment.id}`);
  const enabled = started || dentroDeVentana(appointment, now);
  if (!enabled) {
    return (
      <div className="flex flex-col items-start gap-1 sm:items-end">
        <Button disabled size="sm" className="rounded-full"><Video className="size-4" /> Entrar en la videollamada</Button>
        <span className="text-xs text-muted-foreground">Disponible 10 minutos antes de tu sesión</span>
      </div>
    );
  }
  return (
    <Button asChild size="sm" className="rounded-full">
      <a {...link}><Video className="size-4" /> Entrar en la videollamada</a>
    </Button>
  );
}
