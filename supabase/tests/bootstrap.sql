-- Imitación mínima de lo que Supabase trae de serie, para poder probar
-- supabase/schema.sql en un Postgres local (NO se aplica nunca en Supabase).
--   · roles anon / authenticated / service_role
--   · esquema auth con auth.users y auth.uid() (lee el «usuario» de la
--     variable request.jwt.claim.sub, como hace PostgREST)
--   · privilegios por defecto equivalentes a los de Supabase
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;

create schema if not exists auth;
create schema if not exists extensions;
create table if not exists auth.users (
  id                  uuid primary key default gen_random_uuid(),
  email               text,
  encrypted_password  text,
  raw_user_meta_data  jsonb default '{}'::jsonb,
  invited_at          timestamptz,
  created_at          timestamptz not null default now()
);
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

grant usage on schema public, auth, extensions to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;

-- Storage de Supabase: solo la tabla de buckets (la firma de consentimientos
-- crea el suyo, privado).
create schema if not exists storage;
create table if not exists storage.buckets (
  id                 text primary key,
  name               text not null,
  public             boolean default false,
  file_size_limit    bigint,
  allowed_mime_types text[]
);

-- Realtime de Supabase: solo la tabla de mensajes (con RLS) y realtime.topic(),
-- que lee el canal de la variable realtime.topic, como hace Realtime al
-- comprobar los permisos de un canal privado (videollamada).
create schema if not exists realtime;
create table if not exists realtime.messages (
  id         uuid primary key default gen_random_uuid(),
  topic      text not null,
  extension  text not null,
  payload    jsonb,
  event      text,
  private    boolean default false
);
alter table realtime.messages enable row level security;
create or replace function realtime.topic() returns text language sql stable as $$
  select nullif(current_setting('realtime.topic', true), '')::text;
$$;
grant usage on schema realtime to anon, authenticated, service_role;
grant select, insert on realtime.messages to authenticated;
grant execute on function realtime.topic() to anon, authenticated, service_role;
