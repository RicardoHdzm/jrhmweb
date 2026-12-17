-- Cuales de los sobres regalados ya se abrieron.
--
-- Hasta ahora "regalo" era solo un desplazamiento: te adelantaba N ranuras y
-- ahi se acababa. No quedaba registro de cuales de esos sobres habias abierto,
-- asi que "un sobre de regalo" no existia como cosa que se pueda señalar. Sin
-- esta columna, marcar los de regalo dejaria el sobre marcado para siempre a
-- cualquiera que recibiera uno alguna vez, que no es lo que se quiere.
--
-- Se aplica ANTES de desplegar el worker nuevo: en cuanto alguien abre un
-- sobre, el worker nuevo escribe esta columna, y sin ella falla. Al reves no
-- pasa nada, que el worker viejo no la mira.
ALTER TABLE usuarios ADD COLUMN regalo_abierto INTEGER NOT NULL DEFAULT 0;

-- Los 77 sobres ya regalados se dan por abiertos. Son de dias atras y la
-- mayoria lo estan de verdad; dejarlos en cero pondria de color el sobre de 17
-- invitados de golpe, por un regalo de la semana pasada. De aqui en adelante
-- solo se marca lo que se regale desde ahora.
UPDATE usuarios SET regalo_abierto = regalo;
