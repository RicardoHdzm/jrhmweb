-- LOS AVISOS AL TELEFONO (Web Push).
--
-- Va ANTES de desplegar el worker nuevo, como todas: el worker escribe en esta
-- tabla en cuanto alguien activa los avisos, y sin ella falla. Al reves no pasa
-- nada, porque el worker viejo no la mira.
--
-- UNA FILA POR APARATO, no por persona. La misma persona puede tener el juego
-- instalado en el telefono y abierto en el ordenador, y cada navegador da su
-- propia suscripcion; si la clave fuera el usuario, activar los avisos en el
-- segundo apagaria los del primero sin avisar a nadie.
--
-- La clave es el endpoint porque es lo unico que el navegador garantiza unico,
-- y porque al volver a suscribirse manda el mismo: asi un REPLACE deja una
-- sola fila en vez de ir acumulando copias muertas.
--
-- p256dh y auth son las claves con las que se cifra cada aviso. Sin ellas el
-- servicio de push entrega un cuerpo que el navegador no sabe abrir y lo tira
-- sin decir nada, asi que las dos son obligatorias.
--
-- ON DELETE CASCADE: al borrar a alguien desde el panel se van sus avisos. Si
-- no, quedarian suscripciones apuntando a un usuario que ya no existe y cada
-- envio buscaria un nombre que no esta.

CREATE TABLE IF NOT EXISTS avisos (
  endpoint TEXT PRIMARY KEY,
  usuario  INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  p256dh   TEXT NOT NULL,
  auth     TEXT NOT NULL,
  creado   INTEGER NOT NULL
);

-- Todas las consultas son "los aparatos de esta persona", nunca al reves.
CREATE INDEX IF NOT EXISTS avisos_usuario ON avisos (usuario);
