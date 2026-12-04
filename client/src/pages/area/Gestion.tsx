import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/contexts/AuthContext";
import { supabase, type Appointment, type Bono, type Invoice, type Profile } from "@/lib/supabase";
import { SESSION_TYPES, euros, isPendingPayment } from "@/lib/tariffs";
import { AreaLayout, RequireRole } from "./AreaLayout";
import { formatDay, formatTime } from "./format";

// Panel de gestión: visión de toda la consulta (todas las psicólogas, sus
// pacientes, citas, cobros y leads). Solo lectura y sin datos clínicos: las
// notas, claves, tareas y consentimientos no se cargan (y la base de datos
// tampoco se los da a una cuenta de gestión).

const ALL = "todas";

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

const normalize = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function monthStart(d = new Date()): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function GestionPanel() {
  const { profile } = useAuth();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [psy, setPsy] = useState<string>(ALL);
  const [query, setQuery] = useState("");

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
  const matchesPsy = (patientId: string) => psy === ALL || psyOf(patientId) === psy;
  const q = normalize(query.trim());
  const filteredPatients = patientRows.filter(
    (r) =>
      (psy === ALL || r.patient.psychologist_id === psy) &&
      (!q || normalize(`${r.patient.full_name} ${r.patient.email} ${r.patient.phone ?? ""}`).includes(q))
  );
  const now = Date.now();
  const upcoming = data.appointments
    .filter((a) => a.status === "programada" && new Date(a.starts_at).getTime() >= now && matchesPsy(a.patient_id))
    .slice(0, 100);
  const recent = data.appointments
    .filter((a) => new Date(a.starts_at).getTime() < now && matchesPsy(a.patient_id))
    .slice(-50)
    .reverse();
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

  const apptTable = (list: Appointment[], empty: string) =>
    list.length === 0 ? (
      <p className="text-muted-foreground">{empty}</p>
    ) : (
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Fecha</TableHead>
            <TableHead>Paciente</TableHead>
            <TableHead>Psicóloga</TableHead>
            <TableHead>Tipo</TableHead>
            <TableHead>Estado</TableHead>
            <TableHead className="text-right">Importe</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {list.map((a) => (
            <TableRow key={a.id}>
              <TableCell>{formatDay(a.starts_at)} · {formatTime(a.starts_at)}</TableCell>
              <TableCell>{name(a.patient_id)}</TableCell>
              <TableCell>{name(psyOf(a.patient_id))}</TableCell>
              <TableCell>{SESSION_TYPES[a.session_type]?.label ?? a.session_type} · {a.modality}</TableCell>
              <TableCell>
                <Badge variant={a.status === "cancelada" ? "outline" : "secondary"}>{a.status}</Badge>
              </TableCell>
              <TableCell className="text-right">
                {a.session_type === "bono" ? "Bono" : euros(a.price_cents)}
                {isPendingPayment(a) && new Date(a.starts_at).getTime() < now && (
                  <span className="ml-1 text-destructive">· sin cobrar</span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );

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

      <Tabs defaultValue="psicologas">
        <TabsList className="mb-6 max-w-full justify-start overflow-x-auto">
          <TabsTrigger value="psicologas">Psicólogas</TabsTrigger>
          <TabsTrigger value="pacientes">Pacientes ({patientRows.filter((r) => r.patient.active).length})</TabsTrigger>
          <TabsTrigger value="citas">Citas</TabsTrigger>
          <TabsTrigger value="leads">Leads</TabsTrigger>
        </TabsList>

        {psychologists.length > 1 && (
          <div className="mb-4">
            <Select value={psy} onValueChange={setPsy}>
              <SelectTrigger className="w-full sm:w-72"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Todas las psicólogas</SelectItem>
                {psychologists.map((p) => (
                  <SelectItem key={p.id} value={p.id}>{p.full_name || p.email}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        <TabsContent value="psicologas">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Psicóloga</TableHead>
                  <TableHead className="text-right">Pacientes activos</TableHead>
                  <TableHead className="text-right">Sesiones este mes</TableHead>
                  <TableHead className="text-right">Próximas citas</TableHead>
                  <TableHead className="text-right">Cobrado este mes</TableHead>
                  <TableHead className="text-right">Facturado este mes</TableHead>
                  <TableHead className="text-right">Pendiente</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {psyRows.map((r) => (
                  <TableRow key={r.psychologist.id}>
                    <TableCell>
                      <div className="font-medium">{r.psychologist.full_name || r.psychologist.email}</div>
                      <div className="text-xs text-muted-foreground">{r.psychologist.email}</div>
                    </TableCell>
                    <TableCell className="text-right">{r.activePatients} <span className="text-muted-foreground">/ {r.totalPatients}</span></TableCell>
                    <TableCell className="text-right">{r.sessionsMonth}</TableCell>
                    <TableCell className="text-right">{r.upcoming}</TableCell>
                    <TableCell className="text-right">{euros(r.cobradoMes)}</TableCell>
                    <TableCell className="text-right">{euros(r.facturadoMes)}</TableCell>
                    <TableCell className="text-right">{euros(r.pendiente)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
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
          <Input className="mb-4 sm:w-72" placeholder="Buscar paciente…" value={query} onChange={(e) => setQuery(e.target.value)} />
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Paciente</TableHead>
                  <TableHead>Psicóloga</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead className="text-right">Sesiones</TableHead>
                  <TableHead>Última</TableHead>
                  <TableHead>Próxima</TableHead>
                  <TableHead className="text-right">Debe</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredPatients.map((r) => (
                  <TableRow key={r.patient.id}>
                    <TableCell>
                      <div className="font-medium">{r.patient.full_name || r.patient.email}</div>
                      <div className="text-xs text-muted-foreground">
                        {[r.patient.email, r.patient.phone, r.patient.external_center].filter(Boolean).join(" · ")}
                      </div>
                    </TableCell>
                    <TableCell>{r.psychologist ? r.psychologist.full_name || r.psychologist.email : "—"}</TableCell>
                    <TableCell>
                      <Badge variant={r.patient.active ? "secondary" : "outline"}>{r.patient.active ? "Activo" : "Inactivo"}</Badge>
                    </TableCell>
                    <TableCell className="text-right">{r.sessions}</TableCell>
                    <TableCell>{r.last ? formatDay(r.last.starts_at) : "—"}</TableCell>
                    <TableCell>{r.next ? `${formatDay(r.next.starts_at)} · ${formatTime(r.next.starts_at)}` : "—"}</TableCell>
                    <TableCell className={`text-right ${r.debt ? "text-destructive" : ""}`}>{r.debt ? euros(r.debt) : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </TabsContent>

        <TabsContent value="citas">
          <h2 className="mb-2 font-serif text-lg font-semibold">Próximas</h2>
          <div className="overflow-x-auto">{apptTable(upcoming, "No hay citas programadas.")}</div>
          <h2 className="mb-2 mt-8 font-serif text-lg font-semibold">Últimas 50</h2>
          <div className="overflow-x-auto">{apptTable(recent, "Todavía no hay citas pasadas.")}</div>
        </TabsContent>

        <TabsContent value="leads">
          {data.leads.length === 0 ? (
            <p className="text-muted-foreground">No hay leads todavía.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Fecha</TableHead>
                    <TableHead>Nombre</TableHead>
                    <TableHead>Contacto</TableHead>
                    <TableHead>Reservó sesión</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.leads.map((l) => (
                    <TableRow key={l.id}>
                      <TableCell>{formatDay(l.created_at)}</TableCell>
                      <TableCell>{l.name}</TableCell>
                      <TableCell className="text-sm">{[l.email, l.phone].filter(Boolean).join(" · ")}</TableCell>
                      <TableCell>
                        {l.booked_at ? <Badge variant="secondary">Sí</Badge> : <Badge variant="outline">No · llamar</Badge>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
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
