-- ─────────────────────────────────────────────────────────────────────────────
-- VIDEOLLAMADA NATIVA DENTRO DE LA SESIÓN (docs/videollamada.md)
--
-- La psicóloga y el paciente de una cita se ven y se oyen en /videollamada/<cita>
-- con WebRTC del navegador (conexión directa y cifrada entre los dos). La
-- señalización va por Supabase Realtime, en un canal PRIVADO por cita
-- («videollamada:<id de la cita>»), y el relé de reserva es Cloudflare TURN
-- (credenciales temporales que da api/videollamada/ice-servers.ts).
--
-- · videollamadas: solo registra que la llamada existió y cuándo (y sirve para
--   que el paciente vea que ya está iniciada). NO se guarda audio, vídeo,
--   mensajes de señalización ni nada del contenido de la sesión.
--   Lectura: la psicóloga y el paciente de la cita. Escritura: solo el servidor
--   (funciones videollamada_iniciar / videollamada_finalizar, service_role).
-- · Políticas nuevas en realtime.messages: solo la psicóloga y el paciente de
--   la cita pueden escuchar y enviar (broadcast y presence) en su canal. El
--   paciente, además, solo dentro de su ventana horaria (desde 10 min antes de
--   la cita hasta 30 min después de su fin) o si la psicóloga ya la ha iniciado.
--   Las horas se comparan como instantes (timestamptz), así que la ventana es
--   la misma en hora de Madrid que en cualquier otra.
--
-- Solo añade cosas: no modifica ni borra tablas, columnas ni políticas existentes.
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists public.videollamadas (
  id              uuid primary key default gen_random_uuid(),
  appointment_id  uuid not null references public.appointments (id) on delete cascade,
  started_by      uuid references public.profiles (id) on delete set null,
  started_at      timestamptz not null default now(),
  ended_at        timestamptz,
  constraint videollamadas_fin_posterior check (ended_at is null or ended_at >= started_at)
);
create index if not exists videollamadas_appointment_idx on public.videollamadas (appointment_id, started_at desc);
-- Como mucho una llamada abierta por cita.
create unique index if not exists videollamadas_una_abierta
  on public.videollamadas (appointment_id) where ended_at is null;
alter table public.videollamadas enable row level security;

-- Una llamada abierta deja de contar como «en curso» a las 4 horas (si la
-- psicóloga cerró la pestaña sin colgar, no se queda abierta para siempre).
-- Mismo valor que VIDEOLLAMADA_ABIERTA_HORAS en shared/videollamada.ts.

-- ¿Qué papel tiene un usuario en la videollamada de una cita?
-- 'psicologa' | 'paciente' | null (ninguno, cita cancelada o cuenta desactivada).
create or replace function public.videollamada_rol(p_appointment uuid, p_user uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
           when pa.id = p_user and pa.active then 'paciente'
           when ps.id = p_user and ps.role = 'admin' and ps.active then 'psicologa'
         end
    from public.appointments a
    join public.profiles pa on pa.id = a.patient_id
    left join public.profiles ps on ps.id = pa.psychologist_id
   where a.id = p_appointment
     and a.status <> 'cancelada'
     and p_user is not null;
$$;

-- ¿Hay una llamada en curso (iniciada por la psicóloga y sin colgar)?
create or replace function public.videollamada_en_curso(p_appointment uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.videollamadas v
     where v.appointment_id = p_appointment
       and v.ended_at is null
       and v.started_at > now() - interval '4 hours'
  );
$$;

-- ¿Puede entrar ahora? 'psicologa' | 'paciente' | 'fuera_de_horario' | null.
create or replace function public.videollamada_acceso(p_appointment uuid, p_user uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  v_rol text := public.videollamada_rol(p_appointment, p_user);
  v_start timestamptz;
  v_minutes integer;
begin
  if v_rol is null then return null; end if;
  if v_rol = 'psicologa' then return v_rol; end if;
  select starts_at, duration_minutes into v_start, v_minutes
    from public.appointments where id = p_appointment;
  if now() >= v_start - interval '10 minutes'
     and now() <= v_start + make_interval(mins => v_minutes + 30) then
    return v_rol;
  end if;
  if public.videollamada_en_curso(p_appointment) then return v_rol; end if;
  return 'fuera_de_horario';
end;
$fn$;

-- La psicóloga inicia la llamada (si ya había una abierta, se reutiliza).
create or replace function public.videollamada_iniciar(p_appointment uuid, p_user uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_id uuid;
begin
  if public.videollamada_rol(p_appointment, p_user) is distinct from 'psicologa' then
    raise exception 'NOT_ALLOWED';
  end if;
  -- Llamadas abiertas «olvidadas» (más de 4 horas): se dan por terminadas.
  update public.videollamadas
     set ended_at = greatest(started_at, now() - interval '4 hours')
   where appointment_id = p_appointment and ended_at is null
     and started_at <= now() - interval '4 hours';
  insert into public.videollamadas (appointment_id, started_by)
  values (p_appointment, p_user)
  on conflict (appointment_id) where ended_at is null do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.videollamadas
     where appointment_id = p_appointment and ended_at is null;
  end if;
  return v_id;
end;
$fn$;

-- Uno de los dos cuelga: la llamada abierta se da por terminada.
create or replace function public.videollamada_finalizar(p_appointment uuid, p_user uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if public.videollamada_rol(p_appointment, p_user) is null then
    raise exception 'NOT_ALLOWED';
  end if;
  update public.videollamadas set ended_at = now()
   where appointment_id = p_appointment and ended_at is null;
  return found;
end;
$fn$;

-- Solo el servidor (service_role) las llama directamente.
revoke all on function public.videollamada_rol(uuid, uuid) from public, anon, authenticated;
revoke all on function public.videollamada_en_curso(uuid) from public, anon, authenticated;
revoke all on function public.videollamada_acceso(uuid, uuid) from public, anon, authenticated;
revoke all on function public.videollamada_iniciar(uuid, uuid) from public, anon, authenticated;
revoke all on function public.videollamada_finalizar(uuid, uuid) from public, anon, authenticated;
grant execute on function public.videollamada_rol(uuid, uuid) to service_role;
grant execute on function public.videollamada_en_curso(uuid) to service_role;
grant execute on function public.videollamada_acceso(uuid, uuid) to service_role;
grant execute on function public.videollamada_iniciar(uuid, uuid) to service_role;
grant execute on function public.videollamada_finalizar(uuid, uuid) to service_role;

-- Para las políticas (usuario actual): ¿es participante de la cita?
create or replace function public.videollamada_es_participante(p_appointment uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.videollamada_rol(p_appointment, auth.uid()) is not null;
$$;
revoke all on function public.videollamada_es_participante(uuid) from public, anon;
grant execute on function public.videollamada_es_participante(uuid) to authenticated;

-- Para las políticas de Realtime: ¿puede el usuario actual usar este canal?
-- Solo «videollamada:<uuid>» y solo quien puede entrar ahora a esa cita.
create or replace function public.videollamada_canal_permitido(p_topic text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $fn$
begin
  if p_topic is null
     or p_topic !~ '^videollamada:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    return false;
  end if;
  return public.videollamada_acceso(substr(p_topic, 14)::uuid, auth.uid()) in ('psicologa', 'paciente');
end;
$fn$;
revoke all on function public.videollamada_canal_permitido(text) from public, anon;
grant execute on function public.videollamada_canal_permitido(text) to authenticated;

drop policy if exists "videollamadas: participantes leen" on public.videollamadas;
create policy "videollamadas: participantes leen"
  on public.videollamadas for select
  to authenticated
  using (public.videollamada_es_participante(appointment_id));
-- (Sin políticas de insert/update/delete: escribe solo el servidor.)

-- Canal privado de señalización (Supabase Realtime Authorization).
drop policy if exists "videollamada: participantes reciben" on realtime.messages;
create policy "videollamada: participantes reciben"
  on realtime.messages for select
  to authenticated
  using (
    realtime.messages.extension in ('broadcast', 'presence')
    and public.videollamada_canal_permitido((select realtime.topic()))
  );

drop policy if exists "videollamada: participantes envían" on realtime.messages;
create policy "videollamada: participantes envían"
  on realtime.messages for insert
  to authenticated
  with check (
    realtime.messages.extension in ('broadcast', 'presence')
    and public.videollamada_canal_permitido((select realtime.topic()))
  );
