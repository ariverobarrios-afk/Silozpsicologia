-- ─────────────────────────────────────────────────────────────────────────────
-- CONTENIDO PARA INSTAGRAM: BUCKET DE IMÁGENES (docs/contenido-plantillas.md)
--
-- Bucket PÚBLICO «contenido-instagram»: Instagram descarga las imágenes desde
-- su URL al publicar, sin iniciar sesión.
--   · publicaciones/<id>/<n>.jpg   imágenes generadas por las plantillas
--   · fotos/<archivo>              fotografías de origen
-- Solo escribe el servidor (service_role). No se crean políticas en
-- storage.objects: nadie puede subir, cambiar, borrar ni listar desde la web;
-- solo abrir cada archivo por su URL pública.
--
-- Solo añade cosas: no modifica ni borra nada existente.
-- ─────────────────────────────────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('contenido-instagram', 'contenido-instagram', true, 8388608, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;
