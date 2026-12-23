-- De que serie es cada sobre.
--
-- Hasta ahora solo habia un monton de cartas y un sobre no tenia tipo: la 001 a
-- la 031 era todo lo que existia. Con la Expansion 1 hay dos, el jugador elige
-- cual abre, y hace falta guardar cual fue para poder enseñarlo en el historial
-- y para que las cuentas por serie salgan.
--
-- Los sobres que ya existen son todos de la Serie 31, que es la unica que habia,
-- y el DEFAULT se encarga de ellos sin tener que tocarlos uno por uno.
--
-- Se llama "serie" y no "set" porque SET es palabra reservada en SQL y habria
-- que escribirla entre comillas en cada consulta.
--
-- Se aplica ANTES de desplegar el worker nuevo: en cuanto alguien abre un sobre,
-- el worker nuevo escribe esta columna, y sin ella falla. Al reves no pasa nada,
-- que el worker viejo no la mira.
ALTER TABLE sobres ADD COLUMN serie TEXT NOT NULL DEFAULT 'base';

-- Para el historial y las cuentas por serie, que si no son un repaso entero de
-- la tabla por cada invitado.
CREATE INDEX IF NOT EXISTS sobres_serie ON sobres (usuario, serie);
