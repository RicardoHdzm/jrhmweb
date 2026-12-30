-- LAS TRES FIGURAS, LAS RONDAS, Y QUIEN GANO DE VERDAD.
--
-- Va ANTES de desplegar el worker nuevo: el worker escribe estas columnas en
-- cuanto se cierra una partida, y sin ellas el UPDATE falla justo en el unico
-- momento en que se guarda el resultado. Al reves no pasa nada: el worker
-- viejo no las mira.
--
-- 1) LAS FIGURAS. Chorro (una linea llena en cualquier direccion), cuatro
-- esquinas y centrito. Cada una guarda, en texto, quienes la hicieron primero
-- y en que cante: {"q":[12,39],"c":17}. NULL es "no la hizo nadie antes de
-- que alguien llenara la tabla", que puede pasar con el centrito.
--
-- Se GUARDAN en vez de recalcularse, y ese es el punto. Quien gano se sacaba
-- de la baraja cada vez, y la baraja se arma con las series abiertas, asi que
-- al crecer la Expansion de 48 cartas a 55 el 29 dic las partidas de antes
-- pasaron a recalcularse con otra baraja: la partida 10, la de seis personas,
-- se jugo y se gano en el cante 38 y hoy se recalcula como un triple empate
-- en el 52. Una partida no puede cambiar de ganador meses despues.
--
-- 2) POR ESO TAMBIEN ganaron: la lista entera de quien lleno, que hasta ahora
-- no cabia en la columna gana (un solo id) y se volvia a sacar de la baraja.
-- Las seis partidas viejas no la tienen y se quedan con su gana, que es el
-- que fue; lo que se pierde ahi es solo saber si alguna fue empate.
--
-- 3) LA RONDA. Al acabar ya no hace falta abrir otra sala: la misma se vuelve
-- a usar con una semilla nueva, y esto dice por cual van. Las de antes son la
-- primera.
ALTER TABLE loteria_salas ADD COLUMN ganaron  TEXT;
ALTER TABLE loteria_salas ADD COLUMN chorro   TEXT;
ALTER TABLE loteria_salas ADD COLUMN esquinas TEXT;
ALTER TABLE loteria_salas ADD COLUMN centro   TEXT;
ALTER TABLE loteria_salas ADD COLUMN ronda    INTEGER NOT NULL DEFAULT 1;
