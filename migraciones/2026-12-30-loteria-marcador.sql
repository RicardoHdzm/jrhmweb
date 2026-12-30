-- EL MARCADOR DE LA MESA.
--
-- Va ANTES de desplegar el worker nuevo: el worker suma aqui en cuanto se
-- cierra una ronda. Al reves no pasa nada, porque el worker viejo no las mira.
--
-- Cuatro contadores por persona y por sala. Van en loteria_dentro, que es la
-- tabla que YA se lee entera en cada vista de la sala: puestos aqui, el
-- marcador no cuesta ni una lectura mas. En su propia tabla costaria una
-- consulta por cada refresco de la antesala, con ocho filas cada vez, y la
-- base anda al 78% de su tope de lecturas al dia.
--
-- Se suman UNA sola vez por ronda, en la misma peticion que cierra la sala y
-- solo si fue esa la que la cerro de verdad (el UPDATE lleva gana IS NULL, y
-- se mira si cambio algo). Dos telefonos preguntando a la vez no suman dos.
--
-- No bajan nunca y no se borran al empezar otra ronda: eso es justo lo que las
-- hace el marcador de la noche y no el resultado de la ultima partida.
ALTER TABLE loteria_dentro ADD COLUMN loterias INTEGER NOT NULL DEFAULT 0;
ALTER TABLE loteria_dentro ADD COLUMN chorros  INTEGER NOT NULL DEFAULT 0;
ALTER TABLE loteria_dentro ADD COLUMN esquinas INTEGER NOT NULL DEFAULT 0;
ALTER TABLE loteria_dentro ADD COLUMN centros  INTEGER NOT NULL DEFAULT 0;
