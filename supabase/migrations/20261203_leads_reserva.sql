-- ─────────────────────────────────────────────────────────────────────────────
-- LEADS DEL FORMULARIO WEB Y RESERVA DE LA PRIMERA SESIÓN — docs/leads-reserva.md
--
-- · leads: cada envío del formulario de la web. Se guarda siempre, reserve o
--   no. El token (64 hex) es la «llave» de la página /reservar/<token>.
-- · lead_booking_settings: horario en el que se ofrecen primeras sesiones.
--   Los huecos se calculan solos: dentro de ese horario, fuera de los días de
--   Psicolink y sin chocar con citas ni eventos de la agenda.
-- · lead_free_slots(): esos huecos. book_lead(): reserva uno en una sola
--   transacción (crea la ficha del paciente y la cita de primera sesión).
-- Solo las funciones de Vercel (service_role) leen y escriben; la psicóloga
-- puede leer los leads desde el panel.
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists public.leads (
  id                uuid primary key default gen_random_uuid(),
  token             text not null unique
                    default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
                    check (token ~ '^[0-9a-f]{64}$'),
  created_at        timestamptz not null default now(),
  name              text not null,
  email             text not null,
  phone             text,
  session_type      text,
  what_to_work      text,
  previous_therapy  text,
  wants_process     text,
  message           text,
  form_location     text,
  patient_id        uuid references public.profiles (id) on delete set null,
  appointment_id    uuid references public.appointments (id) on delete set null,
  booked_at         timestamptz,
  -- Aviso a la consulta: cuándo se mandó y con qué estado («reservada» o
  -- «sin_reserva»). Si reserva después de un aviso «sin_reserva», se manda
  -- otro aviso y pasa a «reservada».
  notified_at       timestamptz,
  notified_status   text check (notified_status in ('reservada', 'sin_reserva'))
);
create index if not exists leads_pending_idx on public.leads (created_at) where notified_status is distinct from 'reservada';
alter table public.leads enable row level security;
drop policy if exists "leads: admin lee" on public.leads;
create policy "leads: admin lee" on public.leads for select to authenticated using (public.is_admin());

create table if not exists public.lead_booking_settings (
  id                 int primary key default 1 check (id = 1),
  enabled            boolean not null default true,
  weekdays           int[] not null default '{1,2,3,4,5}',  -- ISO: 1 = lunes … 7 = domingo
  day_start          time not null default '11:00',
  day_end            time not null default '21:00',          -- la sesión tiene que acabar antes
  slot_minutes       int not null default 50 check (slot_minutes between 30 and 120),
  step_minutes       int not null default 60 check (step_minutes in (30, 60, 90, 120)),
  min_advance_hours  int not null default 24 check (min_advance_hours >= 0),
  window_days        int not null default 14 check (window_days between 1 and 60),
  price_cents        int not null default 2500 check (price_cents >= 0),
  updated_at         timestamptz not null default now()
);
insert into public.lead_booking_settings (id) values (1) on conflict (id) do nothing;
alter table public.lead_booking_settings enable row level security;
drop policy if exists "lead_booking_settings: admin lee" on public.lead_booking_settings;
create policy "lead_booking_settings: admin lee" on public.lead_booking_settings
  for select to authenticated using (public.is_admin());

-- ¿Ese día es de Psicolink? Lo marcado a mano en la agenda (agenda_days) y, si
-- no hay nada, miércoles y viernes (igual que client/src/lib/psicolink.ts).
create or replace function public.is_psicolink_day(p_day date)
returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select d.psicolink from public.agenda_days d where d.day = p_day),
    extract(isodow from p_day)::int in (3, 5));
$$;
revoke all on function public.is_psicolink_day(date) from public, anon, authenticated;

-- Huecos libres para una primera sesión (hora de Madrid).
create or replace function public.lead_free_slots()
returns table (starts_at timestamptz, ends_at timestamptz)
language plpgsql stable security definer set search_path = '' as $fn$
declare
  v_cfg public.lead_booking_settings%rowtype;
  v_psych uuid := (select id from public.profiles where role = 'admin' order by created_at limit 1);
  v_today date := (now() at time zone 'Europe/Madrid')::date;
  v_day date;
  v_t time;
  v_s timestamptz;
  v_e timestamptz;
begin
  select * into v_cfg from public.lead_booking_settings where id = 1;
  if not found or not v_cfg.enabled or v_psych is null then
    return;
  end if;
  for i in 0 .. v_cfg.window_days loop
    v_day := v_today + i;
    continue when not (extract(isodow from v_day)::int = any (v_cfg.weekdays));
    continue when public.is_psicolink_day(v_day);
    v_t := v_cfg.day_start;
    while v_t + make_interval(mins => v_cfg.slot_minutes) <= v_cfg.day_end
          and v_t >= v_cfg.day_start loop  -- evita dar la vuelta a medianoche
      v_s := (v_day + v_t) at time zone 'Europe/Madrid';
      v_e := v_s + make_interval(mins => v_cfg.slot_minutes);
      if v_s >= now() + make_interval(hours => v_cfg.min_advance_hours)
         and not public.agenda_busy(v_psych, v_s, v_e) then
        starts_at := v_s; ends_at := v_e;
        return next;
      end if;
      v_t := v_t + make_interval(mins => v_cfg.step_minutes);
    end loop;
  end loop;
end;
$fn$;
revoke all on function public.lead_free_slots() from public, anon, authenticated;
grant execute on function public.lead_free_slots() to service_role;

-- Reserva de la primera sesión por un lead.
--   Errores: LEAD_NOT_FOUND, LEAD_ALREADY_BOOKED, ALREADY_PATIENT, SLOT_UNAVAILABLE.
create or replace function public.book_lead(p_token text, p_starts_at timestamptz)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $fn$
declare
  v_lead public.leads%rowtype;
  v_cfg public.lead_booking_settings%rowtype;
  v_patient uuid;
  v_appt uuid;
  v_notes text;
begin
  select * into v_lead from public.leads where token = p_token for update;
  if not found then
    raise exception 'LEAD_NOT_FOUND';
  end if;
  if v_lead.appointment_id is not null then
    raise exception 'LEAD_ALREADY_BOOKED';
  end if;
  select * into v_cfg from public.lead_booking_settings where id = 1;

  -- Una reserva de lead cada vez: dos personas no pueden coger la misma hora.
  perform pg_advisory_xact_lock(hashtext('siloz_lead_booking'));
  if not exists (select 1 from public.lead_free_slots() f where f.starts_at = p_starts_at) then
    raise exception 'SLOT_UNAVAILABLE';
  end if;

  -- Si ya tiene ficha (es paciente o ya reservó con otro envío), no se crea
  -- otra: que hable con la consulta.
  if exists (select 1 from public.profiles
              where role = 'patient' and lower(email) = lower(v_lead.email) and v_lead.email <> '') then
    raise exception 'ALREADY_PATIENT';
  end if;

  insert into public.profiles (role, full_name, email, phone)
  values ('patient', v_lead.name, lower(v_lead.email), nullif(v_lead.phone, ''))
  returning id into v_patient;

  insert into public.appointments (
    patient_id, starts_at, duration_minutes, modality, status,
    session_type, price_cents, origin
  ) values (
    v_patient, p_starts_at, v_cfg.slot_minutes, 'online', 'programada',
    'primera', v_cfg.price_cents, 'reserva_paciente'
  ) returning id into v_appt;

  v_notes := 'Reservada desde el formulario de la web.'
    || coalesce(E'\nQué quiere trabajar: ' || nullif(v_lead.what_to_work, ''), '')
    || coalesce(E'\nTerapia previa: ' || nullif(v_lead.previous_therapy, ''), '')
    || coalesce(E'\nBusca proceso terapéutico: ' || nullif(v_lead.wants_process, ''), '')
    || coalesce(E'\nMensaje: ' || nullif(v_lead.message, ''), '');
  insert into public.appointment_notes (appointment_id, notes) values (v_appt, left(v_notes, 50000));

  update public.leads
     set patient_id = v_patient, appointment_id = v_appt, booked_at = now()
   where id = v_lead.id;

  return jsonb_build_object(
    'lead_id', v_lead.id,
    'appointment_id', v_appt,
    'patient_id', v_patient,
    'starts_at', p_starts_at,
    'ends_at', p_starts_at + make_interval(mins => v_cfg.slot_minutes),
    'duration_minutes', v_cfg.slot_minutes,
    'price_cents', v_cfg.price_cents,
    'iban', (select s.iban from public.consent_settings s where s.id = 1)
  );
end;
$fn$;
revoke all on function public.book_lead(text, timestamptz) from public, anon, authenticated;
grant execute on function public.book_lead(text, timestamptz) to service_role;

-- 4 dic. 2026: sin sábados (decisión de Alberto). En la BD ya creada:
update public.lead_booking_settings set weekdays = '{1,2,3,4,5}', updated_at = now() where id = 1;
