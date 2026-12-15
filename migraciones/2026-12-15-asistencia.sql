-- Guarda la confirmación de asistencia en la cuenta del invitado.
--
-- Antes la confirmación salía por correo y no quedaba en ningún lado, así que
-- se podía confirmar una vez por visita y nadie sabía el total. Ahora vive
-- aquí, se puede deshacer, y alimenta /asistentes.
--
-- Se aplica una sola vez sobre una base que ya existe:
--
--   npx wrangler d1 execute cumple --remote --file=migraciones/2026-12-15-asistencia.sql
--
-- En una base nueva no hace falta: schema.sql ya trae estas columnas.
-- SQLite no tiene "ADD COLUMN IF NOT EXISTS", así que correrlo dos veces falla
-- con "duplicate column name". Eso es la señal de que ya estaba aplicada.

ALTER TABLE usuarios ADD COLUMN asiste  INTEGER;
ALTER TABLE usuarios ADD COLUMN acomp   INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usuarios ADD COLUMN rsvp_en INTEGER;
