import { useEffect, useMemo, useState, type FormEvent } from "react";
import { format } from "date-fns";
import { es } from "date-fns/locale";
import { AlertTriangle, CalendarIcon, NotebookPen, Sparkles, Ticket, TicketCheck } from "lucide-react";
import { useLocation } from "wouter";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  STATUS_LABEL,
  supabase,
  type Appointment,
  type AgendaEvent,
  type AppointmentStatus,
  type Bono,
  type ProcessType,
  type Profile,
  type SessionType,
} from "@/lib/supabase";
import { BONO, PROCESS_LABEL, SESSION_TYPES, bonoRemaining, bonoSessionNumber, euros, overdueDebts, tariffPrice } from "@/lib/tariffs";
import { fromInputs, toTimeInput } from "./format";
import { IniciarVideollamadaButton } from "./VideollamadaButtons";
import { PaymentDialog, PaymentFields, newPaymentInput, paymentInputError, registerPayment, type PaymentInput } from "./PaymentDialog";

// Las sesiones solo empiezan en punto o a y media.
export const TIME_SLOTS = Array.from({ length: 32 }, (_, i) => {
  const minutes = 7 * 60 + i * 30; // 07:00 … 22:30
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${minutes % 60 === 0 ? "00" : "30"}`;
});

export function AppointmentDialog({
  patients,
  appointments,
  events = [],
  bonos,
  appointment,
  defaultPatientId,
  defaultDate,
  defaultTime,
  onClose,
  onSaved,
  onRefresh,
}: {
  patients: Profile[];
  appointments: Appointment[];
  events?: AgendaEvent[]; // para avisar si la cita choca con un evento
  bonos: Bono[];
  appointment: Appointment | null;
  defaultPatientId?: string;
  defaultDate?: Date;
  defaultTime?: string;
  onClose: () => void;
  onSaved: () => void;
  onRefresh: () => Promise<void>; // recargar datos sin cerrar el diálogo
}) {
  const [patientId, setPatientId] = useState(appointment?.patient_id ?? defaultPatientId ?? "");
  const [date, setDate] = useState<Date | undefined>(
    appointment ? new Date(appointment.starts_at) : defaultDate
  );
  const [calendarOpen, setCalendarOpen] = useState(false);
  const initialTime = appointment ? toTimeInput(appointment.starts_at) : defaultTime ?? "";
  // Una cita antigua a una hora fuera de franja obliga a elegir una válida.
  const [time, setTime] = useState(TIME_SLOTS.includes(initialTime) ? initialTime : "");
  const [duration, setDuration] = useState(String(appointment?.duration_minutes ?? 50));
  const [status, setStatus] = useState<AppointmentStatus>(appointment?.status ?? "programada");
  const [sessionType, setSessionType] = useState<SessionType | "">(appointment?.session_type ?? "");
  const [bonoId, setBonoId] = useState<string>(appointment?.bono_id ?? "");
  const [paid, setPaid] = useState(Boolean(appointment?.paid_at));
  const [processType, setProcessType] = useState<ProcessType | "">("");
  const [busy, setBusy] = useState(false);
  const [sellingBono, setSellingBono] = useState(false);
  // Aplicar a esta cita ya guardada la tarifa actual del paciente.
  const [repriced, setRepriced] = useState(false);
  const [bonoPaidNow, setBonoPaidNow] = useState(false);
  // Datos del cobro cuando se marca como pagada aquí (esta cita o el bono vendido).
  const [payment, setPayment] = useState<PaymentInput>(newPaymentInput);
  const [bonoPayment, setBonoPayment] = useState<PaymentInput>(newPaymentInput);
  const [payingDebt, setPayingDebt] = useState<{ kind: "bono" | "cita"; id: string; label: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [, setLocation] = useLocation();

  const patient = patients.find((p) => p.id === patientId);

  // ¿Es la primera sesión? (ninguna otra cita no cancelada de este paciente)
  const isFirst = useMemo(
    () =>
      Boolean(patientId) &&
      !appointments.some(
        (a) => a.patient_id === patientId && a.status !== "cancelada" && a.id !== appointment?.id
      ),
    [appointments, patientId, appointment]
  );

  // Solo puede haber una primera sesión (no cancelada) por paciente.
  const hasOtherFirst = useMemo(
    () =>
      appointments.some(
        (a) =>
          a.patient_id === patientId &&
          a.session_type === "primera" &&
          a.status !== "cancelada" &&
          a.id !== appointment?.id
      ),
    [appointments, patientId, appointment]
  );

  // Bonos del paciente con sesiones libres (más el de esta cita, si ya usa uno).
  const usableBonos = useMemo(
    () =>
      bonos
        .filter((b) => b.patient_id === patientId)
        .filter((b) => b.id === appointment?.bono_id || bonoRemaining(b, appointments) > 0)
        .sort((a, b) => a.created_at.localeCompare(b.created_at)),
    [bonos, patientId, appointments, appointment]
  );

  // Al elegir paciente en una cita nueva, proponer la tarifa adecuada:
  // bono con sesiones libres → primera sesión → tarifa de su proceso.
  // (Quien ya tiene un bono sin ninguna cita registrada viene de antes: su
  // primera cita aquí no es su primera sesión y se descuenta del bono.)
  useEffect(() => {
    if (appointment || !patientId) return;
    setProcessType(patient?.process_type ?? "");
    if (usableBonos.length > 0) {
      setSessionType("bono");
      setBonoId(usableBonos[0].id);
    } else if (isFirst) {
      setSessionType("primera");
    } else {
      setSessionType(patient?.process_type === "pareja" ? "pareja" : "individual");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patientId]);

  // Una cita marcada como pagada ya está cobrada: no se puede pasar a un bono
  // (ni vendiendo uno nuevo) sin desmarcar antes "Pagada".
  const paidBlocksBono = paid && sessionType !== "bono";

  // Si la cita ya estaba guardada con un bono, esa sesión ya está descontada.
  const consumedBono =
    appointment?.bono_id && appointment.status !== "cancelada"
      ? bonos.find((b) => b.id === appointment.bono_id) ?? null
      : null;
  const consumedNumber = appointment ? bonoSessionNumber(appointment, appointments) : null;

  // Eventos de la agenda que se solapan con la hora elegida.
  const clashingEvents = useMemo(() => {
    if (!date || !time) return [];
    const start = new Date(fromInputs(format(date, "yyyy-MM-dd"), time)).getTime();
    const end = start + (Number(duration) || 0) * 60_000;
    return events.filter((ev) => {
      const evStart = new Date(ev.starts_at).getTime();
      return evStart < end && evStart + ev.duration_minutes * 60_000 > start;
    });
  }, [events, date, time, duration]);

  // Lo que el paciente ya debe (sin contar esta cita, que tiene su propio interruptor).
  const debts = patientId
    ? overdueDebts(patientId, appointments, bonos).filter((d) => d.id !== appointment?.id)
    : [];

  const markDebtPaid = (kind: "bono" | "cita", id: string, label: string) => setPayingDebt({ kind, id, label });

  // Vender un bono al paciente y descontar de él esta misma cita.
  const sellBono = async () => {
    const payErr = bonoPaidNow ? paymentInputError(bonoPayment) : null;
    if (payErr) {
      toast.error(payErr);
      return;
    }
    setBusy(true);
    const { data, error } = await supabase!
      .from("bonos")
      .insert({
        patient_id: patientId,
        sessions_total: BONO.sessions,
        price_cents: BONO.price_cents,
      })
      .select()
      .single();
    if (error || !data) {
      setBusy(false);
      toast.error("No se pudo registrar el bono.");
      return;
    }
    if (bonoPaidNow) await registerPayment("bono", (data as Bono).id, bonoPayment);
    await onRefresh();
    setBusy(false);
    setSellingBono(false);
    setSessionType("bono");
    setBonoId((data as Bono).id);
    toast.success("Bono registrado. Esta cita se descontará de él al guardar.");
  };

  const needsProcess = Boolean(patient) && !patient?.process_type;

  // Si Silvia cambia el tipo de proceso, ajustar la tarifa normal propuesta.
  useEffect(() => {
    if (processType && (sessionType === "individual" || sessionType === "pareja")) {
      setSessionType(processType === "pareja" ? "pareja" : "individual");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [processType]);
  const effectiveProcess = (patient?.process_type ?? processType) || "individual";
  const regularType: SessionType = effectiveProcess === "pareja" ? "pareja" : "individual";

  // Precio: se mantiene el de la cita si no cambia su tarifa (puede haber
  // cambiado la lista de precios o la tarifa especial del paciente desde
  // entonces), salvo que Silvia pida aplicarle la tarifa actual.
  const currentPrice = sessionType === "" ? 0 : tariffPrice(sessionType, patient);
  const keepsPrice = Boolean(appointment) && appointment?.session_type === sessionType;
  const price = keepsPrice && !repriced ? appointment!.price_cents : currentPrice;
  // Lo que cuesta la sesión suelta en esta cita (el desplegable lo muestra).
  const regularPrice =
    appointment?.session_type === regularType && !repriced
      ? appointment.price_cents
      : tariffPrice(regularType, patient);
  // Solo se ofrece cambiar el precio de una cita sin cobrar.
  const canReprice =
    keepsPrice && !repriced && !paid && !appointment?.paid_at && appointment!.price_cents !== currentPrice;

  // Se marca como pagada ahora (antes no lo estaba): hay que pedir fecha y método.
  const newlyPaid = paid && sessionType !== "" && sessionType !== "bono" && !appointment?.paid_at;
  const canInvoiceThis = status !== "cancelada" && price > 0;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!patientId || !date || !time || !sessionType) {
      toast.error("Elige paciente, fecha, hora y tarifa.");
      return;
    }
    if (needsProcess && !processType) {
      toast.error("Indica si es un proceso individual o de pareja.");
      return;
    }
    if (sessionType === "bono" && !bonoId) {
      toast.error("Elige el bono del que se descuenta la sesión.");
      return;
    }
    const payErr = newlyPaid ? paymentInputError(payment) : null;
    if (payErr) {
      toast.error(payErr);
      return;
    }
    setBusy(true);
    if (needsProcess && processType) {
      const { error } = await supabase!.from("profiles").update({ process_type: processType }).eq("id", patientId);
      if (error) {
        setBusy(false);
        toast.error("No se pudo guardar el tipo de proceso.");
        return;
      }
    }
    const isBono = sessionType === "bono";
    const row = {
      patient_id: patientId,
      starts_at: fromInputs(format(date, "yyyy-MM-dd"), time),
      duration_minutes: Number(duration) || 50,
      // La consulta es solo online.
      modality: "online" as const,
      status,
      session_type: sessionType,
      price_cents: isBono ? 0 : price,
      bono_id: isBono ? bonoId : null,
      // Conserva el cobro original si ya estaba pagada; un cobro nuevo se
      // registra después con su fecha y método (y su factura).
      paid_at: isBono || !paid ? null : appointment?.paid_at ?? null,
      ...(isBono || !paid ? { payment_method: null } : {}),
    };
    const { data: saved, error } = appointment
      ? await supabase!.from("appointments").update(row).eq("id", appointment.id).select("id").single()
      : await supabase!.from("appointments").insert(row).select("id").single();
    if (!error && newlyPaid && saved) {
      await registerPayment("cita", (saved as { id: string }).id, { ...payment, invoice: payment.invoice && canInvoiceThis });
    }
    setBusy(false);
    if (error) {
      toast.error(
        /una_primera/.test(error.message) ? "Este paciente ya tiene una primera sesión."
        : /facturad/i.test(error.message) ? error.message
        : /invoices/i.test(error.message) ? "Esta cita tiene factura: no se puede borrar."
        : /bono/i.test(error.message) ? error.message
        : "No se pudo guardar la cita."
      );
      return;
    }
    toast.success(appointment ? "Cita actualizada." : "Cita creada.");
    onSaved();
  };

  const onDelete = async () => {
    if (!appointment) return;
    setBusy(true);
    const { error } = await supabase!.from("appointments").delete().eq("id", appointment.id);
    setBusy(false);
    if (error) {
      toast.error(/invoices/i.test(error.message) ? "Esta cita tiene factura: no se puede borrar." : "No se pudo borrar la cita.");
      return;
    }
    toast.success("Cita borrada.");
    onSaved();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>{appointment ? "Editar cita" : "Nueva cita"}</DialogTitle>
          <DialogDescription>
            {appointment?.origin === "reserva_paciente"
              ? "Reservada por el paciente desde su área privada. Puedes editarla, cobrarla o cancelarla como cualquier otra."
              : "El paciente verá esta cita en su área privada."}
          </DialogDescription>
        </DialogHeader>

        {appointment && (
          // Las notas de la sesión (y las de la próxima) se gestionan en su propia página.
          // Enlace de verdad: se puede abrir en otra pestaña (clic central, Ctrl+clic o botón derecho).
          <Button asChild variant="outline" className="w-full rounded-full">
            <a href={`/panel/sesion/${appointment.id}`} onClick={(e) => {
              if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              setLocation(`/panel/sesion/${appointment.id}`);
            }}>
              <NotebookPen className="size-4" />
              Entrar en sesión
            </a>
          </Button>
        )}
        {appointment && appointment.status !== "cancelada" && (
          <IniciarVideollamadaButton appointmentId={appointment.id} />
        )}

        {sessionType === "primera" && (
          <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-100 p-3 text-amber-950">
            <Sparkles className="mt-0.5 size-5 shrink-0" />
            <div className="text-sm">
              <p className="font-semibold">Primera sesión{patient ? ` de ${patient.full_name || patient.email}` : ""}</p>
              <p>Tarifa de primera sesión: {euros(SESSION_TYPES.primera.price_cents)}.</p>
            </div>
          </div>
        )}

        {consumedBono && consumedNumber && (
          <div className="flex items-start gap-3 rounded-xl border border-primary/30 bg-primary/10 p-3 text-sm">
            <TicketCheck className="mt-0.5 size-5 shrink-0 text-primary" />
            <div>
              <p className="font-semibold text-foreground">
                Sesión {consumedNumber} de {consumedBono.sessions_total} del bono · ya descontada
              </p>
              <p className="text-muted-foreground">
                {BONO.label} del {format(new Date(consumedBono.created_at), "d/M/yyyy")} · quedan{" "}
                {bonoRemaining(consumedBono, appointments)} ·{" "}
                {consumedBono.paid_at ? "bono pagado" : <span className="font-medium text-destructive">bono pendiente de pago</span>}
              </p>
            </div>
          </div>
        )}

        {debts.length > 0 && (
          <div className="rounded-xl border border-destructive/50 bg-destructive/10 p-3 text-sm">
            <p className="mb-2 flex items-center gap-2 font-semibold text-destructive">
              <AlertTriangle className="size-4" />
              Pagos pendientes · {euros(debts.reduce((sum, d) => sum + d.cents, 0))}
            </p>
            <ul className="flex flex-col gap-1.5">
              {debts.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-2">
                  <span className="text-foreground">
                    {d.kind === "bono"
                      ? `${BONO.label} (${format(new Date(d.date), "d/M/yyyy")})`
                      : `Sesión del ${format(new Date(d.date), "d/M/yyyy")}`} · {euros(d.cents)}
                  </span>
                  <Button type="button" size="sm" variant="outline" className="h-7"
                    disabled={busy} onClick={() => markDebtPaid(d.kind, d.id,
                      `${d.kind === "bono" ? BONO.label : `Sesión del ${format(new Date(d.date), "d/M/yyyy")}`} · ${euros(d.cents)}`)}>
                    Marcar pagado
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label>Paciente</Label>
            <Select value={patientId} onValueChange={setPatientId} disabled={Boolean(appointment)}>
              <SelectTrigger className="w-full"><SelectValue placeholder="Elige un paciente" /></SelectTrigger>
              <SelectContent>
                {patients.map((p) => (
                  <SelectItem key={p.id} value={p.id}>{p.full_name || p.email}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {needsProcess && (
            <div className="flex flex-col gap-2">
              <Label>Tipo de proceso</Label>
              <Select value={processType} onValueChange={(v) => setProcessType(v as ProcessType)}>
                <SelectTrigger className="w-full"><SelectValue placeholder="¿Individual o de pareja?" /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(PROCESS_LABEL) as ProcessType[]).map((k) => (
                    <SelectItem key={k} value={k}>{PROCESS_LABEL[k]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">Se guarda en la ficha del paciente.</p>
            </div>
          )}

          <div className="flex flex-col gap-2">
            <Label htmlFor="date">Fecha</Label>
            <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
              <PopoverTrigger asChild>
                <Button id="date" type="button" variant="outline"
                  className="w-full justify-start rounded-md font-normal">
                  <CalendarIcon className="size-4 text-muted-foreground" />
                  {date ? (
                    <span className="first-letter:uppercase">
                      {format(date, "EEEE d 'de' MMMM yyyy", { locale: es })}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">Elige una fecha</span>
                  )}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar
                  mode="single"
                  locale={es}
                  weekStartsOn={1}
                  selected={date}
                  defaultMonth={date}
                  onSelect={(d) => {
                    setDate(d);
                    setCalendarOpen(false);
                  }}
                />
              </PopoverContent>
            </Popover>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="time">Hora</Label>
              <Select value={time} onValueChange={(v) => v && setTime(v)}>
                <SelectTrigger id="time" className="w-full"><SelectValue placeholder="Elige una hora" /></SelectTrigger>
                <SelectContent className="max-h-64">
                  {TIME_SLOTS.map((t) => (
                    <SelectItem key={t} value={t}>{t}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {initialTime && !TIME_SLOTS.includes(initialTime) && (
                <p className="text-xs text-muted-foreground">
                  Estaba a las {initialTime}; elige una hora en punto o y media.
                </p>
              )}
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="duration">Duración (min)</Label>
              <Input id="duration" type="number" min={5} max={480} step={5} value={duration}
                onChange={(e) => setDuration(e.target.value)} />
            </div>
          </div>
          {clashingEvents.length > 0 && (
            <p className="-mt-2 flex items-start gap-2 rounded-xl border border-violet-300 bg-violet-50 p-3 text-sm text-violet-950">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              Coincide con {clashingEvents.length === 1 ? "el evento" : "los eventos"}{" "}
              {clashingEvents.map((ev) => `«${ev.title}» (${format(new Date(ev.starts_at), "HH:mm")})`).join(", ")}.
            </p>
          )}

          <div className="flex flex-col gap-2">
            <Label htmlFor="tarifa">Tarifa</Label>
            {/* key: al aparecer la opción de bono (p. ej. tras venderlo aquí) el
                desplegable se monta de nuevo; si no, pierde el valor elegido. */}
            <Select key={`${usableBonos.length > 0}-${hasOtherFirst}-${paidBlocksBono}`} value={sessionType} onValueChange={(v) => {
              // Radix Select a veces emite "" al cambiar sus opciones: se ignora.
              if (!v) return;
              setSessionType(v as SessionType);
              if (v === "bono" && !bonoId && usableBonos[0]) setBonoId(usableBonos[0].id);
            }}>
              <SelectTrigger id="tarifa" className="w-full"><SelectValue placeholder="Elige la tarifa" /></SelectTrigger>
              <SelectContent>
                {!hasOtherFirst && (
                  <SelectItem value="primera">
                    {SESSION_TYPES.primera.label} · {euros(SESSION_TYPES.primera.price_cents)}
                  </SelectItem>
                )}
                <SelectItem value={regularType}>
                  {SESSION_TYPES[regularType].label} · {euros(regularPrice)}
                  {regularPrice === patient?.special_price_cents ? " (tarifa especial)" : ""}
                </SelectItem>
                {appointment && appointment.session_type !== regularType &&
                  appointment.session_type !== "primera" && appointment.session_type !== "bono" && (
                  <SelectItem value={appointment.session_type}>
                    {SESSION_TYPES[appointment.session_type].label} · {euros(appointment.price_cents)}
                  </SelectItem>
                )}
                {usableBonos.length > 0 && !paidBlocksBono && (
                  <SelectItem value="bono">Descontar de un bono</SelectItem>
                )}
              </SelectContent>
            </Select>
            {patientId && paidBlocksBono && (
              <p className="text-xs text-muted-foreground">
                Esta cita está marcada como pagada, así que no se puede pasar a un bono.
              </p>
            )}
            {patientId && usableBonos.length === 0 && !sellingBono && !paidBlocksBono && (
              <Button type="button" variant="outline" size="sm" className="h-auto self-start whitespace-normal py-1.5 text-left"
                onClick={() => setSellingBono(true)}>
                <Ticket className="size-4" />
                Vender {BONO.label.toLowerCase()} ({euros(BONO.price_cents)}) y usarlo en esta cita
              </Button>
            )}
            {sellingBono && !paidBlocksBono && (
              <div className="flex flex-col gap-3 rounded-xl border border-primary/30 bg-primary/5 p-3">
                <p className="text-sm text-foreground">
                  {BONO.label} por {euros(BONO.price_cents)} para {patient?.full_name || patient?.email}.
                  Esta cita se descontará del bono.
                </p>
                {appointment?.paid_at && appointment.session_type !== "bono" && (
                  <p className="text-sm font-medium text-destructive">
                    Esta cita ya estaba cobrada ({euros(appointment.price_cents)}). Al pasarla al bono
                    dejará de contar como cobrada.
                  </p>
                )}
                <label className="flex items-center justify-between text-sm">
                  Ya está pagado
                  <Switch checked={bonoPaidNow} onCheckedChange={setBonoPaidNow} />
                </label>
                {bonoPaidNow && <PaymentFields value={bonoPayment} onChange={setBonoPayment} idPrefix="sell-bono-pay" />}
                <div className="flex justify-end gap-2">
                  <Button type="button" size="sm" variant="ghost" onClick={() => setSellingBono(false)}>Cancelar</Button>
                  <Button type="button" size="sm" disabled={busy} onClick={sellBono}>Registrar bono</Button>
                </div>
              </div>
            )}
          </div>

          {sessionType === "bono" ? (
            <div className="flex flex-col gap-2">
              <Label>Bono</Label>
              <Select key={usableBonos.map((b) => b.id).join()} value={bonoId} onValueChange={(v) => v && setBonoId(v)}>
                <SelectTrigger className="w-full"><SelectValue placeholder="Elige el bono" /></SelectTrigger>
                <SelectContent>
                  {usableBonos.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      Bono del {format(new Date(b.created_at), "d/M/yyyy")} ·{" "}
                      {b.id === consumedBono?.id && consumedNumber
                        ? `esta cita es la sesión ${consumedNumber} de ${b.sessions_total}`
                        : `quedan ${bonoRemaining(b, appointments)} de ${b.sessions_total}`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : sessionType !== "" && (
            <div className="flex items-center justify-between rounded-xl border border-border px-4 py-3">
              <div>
                <p className="text-sm font-medium text-foreground">Importe: {euros(price)}</p>
                <p className="text-xs text-muted-foreground">{paid ? "Cobrada" : "Pendiente de cobro"}</p>
                {canReprice && (
                  <button type="button" className="mt-1 text-left text-xs font-medium text-primary underline underline-offset-2"
                    onClick={() => setRepriced(true)}>
                    Aplicar su tarifa actual ({euros(currentPrice)})
                  </button>
                )}
              </div>
              <label className="flex items-center gap-2 text-sm">
                Pagada
                <Switch checked={paid} onCheckedChange={setPaid} />
              </label>
            </div>
          )}
          {newlyPaid && (
            <PaymentFields value={payment} onChange={setPayment} canInvoice={canInvoiceThis} idPrefix="appt-pay" />
          )}

          <div className="flex flex-col gap-2">
            <Label>Estado</Label>
            <Select value={status} onValueChange={(v) => setStatus(v as AppointmentStatus)}>
              <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                {(Object.keys(STATUS_LABEL) as AppointmentStatus[]).map((s) => (
                  <SelectItem key={s} value={s}>{STATUS_LABEL[s]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <DialogFooter className="gap-2 sm:justify-between">
            {appointment ? (
              <Button type="button" variant={confirmDelete ? "destructive" : "ghost"} disabled={busy}
                onClick={() => (confirmDelete ? onDelete() : setConfirmDelete(true))}>
                {confirmDelete ? "Confirmar borrado" : "Borrar"}
              </Button>
            ) : <span />}
            <Button type="submit" disabled={busy} className="rounded-full">Guardar</Button>
          </DialogFooter>
        </form>
      </DialogContent>
      {payingDebt && (
        <PaymentDialog
          kind={payingDebt.kind}
          id={payingDebt.id}
          title="Registrar pago pendiente"
          description={`${patient?.full_name || patient?.email || "Paciente"} · ${payingDebt.label}`}
          onClose={() => setPayingDebt(null)}
          onPaid={async () => { setPayingDebt(null); await onRefresh(); }}
        />
      )}
    </Dialog>
  );
}
