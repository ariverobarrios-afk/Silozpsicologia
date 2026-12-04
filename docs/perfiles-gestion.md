# Perfiles de gestión

Panel en **/gestion** para ver toda la consulta desde un perfil: psicólogas,
pacientes, citas, cobros, facturación y leads. Pensado para cuando haya varias
psicólogas.

## Roles

| `profiles.role` | Quién | Entra en |
|---|---|---|
| `admin` | Psicóloga (hoy Silvia) | `/panel` |
| `patient` | Paciente | `/mi-area` |
| `gestor` | Gestión, no psicóloga (p. ej. Alberto) | `/gestion` |

El permiso de ver `/gestion` es la columna `profiles.gestion` (independiente
del rol): lo tiene todo gestor y puede tenerlo una psicóloga (Silvia lo tiene
con su cuenta de siempre y ve la pestaña «Gestión» en su panel).

## Qué ve gestión (y qué no)

Solo lectura de `profiles`, `appointments`, `bonos`, `invoices` y `leads`.
**No** ve notas de sesión, claves del proceso, tareas, archivos,
consentimientos ni videollamadas: son datos de salud y solo los ve la
psicóloga del paciente.

## Dar de alta una cuenta de gestión

1. Supabase → Authentication → Users → **Add user → Create new user** con el
   email real y una contraseña (marca «Auto Confirm User»).
2. SQL Editor:

```sql
update public.profiles
   set role = 'gestor', gestion = true, psychologist_id = null, full_name = 'Nombre'
 where lower(email) = lower('correo@ejemplo.com');
```

Para quitar el acceso: `update public.profiles set active = false where ...`.

## Pendiente para la multiconsulta

Hoy `is_admin()` deja a cualquier psicóloga ver **todos** los pacientes. Antes
de dar de alta una segunda psicóloga hay que limitar las políticas de
psicóloga a sus propios pacientes (`psychologist_id = auth.uid()`).

Migración: `supabase/migrations/20261204_perfiles_gestion.sql`.
