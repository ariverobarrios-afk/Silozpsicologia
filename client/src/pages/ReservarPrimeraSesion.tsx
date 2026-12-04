import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "wouter";
import { CalendarCheck, CheckCircle, MessageCircle } from "lucide-react";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { capitalize, madridDayKey, madridLongDay, madridTime } from "../../../shared/madrid";
import { whatsappLinks } from "../../../shared/whatsapp";

// Último paso del formulario: el lead elige hueco para su primera sesión.
// Los huecos (horario de primeras sesiones, sin días de Psicolink ni horas
// ocupadas) los da /api/lead-slots; la reserva, /api/lead-book.
// Ver docs/leads-reserva.md.

interface Slot {
  startsAt: string;
  endsAt: string;
}
interface LeadSlots {
  name: string;
  priceCents: number;
  whatsapp: string;
  booked: Slot | null;
  slots: Slot[];
}

const euros = (cents: number) => `${(cents / 100).toLocaleString("es-ES")} €`;
const minutes = (s: Slot) => Math.round((new Date(s.endsAt).getTime() - new Date(s.startsAt).getTime()) / 60_000);
const DEFAULT_WHATSAPP = "+34 620 450 696";

function WhatsappButton({ phone, label }: { phone: string; label?: string }) {
  const wa = whatsappLinks(phone);
  if (!wa) return null;
  return (
    <a href={wa.web} target="_blank" rel="noopener noreferrer"
      className="inline-flex items-center gap-2 rounded-full border border-primary px-5 py-2.5 text-sm font-medium text-primary transition-colors hover:bg-primary hover:text-primary-foreground">
      <MessageCircle className="size-4" />
      {label ?? `WhatsApp ${phone}`}
    </a>
  );
}

export default function ReservarPrimeraSesion() {
  const { token = "" } = useParams<{ token: string }>();
  const [data, setData] = useState<LeadSlots | null>(null);
  const [failed, setFailed] = useState<"not_found" | "error" | null>(null);
  const [chosen, setChosen] = useState<Slot | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [booked, setBooked] = useState<Slot | null>(null);

  const load = useCallback(async () => {
    try {
      const resp = await fetch(`/api/lead-slots?t=${encodeURIComponent(token)}`);
      const body = await resp.json().catch(() => ({}));
      if (resp.status === 404) return setFailed("not_found");
      if (!resp.ok || !body.success) return setFailed("error");
      setFailed(null);
      setData(body as LeadSlots);
      if (body.booked) setBooked(body.booked);
    } catch {
      setFailed("error");
    }
  }, [token]);

  useEffect(() => {
    document.title = "Reserva tu primera sesión | Siloz Psicología";
    const robots = document.createElement("meta");
    robots.name = "robots";
    robots.content = "noindex";
    document.head.appendChild(robots);
    window.scrollTo(0, 0);
    load();
    return () => robots.remove();
  }, [load]);

  const byDay = useMemo(() => {
    const groups = new Map<string, Slot[]>();
    for (const s of data?.slots ?? []) {
      const key = madridDayKey(s.startsAt);
      groups.set(key, [...(groups.get(key) ?? []), s]);
    }
    return Array.from(groups.values());
  }, [data]);

  const confirm = async () => {
    if (!chosen) return;
    setBusy(true);
    setNotice(null);
    try {
      const resp = await fetch("/api/lead-book", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, startsAt: chosen.startsAt }),
      });
      const body = await resp.json().catch(() => ({}));
      if (resp.ok && body.success) {
        setBooked({ startsAt: body.startsAt, endsAt: body.endsAt });
        window.scrollTo(0, 0);
      } else {
        setNotice(body.message || "No se pudo reservar. Inténtalo de nuevo.");
        setChosen(null);
        // El aviso está arriba: que se vea aunque haya bajado a elegir hora.
        window.scrollTo({ top: 0, behavior: "smooth" });
        if (body.code === "already_booked") load();
        else if (body.code === "slot_unavailable") load();
      }
    } catch {
      setNotice("No hay conexión. Inténtalo de nuevo.");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } finally {
      setBusy(false);
    }
  };

  const whatsapp = data?.whatsapp || DEFAULT_WHATSAPP;
  const price = euros(data?.priceCents ?? 2500);

  return (
    <div className="min-h-screen bg-background">
      <Header />
      <main className="pt-24 pb-16">
        <div className="container max-w-3xl">
          {!data && !failed && (
            <div className="flex justify-center py-24"><Spinner className="size-8 text-primary" /></div>
          )}

          {failed && (
            <div className="rounded-3xl border border-border bg-card px-6 py-12 text-center shadow-sm">
              <h1 className="mb-4 font-serif text-3xl font-bold text-foreground">
                {failed === "not_found" ? "Este enlace no es válido" : "No hemos podido cargar la agenda"}
              </h1>
              <p className="mx-auto mb-8 max-w-xl text-muted-foreground">
                Hemos recibido tus datos igualmente. Escríbenos por WhatsApp y te damos cita para tu primera sesión.
              </p>
              <div className="flex flex-wrap justify-center gap-3">
                <WhatsappButton phone={whatsapp} />
                {failed === "error" && <Button variant="ghost" onClick={load}>Volver a intentarlo</Button>}
              </div>
            </div>
          )}

          {data && booked && (
            <div className="rounded-3xl border border-border bg-card px-6 py-12 text-center shadow-sm">
              <div className="mb-6 flex justify-center">
                <div className="flex size-20 items-center justify-center rounded-full bg-primary/10">
                  <CheckCircle size={48} className="text-primary" />
                </div>
              </div>
              <h1 className="mb-4 font-serif text-3xl font-bold text-foreground md:text-4xl">
                {data.name ? `¡Listo, ${data.name}!` : "¡Listo!"} Tu primera sesión está reservada
              </h1>
              <p className="mb-2 text-lg font-medium text-foreground">
                {capitalize(madridLongDay(booked.startsAt))}, de {madridTime(booked.startsAt)} a {madridTime(booked.endsAt)}
              </p>
              <p className="mb-6 text-sm text-muted-foreground">Hora peninsular · Online por videollamada · {price}</p>
              <p className="mx-auto mb-8 max-w-xl text-muted-foreground">
                Te hemos enviado un email con la confirmación y el <strong>número de cuenta</strong> para pagar
                la sesión por transferencia. Si no lo ves, revisa la carpeta de spam.
              </p>
              <p className="mx-auto mb-4 max-w-xl text-sm text-muted-foreground">
                ¿Tienes alguna duda o necesitas cambiar la cita? Escríbenos por WhatsApp:
              </p>
              <div className="flex flex-wrap justify-center gap-3">
                <WhatsappButton phone={whatsapp} />
                <Link href="/">
                  <Button variant="ghost" className="rounded-full">Volver al inicio</Button>
                </Link>
              </div>
            </div>
          )}

          {data && !booked && (
            <>
              <div className="mb-8 text-center">
                <p className="mb-2 text-sm font-medium uppercase tracking-wide text-primary">Último paso</p>
                <h1 className="mb-3 font-serif text-3xl font-bold text-foreground md:text-4xl">
                  {data.name ? `${data.name}, elige` : "Elige"} día y hora para tu primera sesión
                </h1>
                <p className="mx-auto max-w-xl text-muted-foreground">
                  Sesión de valoración online por videollamada, {minutes(data.slots[0] ?? { startsAt: "", endsAt: "" }) || 50} minutos,{" "}
                  <strong>{price}</strong>. Al reservar te llegará un email con el número de cuenta para pagarla por
                  transferencia. Horas de la península.
                </p>
              </div>

              {notice && (
                <div role="alert" className="mb-6 flex flex-col items-center gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-center text-amber-950">
                  <p className="font-medium">{notice}</p>
                  <WhatsappButton phone={whatsapp} label="Escribir por WhatsApp" />
                </div>
              )}

              {data.slots.length === 0 && (
                <div className="rounded-3xl border border-border bg-card px-6 py-10 text-center">
                  <p className="mb-6 text-foreground">
                    Ahora mismo no quedan huecos libres para reservar online. Hemos recibido tus datos y te
                    contactaremos muy pronto para darte cita. Si lo prefieres, escríbenos tú:
                  </p>
                  <WhatsappButton phone={whatsapp} />
                </div>
              )}

              {data.slots.length > 0 && (
                <ul className="flex flex-col gap-4">
                  {byDay.map((day) => (
                    <li key={day[0].startsAt} className="rounded-2xl border border-border bg-card p-4">
                      <p className="font-medium text-foreground">{capitalize(madridLongDay(day[0].startsAt))}</p>
                      <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5">
                        {day.map((s) => {
                          const active = chosen?.startsAt === s.startsAt;
                          return (
                            <button key={s.startsAt} type="button" onClick={() => setChosen(s)} aria-pressed={active}
                              className={cn(
                                "flex min-h-12 items-center justify-center rounded-xl border px-2 py-2 text-base font-semibold transition-colors",
                                active
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-primary/40 bg-primary/5 text-foreground hover:border-primary hover:bg-primary/10"
                              )}>
                              {madridTime(s.startsAt)}
                            </button>
                          );
                        })}
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              {chosen && (
                <div className="sticky bottom-4 mt-6 rounded-2xl border border-primary/40 bg-card p-4 shadow-lg">
                  <p className="mb-3 text-center text-foreground">
                    {capitalize(madridLongDay(chosen.startsAt))} a las <strong>{madridTime(chosen.startsAt)}</strong> · {price}
                  </p>
                  <Button type="button" onClick={confirm} disabled={busy}
                    className="w-full rounded-full py-6 text-lg font-medium shadow-lg">
                    {busy ? <Spinner className="size-5" /> : <CalendarCheck className="size-5" />}
                    Reservar mi primera sesión
                  </Button>
                </div>
              )}

              <div className="mt-10 text-center text-sm text-muted-foreground">
                <p className="mb-3">¿Prefieres hablar antes con la psicóloga o no te va bien ningún horario?</p>
                <WhatsappButton phone={whatsapp} label="Escríbenos por WhatsApp" />
              </div>
            </>
          )}
        </div>
      </main>
      <Footer />
    </div>
  );
}
