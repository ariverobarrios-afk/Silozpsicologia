-- Perfiles de gestión (administración de la consulta)
--
-- Hasta ahora role = 'admin' significa «psicóloga» (Silvia) y role = 'patient'
-- es paciente. Para gestionar la consulta cuando haya varias psicólogas se
-- añade, sin tocar lo que ya existe:
--
--   * role 'gestor': cuenta de gestión que NO es psicóloga (p. ej. Alberto).
--     No tiene agenda ni pacientes propios.
--   * profiles.gestion: permiso para ver el panel de gestión (/gestion).
--     Lo puede tener un gestor o una psicóloga (Silvia).
--
-- El permiso de gestión es SOLO LECTURA y deja fuera los datos clínicos
-- (notas de sesión, claves del proceso, tareas, archivos, consentimientos y
-- videollamadas): quien gestiona ve psicólogas, pacientes, citas, cobros,
-- facturas y leads, pero no el contenido de la terapia.
--
-- Es aditivo: no cambia nada de lo que ve Silvia ni los pacientes.

-- 1. Nuevo rol y permiso de gestión ----------------------------------------
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles
  add constraint profiles_role_check check (role in ('admin', 'patient', 'gestor'));

alter table public.profiles
  add column if not exists gestion boolean not null default false;

comment on column public.profiles.gestion is
  'Puede ver el panel de gestión (/gestion): todas las psicólogas, pacientes, citas, cobros, facturas y leads, sin datos clínicos. Solo lectura.';

-- 2. ¿Quien llama tiene permiso de gestión? --------------------------------
create or replace function public.is_gestion()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and active and gestion
  );
$$;

revoke all on function public.is_gestion() from public, anon;
grant execute on function public.is_gestion() to authenticated;

-- 3. Nadie se da a sí mismo el permiso de gestión ---------------------------
-- (las psicólogas pueden editar perfiles; sin esto, una podría activarse
-- «gestion» a sí misma o a otra). Desde el SQL Editor / service role
-- (auth.uid() nulo) sí se puede.
create or replace function public.protect_own_role()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if new.role is distinct from old.role and old.id = auth.uid() then
    raise exception 'No puedes cambiar tu propio rol';
  end if;
  if new.gestion is distinct from old.gestion
     and auth.uid() is not null
     and (old.id = auth.uid() or not public.is_gestion()) then
    raise exception 'No tienes permiso para cambiar el acceso de gestión';
  end if;
  return new;
end;
$$;

-- Un perfil nuevo nunca nace con gestión salvo desde el SQL Editor.
create or replace function public.protect_gestion_insert()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if new.gestion and auth.uid() is not null and not public.is_gestion() then
    new.gestion := false;
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_protect_gestion_insert on public.profiles;
create trigger profiles_protect_gestion_insert
  before insert on public.profiles
  for each row execute function public.protect_gestion_insert();

-- 4. Lectura para gestión (sin datos clínicos) ------------------------------
drop policy if exists "profiles: gestion lee" on public.profiles;
create policy "profiles: gestion lee" on public.profiles
  for select to authenticated using (public.is_gestion());

drop policy if exists "citas: gestion lee" on public.appointments;
create policy "citas: gestion lee" on public.appointments
  for select to authenticated using (public.is_gestion());

drop policy if exists "bonos: gestion lee" on public.bonos;
create policy "bonos: gestion lee" on public.bonos
  for select to authenticated using (public.is_gestion());

drop policy if exists "invoices: gestion lee" on public.invoices;
create policy "invoices: gestion lee" on public.invoices
  for select to authenticated using (public.is_gestion());

drop policy if exists "leads: gestion lee" on public.leads;
create policy "leads: gestion lee" on public.leads
  for select to authenticated using (public.is_gestion());

-- 5. Silvia ve también el panel de gestión con su cuenta de siempre ---------
update public.profiles set gestion = true
 where role = 'admin' and lower(email) = 'silozpsicologia@gmail.com';
