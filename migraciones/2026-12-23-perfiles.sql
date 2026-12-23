-- PERFILES. Va ANTES de desplegar el worker nuevo, como siempre: en cuanto
-- alguien abra su perfil, el worker lee usuarios.avatar, y sin la columna
-- falla. Al reves no pasa nada, que el worker viejo no la mira.
--
-- El avatar es el NUMERO de una carta ("031"), no una direccion de imagen. Dos
-- motivos: la direccion lleva ?v=... que cambia cada vez que se reoptimiza la
-- ilustracion, y asi guardado se puede comprobar que la carta es suya de
-- verdad sin fiarse de lo que mande la pagina. NULL es "sin avatar".
ALTER TABLE usuarios ADD COLUMN avatar TEXT;

-- El nombre, unico. Se compara en minusculas y sin espacios de sobra, que es
-- como lo lee una persona: "Ana", "ana " y "ANA" son el mismo nombre para
-- quien elige a quien ofrecerle un trueque, y ahi es donde la confusion
-- costaria cartas.
--
-- Se comprobo en produccion antes de escribir esto: 65 cuentas, 65 nombres
-- distintos, cero repetidos. Si algun dia hubiera uno, este indice NO se puede
-- crear y hay que arreglar el duplicado primero.
CREATE UNIQUE INDEX IF NOT EXISTS usuarios_nombre ON usuarios (lower(trim(nombre)));
