-- ─────────────────────────────────────────────────────────────────────────────
-- CONTENIDO PARA INSTAGRAM · PASO 4: GENERACIÓN, APROBACIÓN Y PUBLICACIÓN
-- (docs/contenido-publicacion.md)
--
-- · contenido_temas: banco de temas (30 iniciales).
-- · contenido_publicaciones: una fila por publicación; su id es el de
--   publicaciones/<id>/<n>.jpg en el bucket «contenido-instagram».
-- · contenido_fotos: banco de fotografías (archivos en fotos/ del bucket).
-- · contenido_ajustes: una sola fila con los interruptores.
-- · contenido_registro: bitácora de lo que pasa con cada publicación.
--
-- Acceso: RLS activado y SIN políticas en todas. Solo las lee y escribe el
-- servidor con la clave de servicio (api/contenido/panel.ts, a petición de una
-- administradora con sesión, y api/contenido/cron.ts). Ningún paciente puede
-- leerlas ni escribirlas.
--
-- Solo añade cosas. Lo único que toca de antes es el bucket del paso 3
-- («contenido-instagram»): admite también vídeo (el del reel) y archivos de
-- hasta 50 MB, el máximo por archivo del plan actual de Supabase.
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists public.contenido_temas (
  id           uuid primary key default gen_random_uuid(),
  categoria    text not null check (categoria in ('divulgacion', 'autoconocimiento', 'sistema_nervioso', 'recursos')),
  pilar        text not null check (pilar in ('Comprenderme', 'Entender qué me ocurre', 'Aprender a relacionarme conmigo de otra manera')),
  tema         text not null unique check (length(trim(tema)) between 5 and 300),
  activo       boolean not null default true,
  ultima_vez   date,
  veces_usado  integer not null default 0 check (veces_usado >= 0),
  created_at   timestamptz not null default now()
);
create index if not exists contenido_temas_categoria_idx on public.contenido_temas (categoria, activo, ultima_vez);
alter table public.contenido_temas enable row level security;

create table if not exists public.contenido_fotos (
  id           uuid primary key default gen_random_uuid(),
  ruta         text not null unique,          -- ruta en el bucket (fotos/<archivo>)
  url          text not null,                 -- URL pública
  descripcion  text check (length(descripcion) <= 300),
  ancho        integer not null check (ancho > 0),
  alto         integer not null check (alto > 0),
  activa       boolean not null default true,
  ultima_vez   timestamptz,
  created_at   timestamptz not null default now()
);
alter table public.contenido_fotos enable row level security;

create table if not exists public.contenido_publicaciones (
  id                      uuid primary key default gen_random_uuid(),
  fecha_publicacion       date not null,      -- día previsto, en fecha de Madrid
  formato                 text not null check (formato in ('carrusel', 'foto', 'reel')),
  estado                  text not null default 'pendiente'
                          check (estado in ('pendiente', 'aprobada', 'publicando', 'publicada', 'simulada', 'no_publicada', 'descartada', 'error')),
  tema_id                 uuid references public.contenido_temas (id) on delete set null,
  tema                    text not null default '',   -- texto del tema tal como se le pasó a Claude
  pilar                   text not null default '',
  categoria               text not null default '',
  mencionar_consulta      boolean not null default false,
  contenido               jsonb not null default '{}'::jsonb,   -- con las correcciones de Silvia
  contenido_original      jsonb not null default '{}'::jsonb,   -- tal como lo devolvió Claude
  titular                 text not null default '',
  imagenes                jsonb not null default '[]'::jsonb,   -- URL públicas, en orden
  foto_id                 uuid references public.contenido_fotos (id) on delete set null,
  video_url               text,
  necesita_atencion       boolean not null default false,
  motivo_atencion         text,
  aprobada_por            uuid references public.profiles (id) on delete set null,
  aprobada_en             timestamptz,
  instagram_container_id  text,
  instagram_media_id      text,
  instagram_permalink     text,
  publicada_en            timestamptz,
  publicando_desde        timestamptz,        -- cuándo se tomó el bloqueo «publicando»
  error                   text,
  intentos_publicacion    integer not null default 0,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);
-- Una sola publicación no descartada por día.
create unique index if not exists contenido_publicaciones_una_por_dia
  on public.contenido_publicaciones (fecha_publicacion) where estado <> 'descartada';
create index if not exists contenido_publicaciones_fecha_idx on public.contenido_publicaciones (fecha_publicacion desc);
alter table public.contenido_publicaciones enable row level security;

drop trigger if exists contenido_publicaciones_touch_updated_at on public.contenido_publicaciones;
create trigger contenido_publicaciones_touch_updated_at
  before update on public.contenido_publicaciones
  for each row execute function public.touch_updated_at();

create table if not exists public.contenido_ajustes (
  id                     integer primary key default 1 check (id = 1),
  generacion_activa      boolean not null default true,
  publicacion_real       boolean not null default false,
  mencion_consulta_cada  integer not null default 20 check (mencion_consulta_cada between 1 and 1000),
  updated_at             timestamptz not null default now()
);
alter table public.contenido_ajustes enable row level security;
insert into public.contenido_ajustes (id) values (1) on conflict (id) do nothing;

create table if not exists public.contenido_registro (
  id              bigint generated always as identity primary key,
  creado_en       timestamptz not null default now(),
  publicacion_id  uuid references public.contenido_publicaciones (id) on delete cascade,
  accion          text not null,
  quien           text not null default 'sistema',   -- nombre de la administradora o «sistema»
  detalle         jsonb
);
create index if not exists contenido_registro_publicacion_idx on public.contenido_registro (publicacion_id, creado_en desc);
create index if not exists contenido_registro_accion_idx on public.contenido_registro (accion, creado_en desc);
alter table public.contenido_registro enable row level security;

-- Privilegios: nada para la web (anon / authenticated); todo para el servidor.
revoke all on public.contenido_temas, public.contenido_fotos, public.contenido_publicaciones,
  public.contenido_ajustes, public.contenido_registro from anon, authenticated;
grant all on public.contenido_temas, public.contenido_fotos, public.contenido_publicaciones,
  public.contenido_ajustes, public.contenido_registro to service_role;

-- El bucket del paso 3 admite también el vídeo del reel y archivos de hasta 50 MB.
update storage.buckets
   set file_size_limit = 52428800,
       allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime']
 where id = 'contenido-instagram';

-- Banco inicial de temas (30). Si ya existen, no se tocan.
insert into public.contenido_temas (categoria, pilar, tema) values
  ('divulgacion', 'Entender qué me ocurre', 'por qué aparece la culpa después de poner un límite'),
  ('divulgacion', 'Entender qué me ocurre', 'por qué cuesta desconectar aunque el día haya terminado'),
  ('divulgacion', 'Entender qué me ocurre', 'anticipar lo que puede salir mal como forma de sentirse a salvo'),
  ('divulgacion', 'Comprenderme', 'por qué un elogio dura poco y una crítica se queda días'),
  ('divulgacion', 'Comprenderme', 'el miedo a molestar al pedir algo que necesitas'),
  ('divulgacion', 'Comprenderme', 'por qué se repiten dinámicas en las relaciones aunque se vean venir'),
  ('divulgacion', 'Entender qué me ocurre', 'reacciones que parecen desproporcionadas y tienen sentido dentro de una historia'),
  ('divulgacion', 'Entender qué me ocurre', 'evitar una emoción no es lo mismo que no sentirla'),
  ('divulgacion', 'Entender qué me ocurre', 'el duelo por lo que no llegó a ocurrir: expectativas y etapas que se cierran'),
  ('divulgacion', 'Comprenderme', 'la autoexigencia como forma de protegerse'),
  ('divulgacion', 'Comprenderme', 'lo que hoy limita y en su momento ayudó: la función de una estrategia de afrontamiento'),
  ('divulgacion', 'Entender qué me ocurre', 'mantenerse siempre con algo que hacer para no parar'),
  ('autoconocimiento', 'Comprenderme', 'quién eres cuando dejas de intentar cumplir las expectativas de los demás'),
  ('autoconocimiento', 'Comprenderme', 'distinguir lo que quieres de lo que aprendiste que deberías querer'),
  ('autoconocimiento', 'Aprender a relacionarme conmigo de otra manera', 'la dificultad de saber qué necesitas cuando llevas años atendiendo a otros'),
  ('autoconocimiento', 'Comprenderme', 'querer dos cosas opuestas a la vez sin que eso signifique que algo va mal'),
  ('autoconocimiento', 'Comprenderme', 'medir el propio valor por lo que se hace'),
  ('autoconocimiento', 'Aprender a relacionarme conmigo de otra manera', 'cuidar bien a los demás y no saber hacerlo contigo'),
  ('autoconocimiento', 'Aprender a relacionarme conmigo de otra manera', 'entender por qué haces algo no basta para dejar de hacerlo'),
  ('autoconocimiento', 'Aprender a relacionarme conmigo de otra manera', 'cambiar sin sentir que traicionas a quien has sido'),
  ('autoconocimiento', 'Aprender a relacionarme conmigo de otra manera', 'reconocer un logro sin quitarle importancia al momento'),
  ('sistema_nervioso', 'Entender qué me ocurre', 'la ventana de tolerancia explicada con una situación cotidiana'),
  ('sistema_nervioso', 'Entender qué me ocurre', 'por qué pedirte calma no funciona cuando el cuerpo percibe una amenaza'),
  ('sistema_nervioso', 'Entender qué me ocurre', 'quedarse en blanco o sin energía como respuesta de protección'),
  ('sistema_nervioso', 'Entender qué me ocurre', 'descansar físicamente frente a sentir permiso para descansar'),
  ('sistema_nervioso', 'Entender qué me ocurre', 'la tensión que ya no notas porque llevas mucho tiempo con ella'),
  ('sistema_nervioso', 'Aprender a relacionarme conmigo de otra manera', 'calmarse en compañía: qué es la corregulación'),
  ('recursos', 'Aprender a relacionarme conmigo de otra manera', 'poner nombre a lo que sientes con más precisión que «bien» o «mal»'),
  ('recursos', 'Aprender a relacionarme conmigo de otra manera', 'una pregunta para antes de exigirte más: qué está pasando ahora'),
  ('recursos', 'Aprender a relacionarme conmigo de otra manera', 'notar una señal del cuerpo sin tener que corregirla')
on conflict (tema) do nothing;
