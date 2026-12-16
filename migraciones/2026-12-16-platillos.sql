-- Guarda que va a comer cada quien, y su acompañante.
--
-- El salon necesita el pedido con antelacion y hasta ahora no se preguntaba
-- nada: se sabia cuanta gente venia, no cuantos platos de cada cosa. Ahora el
-- formulario de confirmacion pide elegir del menu, y el panel suma el pedido.
--
-- Se guarda la clave (angus, costilla, nada) y no el texto del platillo: asi
-- el nombre o el precio se pueden cambiar sin tocar lo que ya eligio la gente.
-- NULL quiere decir que todavia no ha elegido, que es el caso de todos los que
-- confirmaron antes de que existiera el menu; a esos la invitacion les vuelve
-- a abrir el formulario para que solo tengan que decir de comer.
--
-- platillo2 solo tiene sentido si acomp es mayor que cero.
--
-- Se aplica una sola vez sobre una base que ya existe:
--
--   npx wrangler d1 execute cumple --remote --file=migraciones/2026-12-16-platillos.sql
--
-- Y antes de desplegar el worker nuevo, no despues: el worker viejo no mira
-- estas columnas y le da igual que esten, pero el nuevo las escribe en cada
-- confirmacion y sin ellas fallarian todas.
--
-- En una base nueva no hace falta: schema.sql ya trae estas columnas.
-- SQLite no tiene "ADD COLUMN IF NOT EXISTS", asi que correrlo dos veces falla
-- con "duplicate column name". Eso es la señal de que ya estaba aplicada.

ALTER TABLE usuarios ADD COLUMN platillo  TEXT;
ALTER TABLE usuarios ADD COLUMN platillo2 TEXT;
