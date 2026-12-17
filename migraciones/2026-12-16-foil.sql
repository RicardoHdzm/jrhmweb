-- Las cartas foil. Se aplica ANTES de desplegar el worker nuevo: el worker
-- nuevo escribe e interroga esta columna en cuanto alguien abre un sobre o
-- propone un trueque, y sin ella todo eso falla. Al reves no pasa nada, que
-- el worker viejo no la mira.
--
-- El DEFAULT 0 deja todo lo que ya existe como normal, que es lo que es:
-- hasta ahora no habia foils.
ALTER TABLE cartas ADD COLUMN foil INTEGER NOT NULL DEFAULT 0;
