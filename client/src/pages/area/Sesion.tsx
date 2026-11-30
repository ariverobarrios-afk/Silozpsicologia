import { useEffect, type MouseEvent } from "react";
import { useLocation, useRoute } from "wouter";
import { ArrowLeft, ChevronLeft, ChevronRight, User, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { AppointmentItem } from "./AppointmentItem";
import { HighlightsPanel } from "./HighlightsPanel";
import { TasksPanel } from "./TasksPanel";
import { AreaLayout, RequireRole } from "./AreaLayout";
import { SessionNotesForm, useSessionNotes } from "./SessionNotesEditor";

// Página de una sesión (/panel/sesion/<id de la cita>): aquí se gestiona todo
// lo de la sesión: sus notas y las notas para la próxima (que la siguiente
// cita del paciente hereda la reserve quien la reserve), los highlights con
// IA y las tareas para el paciente.

function SesionContent({ id }: { id: string }) {
  const [, setLocation] = useLocation();
  const notesState = useSessionNotes(id);
  const { state, appointment, patient, prev, next, saveNow, isDirty, saved } = notesState;

  useEffect(() => {
    if (state === "ready") window.scrollTo({ top: 0 });
  }, [state]);

  // Al navegar dentro de la app se guarda antes; solo se pregunta si no se ha podido.
  const go = async (to: string) => {
    if (isDirty()) {
      await saveNow();
      if (isDirty() && !window.confirm("No se han podido guardar los últimos cambios de las notas (se conservan como borrador en este dispositivo). ¿Salir igualmente?")) return;
    }
    setLocation(to);
  };
  // Enlaces de verdad (se pueden abrir en otra pestaña); el clic normal
  // navega dentro de la app y avisa si hay notas sin guardar.
  const link = (to: string) => ({
    href: to,
    onClick: (e: MouseEvent<HTMLAnchorElement>) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      void go(to);
    },
  });


  if (state === "loading") {
    return (
      <AreaLayout title="Sesión">
        <Spinner className="size-6 text-primary" />
      </AreaLayout>
    );
  }
  if (state !== "ready" || !appointment) {
    return (
      <AreaLayout title="Sesión">
        <p className="mb-4 text-muted-foreground">
          {state === "notfound" ? "Esta cita no existe (puede que se haya borrado)." : "No se pudo cargar la sesión. Recarga la página."}
        </p>
        <Button variant="outline" onClick={() => setLocation("/panel")}>
          <ArrowLeft className="size-4" /> Volver a la agenda
        </Button>
      </AreaLayout>
    );
  }

  const name = patient?.full_name || patient?.email || "Paciente";

  return (
    <AreaLayout title={name}>
      <div className="flex max-w-3xl flex-col gap-6">
        <div className="-mt-2 flex flex-wrap items-center gap-2 md:-mt-4">
          <Button asChild variant="ghost" size="sm" className="-ml-3">
            <a {...link("/panel")}><ArrowLeft className="size-4" /> Agenda</a>
          </Button>
          <Button asChild variant="ghost" size="sm">
            <a {...link(`/panel#paciente/${appointment.patient_id}`)}><User className="size-4" /> Ficha del paciente</a>
          </Button>
        </div>

        <ul><AppointmentItem appointment={appointment} /></ul>

        {appointment.status !== "cancelada" && (
          // Las notas también se pueden escribir dentro de la videollamada (panel «Notas»).
          <Button asChild className="self-start rounded-full">
            <a {...link(`/videollamada/${appointment.id}`)}><Video className="size-4" /> Iniciar videollamada</a>
          </Button>
        )}

        <SessionNotesForm s={notesState} />

        <HighlightsPanel appointmentId={appointment.id} patientId={appointment.patient_id}
          saved={saved.current}
          ensureSaved={async () => { await saveNow(); return !isDirty(); }} />

        <TasksPanel appointmentId={appointment.id} />

        {(prev || next) && (
          <nav className="flex flex-wrap justify-between gap-2 border-t border-border pt-4">
            {prev ? (
              <Button asChild variant="ghost" size="sm">
                <a {...link(`/panel/sesion/${prev.id}`)}><ChevronLeft className="size-4" /> Sesión anterior</a>
              </Button>
            ) : <span />}
            {next && (
              <Button asChild variant="ghost" size="sm">
                <a {...link(`/panel/sesion/${next.id}`)}>Sesión siguiente <ChevronRight className="size-4" /></a>
              </Button>
            )}
          </nav>
        )}
      </div>
    </AreaLayout>
  );
}

export default function Sesion() {
  const [, params] = useRoute("/panel/sesion/:id");
  return (
    <RequireRole role="admin">
      {params?.id ? <SesionContent key={params.id} id={params.id} /> : null}
    </RequireRole>
  );
}
