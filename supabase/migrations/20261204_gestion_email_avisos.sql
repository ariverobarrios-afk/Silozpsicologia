-- Email real de avisos para las cuentas de gestión.
--
-- Las cuentas de gestión entran con un usuario que no es un buzón real
-- (p. ej. alberto@admin.com). Los correos que les tocan (de momento, el
-- enlace para recuperar la contraseña) se envían a profiles.notification_email.
alter table public.profiles
  add column if not exists notification_email text
  check (notification_email is null or notification_email ~* '^[^\s@]+@[^\s@]+\.[^\s@]+$');

comment on column public.profiles.notification_email is
  'Email real al que se envían los avisos de una cuenta cuyo email de acceso no es un buzón (cuentas de gestión).';
