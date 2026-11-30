-- ─────────────────────────────────────────────────────────────────────────────
-- CONTENIDO PARA INSTAGRAM: FOTO AUTOMÁTICA DE PIXABAY (docs/contenido-publicacion.md)
--
-- Cuando no hay fotos propias activas en el banco, la publicación de formato
-- «foto» busca una en la API de Pixabay con la descripción que da Claude, la
-- descarga a fotos/ del bucket y la apunta en contenido_fotos con su origen y
-- su autor (para el crédito «Imagen de <autor> en Pixabay»).
--
-- · contenido_fotos: origen ('propia' | 'pixabay'), identificador de Pixabay,
--   autor y enlaces a la página del autor y de la foto.
-- · contenido_publicaciones.foto_busqueda: la consulta con la que se encontró
--   la foto («Otra foto» pasa al siguiente resultado de esa misma búsqueda).
-- · contenido_fotos_busquedas: caché de las búsquedas. Las condiciones de la
--   API de Pixabay piden guardar cada respuesta 24 horas.
--
-- Solo añade columnas y una tabla (RLS sin políticas: solo el servidor).
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.contenido_fotos
  add column if not exists origen text not null default 'propia' check (origen in ('propia', 'pixabay')),
  add column if not exists pixabay_id bigint unique,
  add column if not exists autor text,
  add column if not exists autor_url text,
  add column if not exists pagina_url text;

alter table public.contenido_publicaciones
  add column if not exists foto_busqueda text;

create table if not exists public.contenido_fotos_busquedas (
  consulta    text primary key,
  resultados  jsonb not null default '[]'::jsonb,
  buscada_en  timestamptz not null default now()
);
alter table public.contenido_fotos_busquedas enable row level security;
revoke all on public.contenido_fotos_busquedas from anon, authenticated;
grant all on public.contenido_fotos_busquedas to service_role;
