-- Leads del formulario: huecos libres (horario, días de Psicolink, agenda
-- ocupada) y reserva de la primera sesión. Se ejecuta con supabase/tests/run.sh
-- sobre una base recién creada.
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
-- Instante de un día (hoy + n) a una hora de Madrid.
create or replace function pg_temp.at(n int, h text) returns timestamptz language sql as $$
  select ((now() at time zone 'Europe/Madrid')::date + n + h::time) at time zone 'Europe/Madrid';
$$;

\set adm '00000000-0000-0000-0000-000000000ca0'
\set pac '00000000-0000-0000-0000-000000000ca1'
insert into public.profiles (id, role, full_name, email, active) values
  (:'adm', 'admin', 'Psico Leads', 'psico-leads@example.com', true);
insert into public.profiles (id, role, full_name, email, active, psychologist_id) values
  (:'pac', 'patient', 'Paciente Antigua', 'antigua@example.com', true, :'adm');

update public.lead_booking_settings
   set weekdays = '{1,2,3,4,5,6,7}', day_start = '10:00', day_end = '13:00',
       slot_minutes = 50, step_minutes = 60, min_advance_hours = 0, window_days = 3, enabled = true
 where id = 1;
-- Días de mañana a +3: solo +1 es de Psicolink.
insert into public.agenda_days (day, psicolink)
select (now() at time zone 'Europe/Madrid')::date + n, n = 1 from generate_series(0, 3) n
on conflict (day) do update set psicolink = excluded.psicolink;
-- +2 a las 11:00 hay un evento; +3 a las 10:00, una cita.
insert into public.agenda_events (title, starts_at, duration_minutes) values ('Supervisión', pg_temp.at(2, '11:00'), 60);
insert into public.appointments (patient_id, starts_at, duration_minutes, status) values (:'pac', pg_temp.at(3, '10:00'), 50, 'programada');

set role service_role;
select pg_temp.ok((select count(*) from public.lead_free_slots() where starts_at >= pg_temp.at(1, '00:00') and starts_at < pg_temp.at(2, '00:00')) = 0,
  'día de Psicolink: ningún hueco');
select pg_temp.ok(array(select to_char(starts_at at time zone 'Europe/Madrid', 'HH24:MI') from public.lead_free_slots()
                         where starts_at >= pg_temp.at(2, '00:00') and starts_at < pg_temp.at(3, '00:00') order by 1)
                  = array['10:00', '12:00'], 'día +2: 10 y 12 (a las 11 hay un evento)');
select pg_temp.ok(array(select to_char(starts_at at time zone 'Europe/Madrid', 'HH24:MI') from public.lead_free_slots()
                         where starts_at >= pg_temp.at(3, '00:00') and starts_at < pg_temp.at(4, '00:00') order by 1)
                  = array['11:00', '12:00'], 'día +3: 11 y 12 (a las 10 hay una cita)');
select pg_temp.ok((select ends_at - starts_at from public.lead_free_slots() limit 1) = interval '50 minutes', 'sesión de 50 min');
reset role;

-- Leads.
insert into public.leads (id, name, email, phone, what_to_work) values
  ('00000000-0000-0000-0000-000000000cb1', 'Lead Uno', 'Uno@Example.com', '600000001', 'ansiedad'),
  ('00000000-0000-0000-0000-000000000cb2', 'Lead Dos', 'uno@example.com', null, null),
  ('00000000-0000-0000-0000-000000000cb3', 'Lead Tres', 'tres@example.com', null, null),
  ('00000000-0000-0000-0000-000000000cb4', 'Lead Antigua', 'antigua@example.com', null, null);
select pg_temp.ok((select token ~ '^[0-9a-f]{64}$' from public.leads where id = '00000000-0000-0000-0000-000000000cb1'), 'token de 64 hex');
select set_config('t.uno',  (select token from public.leads where id = '00000000-0000-0000-0000-000000000cb1'), false);
select set_config('t.dos',  (select token from public.leads where id = '00000000-0000-0000-0000-000000000cb2'), false);
select set_config('t.tres', (select token from public.leads where id = '00000000-0000-0000-0000-000000000cb3'), false);
select set_config('t.ant',  (select token from public.leads where id = '00000000-0000-0000-0000-000000000cb4'), false);

-- Nadie más que service_role reserva o ve huecos.
set role anon;
select pg_temp.expect_error($$select public.book_lead(current_setting('t.uno'), pg_temp.at(2, '10:00'))$$, 'permission denied');
select pg_temp.expect_error($$select * from public.lead_free_slots()$$, 'permission denied');
reset role;
set role authenticated;
select pg_temp.expect_error($$select public.book_lead(current_setting('t.uno'), pg_temp.at(2, '10:00'))$$, 'permission denied');
reset role;

set role service_role;
select pg_temp.expect_error($$select public.book_lead(repeat('0', 64), pg_temp.at(2, '10:00'))$$, 'LEAD_NOT_FOUND');
select pg_temp.expect_error($$select public.book_lead(current_setting('t.uno'), pg_temp.at(1, '10:00'))$$, 'SLOT_UNAVAILABLE');
select pg_temp.expect_error($$select public.book_lead(current_setting('t.uno'), pg_temp.at(2, '11:00'))$$, 'SLOT_UNAVAILABLE');
select pg_temp.expect_error($$select public.book_lead(current_setting('t.uno'), pg_temp.at(2, '10:30'))$$, 'SLOT_UNAVAILABLE');
select pg_temp.expect_error($$select public.book_lead(current_setting('t.ant'), pg_temp.at(2, '10:00'))$$, 'ALREADY_PATIENT');

select set_config('t.res', public.book_lead(current_setting('t.uno'), pg_temp.at(2, '10:00'))::text, false);
reset role;
select pg_temp.ok((current_setting('t.res')::jsonb ->> 'price_cents')::int = 2500, 'precio 25 €');
select pg_temp.ok((select count(*) from public.profiles p join public.leads l on l.patient_id = p.id
                    where l.id = '00000000-0000-0000-0000-000000000cb1' and p.role = 'patient'
                      and p.email = 'uno@example.com' and p.psychologist_id = :'adm' and p.phone = '600000001') = 1,
  'ficha creada con su psicóloga');
select pg_temp.ok((select a.session_type = 'primera' and a.price_cents = 2500 and a.duration_minutes = 50
                          and a.status = 'programada' and a.starts_at = pg_temp.at(2, '10:00')
                     from public.appointments a join public.leads l on l.appointment_id = a.id
                    where l.id = '00000000-0000-0000-0000-000000000cb1'), 'cita de primera sesión');
select pg_temp.ok((select n.notes like '%ansiedad%' from public.appointment_notes n join public.leads l on l.appointment_id = n.appointment_id
                    where l.id = '00000000-0000-0000-0000-000000000cb1'), 'datos del formulario en las notas de la cita');
select pg_temp.ok((select booked_at is not null from public.leads where id = '00000000-0000-0000-0000-000000000cb1'), 'lead marcado como reservado');

set role service_role;
select pg_temp.ok(not exists (select 1 from public.lead_free_slots() where starts_at = pg_temp.at(2, '10:00')), 'la hora reservada ya no se ofrece');
select pg_temp.expect_error($$select public.book_lead(current_setting('t.uno'), pg_temp.at(2, '12:00'))$$, 'LEAD_ALREADY_BOOKED');
select pg_temp.expect_error($$select public.book_lead(current_setting('t.dos'), pg_temp.at(2, '12:00'))$$, 'ALREADY_PATIENT');
select pg_temp.expect_error($$select public.book_lead(current_setting('t.tres'), pg_temp.at(2, '10:00'))$$, 'SLOT_UNAVAILABLE');
select public.book_lead(current_setting('t.tres'), pg_temp.at(2, '12:00'));
reset role;

-- Desactivado: no hay huecos.
update public.lead_booking_settings set enabled = false where id = 1;
set role service_role;
select pg_temp.ok(not exists (select 1 from public.lead_free_slots()), 'desactivado: sin huecos');
reset role;

-- Lectura de leads: la psicóloga sí, un paciente no.
set role authenticated;
select set_config('request.jwt.claim.sub', :'adm', false);
select pg_temp.ok((select count(*) from public.leads) = 4, 'la psicóloga ve los leads');
select set_config('request.jwt.claim.sub', :'pac', false);
select pg_temp.ok((select count(*) from public.leads) = 0, 'un paciente no ve leads');
reset role;
\echo 'leads.test.sql: OK'
