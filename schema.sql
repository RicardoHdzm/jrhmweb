-- Base del juego de cartas de /tcg/ (Cloudflare D1).
--
-- Se aplica con:
--   npx wrangler d1 execute cumple --remote --file=schema.sql
--
-- Todo es idempotente, asi que volver a correrlo no borra nada.
-- Las marcas de tiempo son milisegundos de epoch (Date.now()), en UTC.

-- Un invitado. El correo es la identidad: llega por liga magica y no hay
-- contraseña que olvidar. Se guarda en minusculas para que no entren dos
-- veces los mismos.
CREATE TABLE IF NOT EXISTS usuarios (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  correo  TEXT    NOT NULL UNIQUE,
  nombre  TEXT    NOT NULL,
  -- La ranura horaria en la que se dio de alta. Los sobres se cuentan desde
  -- aqui, no desde el principio del mundo: quien llega tarde no hereda
  -- cincuenta sobres acumulados.
  alta    INTEGER NOT NULL,
  -- Sobres regalados a mano desde el panel. Va aparte y NO se descuenta de
  -- "alta" por un motivo que costo caro: la ranura con la que se guarda cada
  -- sobre es alta + abiertos, asi que bajar alta empuja esa ranura hacia atras,
  -- a huecos que el invitado ya gasto, y choca con UNIQUE(usuario, ranura). El
  -- invitado se queda viendo un sobre que al tocarlo da error para siempre.
  -- El kit hace lo correcto: resta solo en la cuenta de cuantos se pueden abrir.
  regalo  INTEGER NOT NULL DEFAULT 0,
  -- Cuantos de esos regalados ya se abrieron. "regalo" no baja nunca, que es
  -- el desplazamiento de arriba y bajarlo le quitaria los sobres; lo gastado
  -- se cuenta aqui, y la resta dice cuantos de regalo le quedan. De eso vive
  -- el color distinto del sobre: sin esta columna, "un sobre de regalo" no
  -- es nada que se pueda señalar.
  regalo_abierto INTEGER NOT NULL DEFAULT 0,
  creado  INTEGER NOT NULL,
  visto   INTEGER,
  -- La confirmacion de asistencia vive en la cuenta: NULL es sin responder,
  -- 1 viene, 0 no puede. Asi no se confirma una vez por visita y se puede
  -- deshacer. Es de donde salen el pedido y las cuentas del panel.
  asiste  INTEGER,
  acomp   INTEGER NOT NULL DEFAULT 0,
  -- Lo que va a comer, y lo que come su +1. Se guarda la clave del menu
  -- (angus, costilla, nada), no el texto: asi el nombre o el precio del
  -- platillo se pueden cambiar sin tocar lo ya guardado. NULL es que todavia
  -- no lo ha elegido, que es el caso de quien confirmo antes de que hubiera
  -- menu. platillo2 solo tiene sentido con acomp mayor que cero.
  platillo  TEXT,
  platillo2 TEXT,
  rsvp_en INTEGER,
  -- El numero de la carta que usa de avatar ("031"), no su direccion: la
  -- direccion lleva ?v=... y cambia al reoptimizar la ilustracion. NULL es sin
  -- avatar. Se comprueba que la carta sea suya antes de guardarla.
  avatar  TEXT,
  -- El color del perfil, uno de la lista del worker. NULL es el dorado de
  -- siempre: no se le escribe a nadie al migrar.
  color   TEXT
);

-- Ligas magicas pendientes. Se guarda el SHA-256 del jeton, nunca el jeton:
-- si alguien se lleva la base, no se lleva las llaves.
CREATE TABLE IF NOT EXISTS ligas (
  huella  TEXT    PRIMARY KEY,
  correo  TEXT    NOT NULL,
  nombre  TEXT    NOT NULL,
  creado  INTEGER NOT NULL,
  expira  INTEGER NOT NULL,
  usado   INTEGER
);
CREATE INDEX IF NOT EXISTS ligas_expira ON ligas (expira);
-- El panel de admin cuenta las ligas de cada invitado, una consulta por fila.
-- Sin este indice eso es recorrerse las ligas enteras 57 veces, y era la carga
-- mas cara de todo el sitio: unas 9000 filas leidas por cada vez que se abre.
CREATE INDEX IF NOT EXISTS ligas_correo ON ligas (correo);

-- El nombre es unico, comparado en minusculas y sin espacios de sobra: en un
-- trueque eliges a quien le ofreces por el nombre, y dos iguales se prestan a
-- confusion o a engaño.
CREATE UNIQUE INDEX IF NOT EXISTS usuarios_nombre ON usuarios (lower(trim(nombre)));

-- La maquina: el rival de VS CPU. Es una fila de verdad en usuarios porque
-- duelos.reta y duelos.contra apuntan aqui con clave ajena, y un duelo contra
-- nadie no se puede guardar.
--
-- No tiene cartas suyas en la tabla: la mano se le echa del catalogo entero,
-- asi que siempre las tiene todas sin que haya que sembrarle nada, y cuando
-- entre el set 2 las tendra tambien sin tocar esto.
--
-- Su alta va en 0 y nunca abre un sobre, asi que no aparece en ninguna cuenta.
-- El worker la esconde a mano de la lista de intercambios y de la clasificacion.
INSERT INTO usuarios (correo, nombre, alta, creado)
SELECT 'maquina@jrhm.local', 'LA MAQUINA', 0, 0
 WHERE NOT EXISTS (SELECT 1 FROM usuarios WHERE correo = 'maquina@jrhm.local');

-- Sesiones abiertas. Mismo trato que las ligas: solo la huella.
CREATE TABLE IF NOT EXISTS sesiones (
  huella  TEXT    PRIMARY KEY,
  usuario INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  creado  INTEGER NOT NULL,
  expira  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sesiones_usuario ON sesiones (usuario);

-- Un renglon por sobre abierto. La clave unica (usuario, ranura) es lo que
-- impide abrir dos veces la misma ranura: no depende de que el codigo se
-- acuerde de comprobarlo, lo impide la base aunque lleguen dos peticiones
-- a la vez.
CREATE TABLE IF NOT EXISTS sobres (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  ranura  INTEGER NOT NULL,
  carta   TEXT    NOT NULL,
  abierto INTEGER NOT NULL,
  -- De que serie era el sobre. "serie" y no "set" porque SET es palabra
  -- reservada en SQL. Los de antes de la Expansion son todos 'base'.
  serie   TEXT    NOT NULL DEFAULT 'base',
  UNIQUE (usuario, ranura)
);

CREATE INDEX IF NOT EXISTS sobres_serie ON sobres (usuario, serie);

-- Un renglon por copia poseida. Asi las repetidas salen solas (tres renglones
-- con el mismo num) y un trueque es mover un renglon de dueño, no hacer
-- cuentas de sumas y restas que se pueden descuadrar.
CREATE TABLE IF NOT EXISTS cartas (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario  INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  num      TEXT    NOT NULL,
  origen   TEXT    NOT NULL,   -- 'sobre' | 'trueque'
  -- Si esta copia salio brillante. Va por copia y no por carta: puedes tener
  -- la normal y la gold de la misma, y son dos renglones distintos. Las gold
  -- no se intercambian, asi que las consultas de trueque filtran por gold = 0.
  gold     INTEGER NOT NULL DEFAULT 0,
  obtenida INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cartas_usuario ON cartas (usuario, num);

-- Ofertas de intercambio. Siempre una carta por una carta.
CREATE TABLE IF NOT EXISTS trueques (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  de       INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  para     INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  ofrece   TEXT    NOT NULL,
  pide     TEXT    NOT NULL,
  estado   TEXT    NOT NULL,   -- 'abierto' | 'hecho' | 'rechazado' | 'cancelado' | 'caducado'
  -- Un trueque es entero de normales o entero de STRICKES, nunca mezclado.
  gold     INTEGER NOT NULL DEFAULT 0,
  creado   INTEGER NOT NULL,
  resuelto INTEGER
);
CREATE INDEX IF NOT EXISTS trueques_para ON trueques (para, estado);
CREATE INDEX IF NOT EXISTS trueques_de   ON trueques (de, estado);

-- Duelos entre invitados. Un duelo se juega carta a carta: cada uno pone una
-- boca abajo y se resuelven las dos juntas cuando han puesto los dos.
--
-- Las manos y las rondas se guardan como JSON en una columna y no en tablas
-- aparte. Son listas cortas que solo se leen enteras y solo las escribe este
-- duelo: una tabla de rondas daria consultas mas limpias y aqui no comprarian
-- nada, y en cambio abriria la puerta a leer media ronda a medio escribir.
--
-- pone_reta y pone_contra son el secreto: mientras una de las dos esta en NULL
-- la otra no sale de aqui. Esa es toda la mecanica de "boca abajo", y por eso
-- la carta puesta nunca viaja al navegador del rival hasta que se resuelve.
CREATE TABLE IF NOT EXISTS duelos (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  reta        INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  contra      INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  estado      TEXT    NOT NULL,   -- 'abierto' | 'jugando' | 'hecho' | 'rechazado' | 'cancelado' | 'caducado'
  mano_reta   TEXT    NOT NULL DEFAULT '[]',
  mano_contra TEXT    NOT NULL DEFAULT '[]',
  pone_reta   TEXT,
  pone_contra TEXT,
  rondas      TEXT    NOT NULL DEFAULT '[]',
  gana        INTEGER,
  creado      INTEGER NOT NULL,
  -- Ultimo movimiento. Un duelo que nadie toca caduca solo: si no, quien se
  -- guarda el telefono a media partida deja al otro esperando para siempre.
  movido      INTEGER NOT NULL,
  resuelto    INTEGER
);
CREATE INDEX IF NOT EXISTS duelos_reta   ON duelos (reta, estado);
CREATE INDEX IF NOT EXISTS duelos_contra ON duelos (contra, estado);
-- Para el tope de partidas al dia contra el mismo rival hay que mirar los
-- duelos de hoy entre dos personas, y eso no lo resuelven los dos indices de
-- arriba: los dos empiezan por una sola de las dos columnas.
CREATE INDEX IF NOT EXISTS duelos_dia ON duelos (creado, estado);
-- Y para la tabla de victorias.
CREATE INDEX IF NOT EXISTS duelos_gana ON duelos (gana, estado);

-- Lo que ganar duelos le debe a cada quien. Tabla aparte y no columnas nuevas
-- en usuarios por algo practico: este fichero se vuelve a correr entero cada
-- vez que se migra, y todo lo de aqui es CREATE ... IF NOT EXISTS, que la
-- segunda vez no hace nada. ALTER TABLE ADD COLUMN no es asi: la segunda vez
-- revienta, y dejaria la migracion a medias.
CREATE TABLE IF NOT EXISTS duelo_premios (
  usuario  INTEGER PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE,
  -- Sobres que le ha dado ganar: uno por cada tres victorias. No baja nunca,
  -- igual que "regalo" en usuarios y por el mismo motivo: es el desplazamiento
  -- que le adelanta esas ranuras, y bajarlo le quitaria sobres ya ganados.
  ganados  INTEGER NOT NULL DEFAULT 0,
  -- Cuantos de esos ya abrio. La resta dice cuantos le quedan, y de eso vive
  -- el naranja del sobre: sin esta columna "un sobre de duelo" no es nada que
  -- se pueda señalar.
  abiertos INTEGER NOT NULL DEFAULT 0
);

-- LOS AMIGOS. Una sola fila por pareja, y guarda QUIEN PIDIO: la amistad es
-- mutua al aceptarse, pero la peticion no, que hace falta saber a quien le toca
-- contestar. Por eso las consultas de amigos miran los dos lados con
-- (de = ? OR para = ?). estado: pendiente | si | no.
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

-- LOS AVISOS AL TELEFONO (Web Push). UNA FILA POR APARATO, no por persona: la
-- misma persona puede tener el juego instalado en el telefono y abierto en el
-- ordenador, y cada navegador da su propia suscripcion. La clave es el
-- endpoint porque es lo unico que el navegador garantiza unico, y porque al
-- volver a suscribirse manda el mismo: asi un REPLACE deja una sola fila en
-- vez de ir acumulando copias muertas.
CREATE TABLE IF NOT EXISTS avisos (
  endpoint TEXT    PRIMARY KEY,
  usuario  INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  -- Las claves con las que se cifra cada aviso. Sin ellas el navegador recibe
  -- un cuerpo que no sabe abrir y lo tira sin decir nada.
  p256dh   TEXT    NOT NULL,
  auth     TEXT    NOT NULL,
  creado   INTEGER NOT NULL
);

-- Siempre se pregunta "los aparatos de esta persona", nunca al reves.
CREATE INDEX IF NOT EXISTS avisos_usuario ON avisos (usuario);

-- LA LOTERIA. Tres tablas, y cada una esta aqui por un motivo distinto.

-- 1) LA TABLA DE CADA QUIEN: las 12 cartas que eligio de SU coleccion. Una
-- sola por persona y vive fuera de las salas, porque se arma en el lobby y se
-- reusa en todas las partidas. Se guarda el ORDEN, que es el que se ve: la
-- tabla es 3 de ancho por 4 de alto y la carta 0 va arriba a la izquierda.
--
-- Son 12 y no 16 por una medida, no por gusto: la mediana son 26 cartas
-- distintas por persona, asi que con 16 huecos eliges 16 de 26 y eso es
-- rellenar, no escoger. Y 12 deja jugar exactamente a la misma gente que 16,
-- porque entre 11 y 15 cartas distintas no hay nadie.
CREATE TABLE IF NOT EXISTS loteria_tablas (
  usuario  INTEGER PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE,
  cartas   TEXT    NOT NULL,
  guardada INTEGER NOT NULL
);

-- 2) LA SALA. Lo que importa de esta tabla es lo que NO guarda: no guarda que
-- carta ha salido. Guarda la SEMILLA y la hora de arranque, y con esas dos
-- cada telefono calcula la baraja entera por su cuenta. Por eso durante la
-- partida no hay que preguntarle nada al servidor: ocho telefonos con la
-- misma semilla y el mismo reloj cantan lo mismo, en el mismo orden y en el
-- mismo segundo.
--
-- Guardar el cante costaria una escritura por carta y ocho lecturas cada dos
-- segundos durante toda la partida, que es justo lo que ya era el mayor gasto
-- de la base entera (ver el reparto 2s/5s de la batalla).
CREATE TABLE IF NOT EXISTS loteria_salas (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  -- El codigo que el host pasa por WhatsApp. Es la llave de la sala, asi que
  -- es unico para siempre y no se reaprovecha: dos salas con el mismo codigo
  -- mandarian a dos personas a partidas distintas.
  codigo  TEXT    NOT NULL UNIQUE,
  host    INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  estado  TEXT    NOT NULL,   -- 'abierta' | 'jugando' | 'hecha' | 'caducada'
  semilla TEXT    NOT NULL,
  -- Cuando empieza a cantar. NULL hasta que el host arranca: mientras es NULL
  -- la sala es una antesala y la gente entra y sale.
  arranca INTEGER,
  -- Quien gano. Se escribe UNA sola vez y lo resuelve el servidor entero,
  -- recalculando la baraja: lo que diga el navegador no es prueba de nada.
  gana    INTEGER,
  -- La lista entera de quien lleno, en texto. gana guarda UN id y no puede
  -- decir si empataron; esto si. Se escribe a la vez que gana.
  ganaron TEXT,
  -- Las tres figuras: quienes la hicieron primero y en que cante, en texto
  -- ({"q":[12,39],"c":17}). NULL es que no le dio tiempo a nadie.
  --
  -- Se guardan y no se recalculan. La baraja se arma con las series abiertas,
  -- asi que crece cuando crece el catalogo: una partida recalculada meses
  -- despues sale con otra baraja y con otro ganador. Lo que paso, paso.
  chorro   TEXT,
  esquinas TEXT,
  centro   TEXT,
  -- Por que ronda va la sala. Al acabar una partida la misma sala se vuelve a
  -- usar con una semilla nueva en vez de abrir otra, asi que una sala es ya
  -- una mesa y no una partida.
  ronda   INTEGER NOT NULL DEFAULT 1,
  creada  INTEGER NOT NULL,
  movida  INTEGER NOT NULL
);
-- El UNIQUE de codigo ya deja su propio indice, asi que buscar por codigo no
-- necesita otro. Este es para la otra pregunta: que sala tiene abierta este
-- host, que es la que impide que alguien abra salas sin parar.
CREATE INDEX IF NOT EXISTS loteria_salas_host ON loteria_salas (host, estado);

-- 3) QUIEN ESTA DENTRO, CON SU TABLA COPIADA. La copia no es duplicar por
-- duplicar: tu tabla sale de tu coleccion, y puedes intercambiar tu unica
-- copia de una carta que tienes puesta en ella. Sin copiarla, una partida en
-- marcha se quedaria con un hueco a media mano por un trueque que paso fuera.
-- Al entrar se comprueba contra la coleccion y se congela ahi.
CREATE TABLE IF NOT EXISTS loteria_dentro (
  sala    INTEGER NOT NULL REFERENCES loteria_salas(id) ON DELETE CASCADE,
  usuario INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  tabla   TEXT    NOT NULL,
  -- EL MARCADOR DE LA MESA: cuantas lleva cada quien en esta sala, contando
  -- todas las rondas. Van AQUI y no en su propia tabla porque esta ya se lee
  -- entera en cada vista de la sala, asi que el marcador no cuesta ninguna
  -- lectura mas. No bajan nunca ni se borran entre rondas: es el marcador de
  -- la noche, no el resultado de la ultima partida.
  loterias INTEGER NOT NULL DEFAULT 0,
  chorros  INTEGER NOT NULL DEFAULT 0,
  esquinas INTEGER NOT NULL DEFAULT 0,
  centros  INTEGER NOT NULL DEFAULT 0,
  entrado INTEGER NOT NULL,
  PRIMARY KEY (sala, usuario)
);
-- Para la otra direccion: en que sala anda esta persona. Hace falta para que
-- no este en dos a la vez y para encontrarla al volver a abrir la pagina.
CREATE INDEX IF NOT EXISTS loteria_dentro_usuario ON loteria_dentro (usuario);

