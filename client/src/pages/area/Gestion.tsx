import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/contexts/AuthContext";
import { supabase, type Appointment, type Bono, type Invoice, type Profile } from "@/lib/supabase";
import { SESSION_TYPES, euros, isPendingPayment } from "@/lib/tariffs";
import { AreaLayout, RequireRole } from "./AreaLayout";
import { formatTime } from "./format";
import { DataTable, type Column } from "./DataTable";
import { format } from "date-fns";
import { es } from "date-fns/locale";

// Panel de gestión: visión de toda la consulta (todas las psicólogas, sus
// pacientes, citas, cobros y leads). Solo lectura y sin datos clínicos: las
// notas, claves, tareas y consentimientos no se cargan (y la base de datos
// tampoco se los da a una cuenta de gestión).

interface Lead {
  id: string;
  created_at: string;
  name: string;
  email: string;
  phone: string;
  session_type: string | null;
  booked_at: string | null;
  patient_id: string | null;
}

interface Data {
  profiles: Profile[];
  appointments: Appointment[];
  bonos: Bono[];
  invoices: Invoice[];
  leads: Lead[];
}


function monthStart(d = new Date()): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function GestionPanel() {
  const { profile } = useAuth();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!supabase) return;
    const client = supabase;
    (async () => {
      const [profiles, appointments, bonos, invoices, leads] = await Promise.all([
        client.from("profiles").select("*").order("full_name"),
        client.from("appointments").select("*").order("starts_at"),
        client.from("bonos").select("*"),
        client.from("invoices").select("*").order("issue_date", { ascending: false }),
        client
          .from("leads")
          .select("id, created_at, name, email, phone, session_type, booked_at, patient_id")
          .order("created_at", { ascending: false })
          .limit(100),
      ]);
      const failed = [profiles, appointments, bonos, invoices].find((r) => r.error);
      if (failed?.error) {
        setError(failed.error.message);
        return;
      }
      setData({
        profiles: (profiles.data ?? []) as Profile[],
        appointments: (appointments.data ?? []) as Appointment[],
        bonos: (bonos.data ?? []) as Bono[],
        invoices: (invoices.data ?? []) as Invoice[],
        // Los leads son opcionales: si la tabla no está, el resto funciona.
        leads: (leads.data ?? []) as Lead[],
      });
    })();
  }, []);

  const derived = useMemo(() => {
    if (!data) return null;
    const psychologists = data.profiles.filter((p) => p.role === "admin");
    const team = data.profiles.filter((p) => p.role === "gestor" || (p.role === "admin" && p.gestion));
    const patients = data.profiles.filter((p) => p.role === "patient");
    const byId = new Map(data.profiles.map((p) => [p.id, p]));
    const psyOf = (patientId: string) => byId.get(patientId)?.psychologist_id ?? null;
    const now = Date.now();
    const from = monthStart().getTime();

    const apptsByPatient = new Map<string, Appointment[]>();
    for (const a of data.appointments) {
      const list = apptsByPatient.get(a.patient_id) ?? [];
      list.push(a);
      apptsByPatient.set(a.patient_id, list);
    }

    // Lo que ya se debe: sesiones pasadas sin cobrar y bonos sin pagar.
    const debtOf = (patientId: string) => {
      const appts = (apptsByPatient.get(patientId) ?? []).filter(
        (a) => isPendingPayment(a) && new Date(a.starts_at).getTime() < now
      );
      const bonos = data.bonos.filter((b) => b.patient_id === patientId && !b.paid_at);
      return appts.reduce((s, a) => s + a.price_cents, 0) + bonos.reduce((s, b) => s + b.price_cents, 0);
    };

    const patientRows = patients.map((p) => {
      const appts = apptsByPatient.get(p.id) ?? [];
      const live = appts.filter((a) => a.status !== "cancelada");
      const past = live.filter((a) => new Date(a.starts_at).getTime() < now);
      const next = live.find((a) => new Date(a.starts_at).getTime() >= now && a.status === "programada");
      return {
        patient: p,
        psychologist: p.psychologist_id ? byId.get(p.psychologist_id) ?? null : null,
        sessions: past.length,
        last: past.at(-1) ?? null,
        next: next ?? null,
        debt: debtOf(p.id),
      };
    });

    const psyRows = psychologists.map((ps) => {
      const mine = patientRows.filter((r) => r.patient.psychologist_id === ps.id);
      const appts = data.appointments.filter((a) => psyOf(a.patient_id) === ps.id && a.status !== "cancelada");
      const monthAppts = appts.filter((a) => {
        const t = new Date(a.starts_at).getTime();
        return t >= from && t < now;
      });
      const upcoming = appts.filter((a) => new Date(a.starts_at).getTime() >= now && a.status === "programada");
      const cobradoMes =
        data.appointments
          .filter((a) => psyOf(a.patient_id) === ps.id && a.paid_at && new Date(a.paid_at).getTime() >= from)
          .reduce((s, a) => s + a.price_cents, 0) +
        data.bonos
          .filter((b) => psyOf(b.patient_id) === ps.id && b.paid_at && new Date(b.paid_at).getTime() >= from)
          .reduce((s, b) => s + b.price_cents, 0);
      const facturadoMes = data.invoices
        .filter((i) => psyOf(i.patient_id) === ps.id && new Date(i.issue_date).getTime() >= from)
        .reduce((s, i) => s + i.total_cents, 0);
      return {
        psychologist: ps,
        activePatients: mine.filter((r) => r.patient.active).length,
        totalPatients: mine.length,
        sessionsMonth: monthAppts.length,
        upcoming: upcoming.length,
        cobradoMes,
        facturadoMes,
        pendiente: mine.reduce((s, r) => s + r.debt, 0),
      };
    });

    return { psychologists, team, patientRows, psyRows, byId, psyOf };
  }, [data]);

  if (error) {
    return (
      <AreaLayout title="Gestión de la consulta">
        <p className="text-destructive">No se han podido cargar los datos: {error}</p>
      </AreaLayout>
    );
  }
  if (!data || !derived) {
    return (
      <AreaLayout title="Gestión de la consulta">
        <div className="flex justify-center py-12"><Spinner className="size-8 text-primary" /></div>
      </AreaLayout>
    );
  }

  const { psychologists, team, patientRows, psyRows, byId, psyOf } = derived;
  const now = Date.now();
  const totals = psyRows.reduce(
    (t, r) => ({
      activePatients: t.activePatients + r.activePatients,
      sessionsMonth: t.sessionsMonth + r.sessionsMonth,
      cobradoMes: t.cobradoMes + r.cobradoMes,
      pendiente: t.pendiente + r.pendiente,
    }),
    { activePatients: 0, sessionsMonth: 0, cobradoMes: 0, pendiente: 0 }
  );
  const name = (id: string | null | undefined) => {
    const p = id ? byId.get(id) : null;
    return p ? p.full_name || p.email : "—";
  };
  const time = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : null);
  // Fechas cortas para que las tablas quepan («4 dic 2026»).
  const shortDay = (iso: string) => format(new Date(iso), "EEE d MMM yyyy", { locale: es });
  const monthLabel = (iso: string) => format(new Date(iso), "MMMM yyyy", { locale: es });

  type PsyRow = (typeof psyRows)[number];
  const psyColumns: Column<PsyRow>[] = [
    {
      key: "nombre", header: "Psicóloga",
      filter: { type: "text", value: (r) => `${r.psychologist.full_name} ${r.psychologist.email}` },
      sortValue: (r) => r.psychologist.full_name || r.psychologist.email,
      cell: (r) => (
        <>
          <div className="font-medium">{r.psychologist.full_name || r.psychologist.email}</div>
          <div className="text-xs text-muted-foreground">{r.psychologist.email}</div>
        </>
      ),
    },
    { key: "activos", header: "Pacientes activos", align: "right", filter: { type: "range", value: (r) => r.activePatients },
      cell: (r) => <>{r.activePatients} <span className="text-muted-foreground">/ {r.totalPatients}</span></> },
    { key: "mes", header: "Sesiones este mes", align: "right", filter: { type: "range", value: (r) => r.sessionsMonth }, cell: (r) => r.sessionsMonth },
    { key: "proximas", header: "Próximas citas", align: "right", filter: { type: "range", value: (r) => r.upcoming }, cell: (r) => r.upcoming },
    { key: "cobrado", header: "Cobrado este mes", align: "right", filter: { type: "range", value: (r) => r.cobradoMes, scale: 100 }, cell: (r) => euros(r.cobradoMes) },
    { key: "facturado", header: "Facturado este mes", align: "right", filter: { type: "range", value: (r) => r.facturadoMes, scale: 100 }, cell: (r) => euros(r.facturadoMes) },
    { key: "pendiente", header: "Pendiente", align: "right", filter: { type: "range", value: (r) => r.pendiente, scale: 100 }, cell: (r) => euros(r.pendiente) },
  ];

  type PatientRow = (typeof patientRows)[number];
  const patientColumns: Column<PatientRow>[] = [
    {
      key: "paciente", header: "Paciente",
      filter: { type: "text", value: (r) => `${r.patient.full_name} ${r.patient.email} ${r.patient.phone ?? ""} ${r.patient.external_center ?? ""}` },
      sortValue: (r) => r.patient.full_name || r.patient.email,
      cell: (r) => (
        <>
          <div className="font-medium">{r.patient.full_name || r.patient.email}</div>
          <div className="text-xs text-muted-foreground">
            {[r.patient.email, r.patient.phone, r.patient.external_center].filter(Boolean).join(" · ")}
          </div>
        </>
      ),
    },
    { key: "psicologa", header: "Psicóloga", filter: { type: "select", value: (r) => name(r.patient.psychologist_id) }, cell: (r) => name(r.patient.psychologist_id) },
    { key: "centro", header: "Centro", filter: { type: "select", value: (r) => r.patient.external_center || "Propio" }, cell: (r) => r.patient.external_center || "Propio" },
    {
      key: "estado", header: "Estado", filter: { type: "select", value: (r) => (r.patient.active ? "Activo" : "Inactivo"), order: ["Activo", "Inactivo"] },
      cell: (r) => <Badge variant={r.patient.active ? "secondary" : "outline"}>{r.patient.active ? "Activo" : "Inactivo"}</Badge>,
    },
    { key: "sesiones", header: "Sesiones", align: "right", filter: { type: "range", value: (r) => r.sessions }, cell: (r) => r.sessions },
    {
      key: "ultima", header: "Última",
      filter: { type: "select", value: (r) => (r.last ? monthLabel(r.last.starts_at) : "Sin sesiones") },
      sortValue: (r) => time(r.last?.starts_at),
      cell: (r) => (r.last ? shortDay(r.last.starts_at) : "—"),
    },
    {
      key: "proxima", header: "Próxima",
      filter: { type: "select", value: (r) => (r.next ? "Con cita" : "Sin cita"), order: ["Con cita", "Sin cita"] },
      sortValue: (r) => time(r.next?.starts_at),
      cell: (r) => (r.next ? `${shortDay(r.next.starts_at)} · ${formatTime(r.next.starts_at)}` : "—"),
    },
    {
      key: "debe", header: "Debe", align: "right", filter: { type: "range", value: (r) => r.debt, scale: 100 },
      cell: (r) => <span className={r.debt ? "text-destructive" : ""}>{r.debt ? euros(r.debt) : "—"}</span>,
    },
  ];

  const apptStatus = (a: Appointment) =>
    a.status === "cancelada" ? "Cancelada"
      : isPendingPayment(a) && new Date(a.starts_at).getTime() < now ? "Sin cobrar"
      : a.status === "realizada" ? "Realizada" : "Programada";
  const apptColumns: Column<Appointment>[] = [
    {
      key: "fecha", header: "Fecha",
      filter: { type: "select", value: (a) => (new Date(a.starts_at).getTime() >= now ? "Próximas" : "Pasadas"), order: ["Próximas", "Pasadas"] },
      sortValue: (a) => time(a.starts_at),
      cell: (a) => `${shortDay(a.starts_at)} · ${formatTime(a.starts_at)}`,
    },
    { key: "mesCita", header: "Mes", filter: { type: "select", value: (a) => monthLabel(a.starts_at) }, sortValue: (a) => time(a.starts_at), cell: (a) => monthLabel(a.starts_at) },
    { key: "paciente", header: "Paciente", filter: { type: "text", value: (a) => name(a.patient_id) }, cell: (a) => name(a.patient_id) },
    { key: "psicologa", header: "Psicóloga", filter: { type: "select", value: (a) => name(psyOf(a.patient_id)) }, cell: (a) => name(psyOf(a.patient_id)) },
    { key: "tipo", header: "Tipo", filter: { type: "select", value: (a) => SESSION_TYPES[a.session_type]?.label ?? a.session_type }, cell: (a) => SESSION_TYPES[a.session_type]?.label ?? a.session_type },
    { key: "modalidad", header: "Modalidad", filter: { type: "select", value: (a) => a.modality }, cell: (a) => a.modality },
    {
      key: "estado", header: "Estado", filter: { type: "select", value: apptStatus, order: ["Programada", "Realizada", "Sin cobrar", "Cancelada"] },
      cell: (a) => {
        const st = apptStatus(a);
        return <Badge variant={st === "Cancelada" ? "outline" : st === "Sin cobrar" ? "destructive" : "secondary"}>{st}</Badge>;
      },
    },
    {
      key: "importe", header: "Importe", align: "right", filter: { type: "range", value: (a) => a.price_cents, scale: 100 },
      cell: (a) => (a.session_type === "bono" ? "Bono" : euros(a.price_cents)),
    },
  ];

  const leadColumns: Column<Lead>[] = [
    { key: "fecha", header: "Fecha", filter: { type: "select", value: (l) => monthLabel(l.created_at) }, sortValue: (l) => time(l.created_at), cell: (l) => shortDay(l.created_at) },
    { key: "nombre", header: "Nombre", filter: { type: "text", value: (l) => l.name }, cell: (l) => l.name },
    { key: "contacto", header: "Contacto", filter: { type: "text", value: (l) => `${l.email} ${l.phone}` }, cell: (l) => <span className="text-sm">{[l.email, l.phone].filter(Boolean).join(" · ")}</span> },
    { key: "tipo", header: "Tipo", filter: { type: "select", value: (l) => l.session_type || "—" }, cell: (l) => l.session_type || "—" },
    {
      key: "reserva", header: "Reservó sesión", filter: { type: "select", value: (l) => (l.booked_at ? "Sí" : "No"), order: ["Sí", "No"] },
      cell: (l) => (l.booked_at ? <Badge variant="secondary">Sí</Badge> : <Badge variant="outline">No · llamar</Badge>),
    },
  ];

  return (
    <AreaLayout title="Gestión de la consulta">
      <p className="mb-4 flex flex-wrap gap-4 text-sm">
        {profile?.role === "admin" && (
          <Link href="/panel" className="text-primary hover:underline">← Volver a mi panel de consulta</Link>
        )}
        <Link href="/acceso/nueva-contrasena" className="text-primary hover:underline">Cambiar mi contraseña</Link>
      </p>

      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Psicólogas" value={String(psychologists.length)} />
        <Kpi label="Pacientes activos" value={String(totals.activePatients)} />
        <Kpi label="Sesiones este mes" value={String(totals.sessionsMonth)} />
        <Kpi label="Pendiente de cobro" value={euros(totals.pendiente)} />
      </div>

      <p className="mb-4 text-xs text-muted-foreground">
        Pulsa el nombre de una columna para ordenar y usa la fila de debajo para filtrar.
      </p>

      <Tabs defaultValue="psicologas">
        <TabsList className="mb-6 max-w-full justify-start overflow-x-auto">
          <TabsTrigger value="psicologas">Psicólogas</TabsTrigger>
          <TabsTrigger value="pacientes">Pacientes ({patientRows.filter((r) => r.patient.active).length})</TabsTrigger>
          <TabsTrigger value="citas">Citas</TabsTrigger>
          <TabsTrigger value="leads">Leads</TabsTrigger>
        </TabsList>

        <TabsContent value="psicologas">
          <DataTable rows={psyRows} columns={psyColumns} rowKey={(r) => r.psychologist.id} defaultSort={{ key: "nombre", dir: "asc" }} />
          <h2 className="mb-2 mt-8 font-serif text-lg font-semibold">Equipo de gestión</h2>
          <ul className="space-y-1 text-sm">
            {team.map((p) => (
              <li key={p.id}>
                {p.full_name || p.email} <span className="text-muted-foreground">· {p.email}{p.notification_email ? ` · avisos a ${p.notification_email}` : ""}</span>
              </li>
            ))}
          </ul>
        </TabsContent>

        <TabsContent value="pacientes">
          <DataTable rows={patientRows} columns={patientColumns} rowKey={(r) => r.patient.id}
            defaultSort={{ key: "paciente", dir: "asc" }} empty="Ningún paciente cumple los filtros." />
        </TabsContent>

        <TabsContent value="citas">
          <DataTable rows={data.appointments} columns={apptColumns} rowKey={(a) => a.id}
            defaultSort={{ key: "fecha", dir: "desc" }} empty="Ninguna cita cumple los filtros." />
        </TabsContent>

        <TabsContent value="leads">
          <DataTable rows={data.leads} columns={leadColumns} rowKey={(l) => l.id}
            defaultSort={{ key: "fecha", dir: "desc" }} empty="No hay leads con esos filtros." />
        </TabsContent>
      </Tabs>

      <p className="mt-10 text-xs text-muted-foreground">
        Vista de solo lectura. Las notas de sesión, claves del proceso, tareas y consentimientos son
        datos clínicos y solo los ve la psicóloga de cada paciente.
      </p>
    </AreaLayout>
  );
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <Card className="gap-1 py-4">
      <CardHeader className="px-4">
        <CardTitle className="text-sm font-normal text-muted-foreground">{label}</CardTitle>
      </CardHeader>
      <CardContent className="px-4 text-2xl font-semibold">{value}</CardContent>
    </Card>
  );
}

export default function Gestion() {
  return (
    <RequireRole role="gestion">
      <GestionPanel />
    </RequireRole>
  );
}
