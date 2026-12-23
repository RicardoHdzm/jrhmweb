-- LOS AMIGOS.
--
-- Va ANTES de desplegar el worker nuevo, como todas: el worker consulta esta
-- tabla en cuanto alguien entra, y sin ella la consulta falla. Al reves no pasa
-- nada, porque el worker viejo no la mira.
--
-- UNA SOLA FILA POR PAREJA, y guarda QUIEN PIDIO. La amistad es mutua cuando
-- se acepta, pero la peticion no lo es: hace falta saber a quien le toca
-- contestar. Por eso la clave es (de, para) y no un par ordenado, y por eso
-- todas las consultas de amigos miran los dos lados con (de = ? OR para = ?).
--
-- estado: 'pendiente' mientras no conteste, 'si' cuando acepta, 'no' si dice
-- que no. El 'no' se guarda en vez de borrar la fila para que una peticion
-- rechazada no reaparezca como nueva al refrescar; volver a pedir reescribe la
-- fila, que es lo que permite arreglar un no dado sin querer.
CREATE TABLE IF NOT EXISTS amigos (
  de     INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  para   INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  estado TEXT    NOT NULL DEFAULT 'pendiente',
  creado INTEGER NOT NULL,
  movido INTEGER,
  PRIMARY KEY (de, para)
);

-- Para el aviso: "cuantas me esperan" se pregunta cada vez que alguien entra,
-- asi que tiene que ser un conteo por indice y no un repaso de la tabla.
CREATE INDEX IF NOT EXISTS amigos_para ON amigos (para, estado);
-- Y para la lista de mis amigos, que mira el otro lado de la pareja.
CREATE INDEX IF NOT EXISTS amigos_de ON amigos (de, estado);
