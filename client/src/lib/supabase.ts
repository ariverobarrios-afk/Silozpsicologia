import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { SUPABASE_PUBLIC_URL, SUPABASE_PUBLISHABLE_KEY } from "../../../shared/supabasePublic";

// Claves PÚBLICAS de Supabase (pensadas para el navegador; la seguridad real
// la ponen las políticas RLS de supabase/schema.sql). Por defecto las de
// shared/supabasePublic.ts; se pueden sobrescribir con VITE_ o con el
// NEXT_PUBLIC_ que crea la integración Supabase ↔ Vercel.
const env = import.meta.env;
const url: string | undefined =
  env.VITE_SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || SUPABASE_PUBLIC_URL;
const anonKey: string | undefined =
  env.VITE_SUPABASE_ANON_KEY ||
  env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  SUPABASE_PUBLISHABLE_KEY;

export const supabaseConfigured = Boolean(url && anonKey);

// Si faltan las claves, el resto de la web sigue funcionando y el área privada
// muestra un aviso en lugar de romper.
export const supabase: SupabaseClient | null = supabaseConfigured
  ? createClient(url!, anonKey!, {
      // "implicit": los enlaces de invitación que genera el servidor no admiten PKCE.
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "implicit" },
    })
  : null;

// admin = psicóloga · patient = paciente · gestor = gestión de la consulta (no psicóloga)
export type Role = "admin" | "patient" | "gestor";

export type ProcessType = "individual" | "pareja";

export interface Profile {
  id: string;
  role: Role;
  full_name: string;
  email: string; // '' si no tenemos su email
  phone: string | null;
  active: boolean;
  process_type: ProcessType | null;
  special_price_cents: number | null; // tarifa especial de la sesión suelta (null = la normal)
  tax_id: string | null; // DNI/NIF para las facturas
  address: string | null;
  invited_at: string | null; // null = nunca se le ha enviado la invitación
  external_center: string | null; // centro o empresa del que viene (null = propio)
  psychologist_id: string | null; // psicóloga a la que pertenece el paciente
  notification_email?: string | null; // email real de avisos si el de acceso no es un buzón (gestión)
  gestion?: boolean; // puede ver el panel de gestión (/gestion); falta si la migración no está aplicada
  created_at: string;
}

export type Modality = "presencial" | "online";
export type AppointmentStatus = "programada" | "realizada" | "cancelada";

export type SessionType = "primera" | "individual" | "pareja" | "bono";

// De dónde viene la cita: creada por la psicóloga o reservada por el paciente.
export type AppointmentOrigin = "manual" | "reserva_paciente";

export interface Appointment {
  id: string;
  patient_id: string;
  starts_at: string;
  duration_minutes: number;
  modality: Modality;
  status: AppointmentStatus;
  session_type: SessionType;
  price_cents: number; // precio congelado al crear la cita (0 si va con bono)
  paid_at: string | null; // null = pendiente de pago
  bono_id: string | null;
  invoice_skipped_at: string | null; // marcado «no facturar»
  payment_method: PaymentMethod | null; // cómo se cobró (null si no consta)
  origin: AppointmentOrigin;
}

// Hueco que la psicóloga ha abierto en su agenda para que un paciente lo reserve.
export type SlotStatus = "abierto" | "reservado" | "cerrado";
export interface AgendaSlot {
  id: string;
  starts_at: string;
  ends_at: string;
  status: SlotStatus;
}

// Ajustes de la reserva de citas (tabla booking_settings, una sola fila).
export interface BookingSettings {
  min_advance_hours: number; // antelación mínima para reservar
  max_window_days: number; // hasta cuántos días vista se puede reservar
  cancel_limit_hours: number; // hasta cuántas horas antes se puede cancelar
}

export interface Bono {
  id: string;
  patient_id: string;
  sessions_total: number;
  price_cents: number;
  paid_at: string | null;
  invoice_skipped_at: string | null; // marcado «no facturar»
  payment_method: PaymentMethod | null; // cómo se cobró (null si no consta)
  created_at: string;
}

// Notas de una sesión (tabla aparte: el paciente nunca las ve).
export interface SessionNotes {
  appointment_id: string;
  notes: string; // notas de la sesión ('' si no hay)
  next_notes: string; // notas para la próxima sesión ('' si no hay)
}

// Evento de la agenda (tarea, reunión…): bloquea horas, sin paciente ni pago.
export interface AgendaEvent {
  id: string;
  title: string;
  starts_at: string;
  duration_minutes: number;
}

export const STATUS_LABEL: Record<AppointmentStatus, string> = {
  programada: "Programada",
  realizada: "Realizada",
  cancelada: "Cancelada",
};

export const MODALITY_LABEL: Record<Modality, string> = {
  presencial: "Presencial",
  online: "Online",
};

export type PaymentMethod = "transferencia" | "bizum" | "efectivo" | "tarjeta";

export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  transferencia: "Transferencia bancaria",
  bizum: "Bizum",
  efectivo: "Efectivo",
  tarjeta: "Tarjeta",
};

export interface InvoiceIssuer {
  name: string;
  tax_id: string;
  address: string;
  email: string;
  phone: string;
  bank_name: string;
  bank_swift: string;
  exemption_note: string;
}

// Factura emitida: copia congelada de todos los datos (no cambia aunque luego
// cambien el paciente, la cita o los datos del emisor).
export interface Invoice {
  id: string;
  series: string;
  number: number;
  code: string;
  issue_date: string; // yyyy-MM-dd
  patient_id: string;
  recipient_name: string;
  recipient_tax_id: string | null;
  recipient_address: string | null;
  issuer: InvoiceIssuer;
  description: string;
  quantity: number;
  unit_price_cents: number;
  vat_percent: number;
  total_cents: number;
  payment_method: PaymentMethod | null; // null en facturas importadas sin ese dato
  appointment_id: string | null;
  bono_id: string | null;
  imported: boolean; // emitida antes de la web (importada de la hoja de Silvia)
  operation_date: string | null; // fecha del cobro (yyyy-MM-dd), si consta
  created_at: string;
}

export interface InvoiceSettings {
  issuer_name: string;
  issuer_tax_id: string;
  issuer_address: string;
  issuer_email: string;
  issuer_phone: string;
  bank_name: string;
  bank_swift: string;
  series: string;
  number_digits: number;
  next_number: number;
  last_date: string | null; // no se puede facturar con fecha anterior
  exemption_note: string;
}
