-- Videollamada: quién puede entrar, la ventana horaria del paciente, el
-- registro de la llamada y el canal privado de Realtime. Se ejecuta con
-- supabase/tests/run.sh (después de tareas.test.sql, sobre la misma base).
\set ON_ERROR_STOP 1
\set QUIET 1

create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FALLO: %', msg; end if;
end $$;
create or replace function pg_temp.expect_error(stmt text, pattern text) returns void language plpgsql as $$
begin
  begin execute stmt;
  exception when others then
    if sqlerrm not ilike '%' || pattern || '%' then raise exception 'FALLO: se esperaba «%» y llegó «%»', pattern, sqlerrm; end if;
    return;
  end;
  raise exception 'FALLO: se esperaba el error «%» (%)', pattern, stmt;
end $$;

\set adm  '00000000-0000-0000-0000-0000000009a0'
\set adm2 '00000000-0000-0000-0000-0000000009a9'
\set p1   '00000000-0000-0000-0000-0000000009a1'
\set p2   '00000000-0000-0000-0000-0000000009a2'
\set pin  '00000000-0000-0000-0000-0000000009a3'
\set ahora   '00000000-0000-0000-0000-0000000009b1'
\set manana  '00000000-0000-0000-0000-0000000009b2'
\set cancel  '00000000-0000-0000-0000-0000000009b3'
\set otra    '00000000-0000-0000-0000-0000000009b4'
\set inact   '00000000-0000-0000-0000-0000000009b5'

insert into public.profiles (id, role, full_name, email, active) values
  (:'adm',  'admin', 'Psico Video', 'psico-video@example.com', true),
  (:'adm2', 'admin', 'Otra Psico',  'otra-psico@example.com', true);
insert into public.profiles (id, role, full_name, email, active, psychologist_id) values
  (:'p1',  'patient', 'Video Uno', 'v1@example.com', true,  :'adm'),
  (:'p2',  'patient', 'Video Dos', 'v2@example.com', true,  :'adm'),
  (:'pin', 'patient', 'Video Inactivo', 'vi@example.com', false, :'adm');
-- Citas en punto o y media (restricción de la agenda): «ahora» empezó hace poco.
insert into public.appointments (id, patient_id, starts_at, duration_minutes, status) values
  (:'ahora',  :'p1', date_trunc('hour', now()), 60, 'programada'),
  (:'manana', :'p1', date_trunc('hour', now()) + interval '1 day', 50, 'programada'),
  (:'cancel', :'p1', date_trunc('hour', now()), 60, 'cancelada'),
  (:'otra',   :'p2', date_trunc('hour', now()), 60, 'programada'),
  (:'inact',  :'pin', date_trunc('hour', now()), 60, 'programada');

-- ── Papeles y ventana horaria (lo que usa el servidor).
set role service_role;
select pg_temp.ok(public.videollamada_acceso(:'ahora', :'p1') = 'paciente', 'paciente dentro de su ventana');
select pg_temp.ok(public.videollamada_acceso(:'ahora', :'adm') = 'psicologa', 'su psicóloga');
select pg_temp.ok(public.videollamada_acceso(:'ahora', :'adm2') is null, 'otra psicóloga no es de esta cita');
select pg_temp.ok(public.videollamada_acceso(:'ahora', :'p2') is null, 'otro paciente no entra');
select pg_temp.ok(public.videollamada_acceso(:'cancel', :'p1') is null, 'cita cancelada: nadie');
select pg_temp.ok(public.videollamada_acceso(:'cancel', :'adm') is null, 'cita cancelada: ni la psicóloga');
select pg_temp.ok(public.videollamada_acceso(:'inact', :'pin') is null, 'cuenta desactivada');
select pg_temp.ok(public.videollamada_acceso(:'manana', :'p1') = 'fuera_de_horario', 'mañana: fuera de horario');
select pg_temp.ok(public.videollamada_acceso(:'manana', :'adm') = 'psicologa', 'la psicóloga puede iniciarla cuando quiera');
select pg_temp.ok(public.videollamada_acceso('00000000-0000-0000-0000-000000000000', :'adm') is null, 'cita inexistente');

-- Bordes de la ventana: 10 min antes del inicio y 30 min después del fin.
update public.appointments set starts_at = date_trunc('hour', now()) + interval '1 hour' where id = :'otra';
select pg_temp.ok(
  public.videollamada_acceso(:'otra', :'p2') = case when now() >= date_trunc('hour', now()) + interval '50 minutes'
                                                    then 'paciente' else 'fuera_de_horario' end,
  'desde 10 minutos antes');
update public.appointments set starts_at = date_trunc('hour', now()) - interval '2 hours', duration_minutes = 60 where id = :'otra';
select pg_temp.ok(
  public.videollamada_acceso(:'otra', :'p2') = case when now() <= date_trunc('hour', now()) - interval '30 minutes'
                                                    then 'paciente' else 'fuera_de_horario' end,
  'hasta 30 minutos después del fin');

-- ── Iniciar y finalizar.
select pg_temp.expect_error(format('select public.videollamada_iniciar(%L, %L)', :'manana', :'p1'), 'NOT_ALLOWED');
select pg_temp.expect_error(format('select public.videollamada_iniciar(%L, %L)', :'cancel', :'adm'), 'NOT_ALLOWED');
select public.videollamada_iniciar(:'manana', :'adm') as v1 \gset
select pg_temp.ok(public.videollamada_iniciar(:'manana', :'adm') = :'v1', 'iniciar dos veces reutiliza la llamada abierta');
select pg_temp.ok(public.videollamada_acceso(:'manana', :'p1') = 'paciente', 'iniciada: el paciente entra fuera de horario');
select pg_temp.expect_error(format('select public.videollamada_finalizar(%L, %L)', :'manana', :'p2'), 'NOT_ALLOWED');
select pg_temp.ok(public.videollamada_finalizar(:'manana', :'p1'), 'el paciente puede colgar');
select pg_temp.ok(public.videollamada_acceso(:'manana', :'p1') = 'fuera_de_horario', 'finalizada: vuelve a estar fuera de horario');
select pg_temp.ok(public.videollamada_iniciar(:'manana', :'adm') <> :'v1', 'la psicóloga puede volver a iniciarla');
-- Una llamada abierta «olvidada» (más de 4 h) no cuenta como en curso.
reset role;
update public.videollamadas set started_at = now() - interval '5 hours' where appointment_id = :'manana' and ended_at is null;
set role service_role;
select pg_temp.ok(public.videollamada_acceso(:'manana', :'p1') = 'fuera_de_horario', 'abierta hace más de 4 h: no cuenta');
select pg_temp.ok(public.videollamada_iniciar(:'manana', :'adm') is not null, 'iniciar cierra la olvidada y abre otra');
select pg_temp.ok((select count(*) from public.videollamadas where appointment_id = :'manana' and ended_at is null) = 1, 'una sola abierta');

-- ── Lo que ve cada usuario (RLS) y lo que no puede tocar.
set role authenticated;
select set_config('request.jwt.claim.sub', :'p1', false);
select pg_temp.ok((select count(*) from public.videollamadas where appointment_id = :'manana') = 3, 'el paciente ve sus llamadas');
select pg_temp.expect_error(format($$insert into public.videollamadas (appointment_id) values (%L)$$, :'ahora'), 'row-level security');
update public.videollamadas set ended_at = now();
select pg_temp.ok((select count(*) from public.videollamadas where ended_at is null) = 1, 'el paciente no puede modificarlas');
select pg_temp.expect_error(format('select public.videollamada_iniciar(%L, %L)', :'ahora', :'adm'), 'permission denied');
select pg_temp.expect_error(format('select public.videollamada_acceso(%L, %L)', :'ahora', :'p1'), 'permission denied');
select set_config('request.jwt.claim.sub', :'p2', false);
select pg_temp.ok((select count(*) from public.videollamadas) = 0, 'otro paciente no ve nada');
select set_config('request.jwt.claim.sub', :'adm2', false);
select pg_temp.ok((select count(*) from public.videollamadas) = 0, 'otra psicóloga no ve nada');
select set_config('request.jwt.claim.sub', :'adm', false);
select pg_temp.ok((select count(*) from public.videollamadas where appointment_id = :'manana') = 3, 'la psicóloga ve las de su paciente');

-- ── Canal privado de Realtime (políticas de realtime.messages).
create or replace function pg_temp.canal(p_user text, p_topic text, p_ext text) returns boolean language plpgsql as $$
declare n integer;
begin
  perform set_config('request.jwt.claim.sub', p_user, true);
  perform set_config('realtime.topic', p_topic, true);
  begin
    insert into realtime.messages (topic, extension, event, payload, private)
    values (p_topic, p_ext, 'offer', '{}'::jsonb, true);
  exception when insufficient_privilege then
    return false;
  end;
  select count(*) into n from realtime.messages where topic = p_topic;
  delete from realtime.messages where topic = p_topic;
  return n > 0;
end $$;
reset role;
grant delete on realtime.messages to authenticated;
create policy "test: borrar" on realtime.messages for delete to authenticated using (true);
set role authenticated;
select pg_temp.ok(pg_temp.canal(:'p1', 'videollamada:' || :'ahora', 'broadcast'), 'el paciente usa el canal de su cita');
select pg_temp.ok(pg_temp.canal(:'p1', 'videollamada:' || :'ahora', 'presence'), 'y su presencia');
select pg_temp.ok(pg_temp.canal(:'adm', 'videollamada:' || :'ahora', 'broadcast'), 'la psicóloga usa el canal');
select pg_temp.ok(not pg_temp.canal(:'p2', 'videollamada:' || :'ahora', 'broadcast'), 'otro paciente no puede escuchar ni enviar');
select pg_temp.ok(not pg_temp.canal(:'adm2', 'videollamada:' || :'ahora', 'broadcast'), 'otra psicóloga tampoco');
select pg_temp.ok(not pg_temp.canal(:'p1', 'videollamada:' || :'cancel', 'broadcast'), 'cita cancelada: canal cerrado');
select pg_temp.ok(not pg_temp.canal(:'p1', 'videollamada:' || :'otra', 'broadcast'), 'canal de una cita ajena');
select pg_temp.ok(not pg_temp.canal(:'p1', 'videollamada:no-es-un-uuid', 'broadcast'), 'topic mal formado');
select pg_temp.ok(not pg_temp.canal(:'p1', 'otro-canal', 'broadcast'), 'otros canales: nada');
select pg_temp.ok(not pg_temp.canal(:'p1', 'videollamada:' || :'ahora', 'postgres_changes'), 'solo broadcast y presence');
reset role;
drop policy "test: borrar" on realtime.messages;
\echo 'videollamada.test.sql: OK'
