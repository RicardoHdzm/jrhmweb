// El juego de cartas de /tcg/.
//
// Cada invitado entra con su correo (liga magica, sin contraseña), abre un
// sobre por ranura horaria y cambia cartas con los demas. El esquema de la
// base esta en schema.sql; el catalogo de cartas, en datos/cartas.json.
//
// Esta FUERA de public/ a proposito: con Static Assets, un archivo que existe se
// sirve antes de que corra una linea de codigo, asi que mientras estuvo ahi
// bastaba pedir /cumple/cartas.json para leer las cartas de una serie que no ha
// abierto. Ahora sale por /api/cumple/catalogo, ya filtrado.
//
// Dos cosas viven aqui a proposito y no en el navegador:
//
//   - El sorteo. Antes lo hacia Math.random() en la pagina, que para una
//     invitacion daba igual. Con colecciones de verdad, cualquiera abriria la
//     consola y se daria la de cinco estrellas.
//   - El reloj. Que ya puedas abrir un sobre lo decide el servidor, porque el
//     del telefono se puede adelantar.
//
// Variables que necesita (las mismas del formulario del estudio):
//   RESEND_API_KEY  — Secret
//   FROM_EMAIL      — remitente en un dominio verificado en Resend
//   CUMPLE_DB       — binding de D1 (ver wrangler.jsonc)

import CATALOGO from '../datos/cartas.json';
import { manda as mandaPush } from './push.js';

const CARTAS = CATALOGO.cartas;
const POR_NUM = new Map(CARTAS.map((c) => [c.num, c]));

// ---------------------------------------------------------------- el reloj

// Sinaloa no cambia de hora: desde 2022 Mexico no tiene horario de verano, asi
// que Culiacan es UTC-7 todo el año y basta con una constante.
const RANURA = 4 * 60 * 60 * 1000;

// Las ranuras caen a las 02, 06, 10, 14, 18 y 22 de Culiacan, salvo el 23, que
// va al cuadruple y las reparte cada hora. El origen se pone
// antes de que exista el primer invitado para que ningun indice salga negativo;
// da igual lo lejos que este, porque los sobres se cuentan desde el alta de
// cada quien, no desde aqui.
const ORIGEN = Date.UTC(2026, 11, 1, 9, 0, 0);   // 1 dic, 02:00 en Culiacan

// El 24 a las 00:00 el juego NO se acaba: ahi abre la Expansion 1 y los sobres
// siguen cayendo, ya sin fecha de cierre. Esta constante se queda porque marca
// ese instante, que es donde el ritmo vuelve a ser el de siempre.
const ARRANCA_EXP1 = Date.UTC(2026, 11, 24, 7, 0, 0);   // 24 dic, 00:00 en Culiacan

// El dia de la fiesta los sobres caen al cuadruple de rapido: cada hora en vez
// de cada cuatro, para que la gente llegue al Country Club con cartas recien
// abiertas y ganas de cambiarlas en persona.
//
// Empezo en cada dos horas y Rick lo subio a cada una el 18 de diciembre.
// Subir el ritmo solo adelanta numeros de ranura del 23 en adelante, que
// todavia no existen en la base; bajarlo otra vez una vez empezado el dia si
// seria peligroso, porque moveria hacia atras ranuras ya gastadas.
//
// El corte se escribe como numero de ranura y no como fecha suelta a proposito.
// La 132 es justo la primera del 23 con el ritmo de siempre (ORIGEN + 132 * 4h
// = 23 dic, 02:00), asi que todas las de antes conservan el numero que ya
// tenian. Eso es lo que no se puede romper: en la base, el alta de cada
// invitado esta guardada como un numero de ranura, y si la numeracion de atras
// se moviera, a cada quien le cambiaria el pasado y le saldrian sobres de mas
// o de menos.
const RANURA_FIESTA = 1 * 60 * 60 * 1000;
const CORTE = 132;
// A las 00:00 del 23, no a las 02:00, que es lo que pidio Rick: el dia del
// evento empieza a medianoche, no cuando toque la rejilla.
//
// Y por eso esta clavado a una fecha en vez de calculado. ORIGEN cae a las
// 02:00, asi que las ranuras de cuatro horas caen en 02, 06, 10, 14, 18 y 22:
// medianoche NO esta en esa rejilla y no hay numero de CORTE que la alcance.
//
// Lo unico que cambia es que la ranura 131 dura dos horas en vez de cuatro
// (22:00 a 00:00). Ninguna ranura retrocede, que es lo que rompe a la gente:
// se comprobo minuto a minuto desde el 1 de diciembre y la numeracion solo
// sube. Adelantar un sobre es seguro; atrasarlo no.
const CORTE_EN = Date.UTC(2026, 11, 23, 7, 0, 0);   // 23 dic, 00:00 en Culiacan

// El ritmo de cada hora era solo para el dia de la fiesta. Pasada la fiesta
// vuelve a ser de cada cuatro, que si no serian veinticuatro sobres al dia por
// persona y el set de 48 se acabaria en una semana.
//
// Igual que el CORTE, este se escribe como numero de ranura. La 156 es la
// primera de despues de la fiesta (CORTE_EN + 24 horas = 24 dic, 00:00): el dia
// entero de hora en hora, de medianoche a medianoche. Eran 22 cuando la hora
// arrancaba a las 02:00; al adelantarla a las 00:00 son 24, y por eso este
// numero sube con el otro. Si se dejara en 154, la Expansion abriria a las
// 22:00 del 23.
//
// Subirlo solo añade ranuras por delante: nadie cambia de numero hacia atras.
// Bajar el ritmo de un tramo YA EMPEZADO si moveria ranuras hacia atras y le
// romperia el pasado a la gente; hacerlo a partir de un instante futuro, como
// aqui, es seguro.
const CORTE2 = 156;
const CORTE2_EN = CORTE_EN + (CORTE2 - CORTE) * RANURA_FIESTA;  // 24 dic, 00:00

function ranuraDe(t) {
  if (t < CORTE_EN) return Math.floor((t - ORIGEN) / RANURA);
  if (t < CORTE2_EN) return CORTE + Math.floor((t - CORTE_EN) / RANURA_FIESTA);
  return CORTE2 + Math.floor((t - CORTE2_EN) / RANURA);
}

function empiezaRanura(r) {
  if (r < CORTE) return ORIGEN + r * RANURA;
  if (r < CORTE2) return CORTE_EN + (r - CORTE) * RANURA_FIESTA;
  return CORTE2_EN + (r - CORTE2) * RANURA;
}

// Ya no hay ultima ranura: el juego no cierra. Lo que antes era RANURA_TOPE
// limitaba tres cosas (la ranura actual, el alta de quien se registra y la
// cuenta de los que quedaban) y las tres dejan de tener tope.
//
// Ojo con el alta: ESE tope era el peligroso de quitar a medias. Si se dejara
// puesto sin cierre, quien entrara el 25 se daria de alta en la 153 mientras el
// reloj va por la 160, y le saldrian de golpe todos los sobres de esos dias.

// El kit de bienvenida. A una semana del evento todo el mundo recibe cinco
// sobres de golpe: quien ya estaba registrado los suma a lo que llevara, y
// quien entre desde entonces arranca con ellos en vez de con uno solo.
//
// Por que hacia falta: los sobres se cuentan desde el alta, asi que quien
// llegaba tarde apenas alcanzaba a abrir unos pocos. Con los pesos de hoy,
// quien entrara el dia de la fiesta tenia mas de un 50% de acabar sin ver
// nunca una carta de cinco estrellas, sin enterarse de que existian.
//
// Va como constante y no como columna en la base porque lo reciben todos por
// igual: no hay nada que guardar por usuario, y nada que migrar. La fecha
// hace que entre solo, sin tener que tocar nada ese dia.
const KIT = 5;
const KIT_DESDE = Date.UTC(2026, 11, 16, 9, 0, 0);  // 16 dic, 02:00 en Culiacan

// Cuantos sobres tiene pendientes y cuando le toca el siguiente.
//
// El sobre numero N que abre alguien gasta la ranura (alta + N - 1). O sea que
// las ranuras se acumulan: quien duerme la de las 2am la tiene esperando al
// despertar, y no gana el que madruga.
// Cuantos sobres se pueden tener esperando a la vez. Pasado ese numero se
// dejan de acumular: lo que caiga de mas se pierde. Es "usalo o lo pierdes",
// y lo que evita es que alguien desaparezca tres dias y vuelva con una pila
// que abre de corrido, que es justo lo que el goteo cada cuatro horas
// pretendia evitar.
//
// Era 15 y subio a 25 el 18 de diciembre, junto con el ritmo de cada hora del
// dia 23. Con 15 no servia de nada: un tope de 15 solo aguanta quince horas de
// goteo por hora, asi que a las 18:00 del 23, que es cuando empieza la fiesta,
// un jugador al dia tenia 15 sobres con el ritmo nuevo y 14 con el viejo. Todo
// el regalo se perdia contra el tope justo a la hora que importaba.
//
// Medido sobre los 57 invitados de verdad: once estaban ya pegados al tope,
// perdiendo un sobre cada cuatro horas sin enterarse.
const TOPE_SOBRES = 25;

// Cuantas ofertas puedes tener en pie a la vez. Cuenta solo las que mandas
// tu; las que recibes no tienen tope, que no las pides.
//
// Nacio en 10, cuando una oferta exigia tener la carta repetida y llegar a
// diez costaba. Desde que basta con tener la carta se llega de buena fe,
// repartiendo ofertas de tu unica copia a ver quien pica, asi que Rick lo
// subio a 20. Solo frena el abuso: una oferta deja de ocupar sitio en
// cuanto se acepta, se rechaza, se cancela o se cae sola.
const TOPE_OFERTAS = 20;

// Cuantas victorias cuesta un sobre, y cuantas veces se puede jugar contra la
// misma persona en un dia.
//
// El tope no es por ser tacaños: sin el, dos que se pongan de acuerdo se dan
// la victoria por turnos y sacan sobres toda la tarde sin jugar a nada. Tres
// al dia deja jugar de verdad con quien quieras y no deja montar una fabrica.
const VICTORIAS_POR_SOBRE = 3;
const TOPE_DIARIO = 3;

// Solo cuentan para el tope los duelos que llegaron a empezar. Un reto
// rechazado no gasta turno: si gastara, cualquiera podria dejarte sin partidas
// del dia a base de retarte y que tu dijeras que no.
//
// Y tampoco gasta uno que se cayo sin empezar. Un reto que nadie acepta caduca
// solo a los diez minutos, y antes contaba: retabas a alguien que no estaba
// mirando el telefono y ya te habias quedado sin una de las tres. Se distingue
// por la mano, que se reparte al aceptar: un duelo caducado que sigue con la
// mano vacia es uno que nunca llego a jugarse. Vacia y no nula: la columna
// nace con '[]' puesto. Y aceptar sin cartas no se puede, asi que una mano con
// algo dentro significa que la partida empezo de verdad. Uno que si empezo y se
// quedo a medias si cuenta, que si no, abandonar seria la manera de saltarse el
// tope.
const CUENTA_HOY =
  "(estado IN ('jugando', 'hecho') OR (estado = 'caducado' AND mano_reta <> '[]'))";

// La fiesta es en Culiacan, que va en UTC-7 todo el año: Sinaloa no cambia la
// hora. El dia del tope tiene que empezar a medianoche de alla y no a
// medianoche UTC, que alli son las cinco de la tarde.
const HUSO_MX = -7 * 60 * 60 * 1000;
function arrancaElDia(t) {
  const d = new Date(t + HUSO_MX);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - HUSO_MX;
}

// Cuantos sobres de regalo le quedan a alguien por abrir.
//
// "regalo" cuenta los que le han dado en total y no baja nunca: es el
// desplazamiento que lo adelanta esas ranuras, y bajarlo le quitaria los
// sobres. Por eso los gastados se cuentan aparte, en regalo_abierto, y lo
// que queda es la resta. Sin esta cuenta no se puede decir si el sobre que
// tienes delante es de regalo o te tocaba igual: hasta ahora "regalo" era
// solo un desplazamiento y un sobre de regalo no se podia señalar.
function regaloPendiente(u) {
  return Math.max(0, (u.regalo || 0) - (u.regalo_abierto || 0));
}

// Lo mismo para los ganados en duelos. Van en su propia tabla, pero la cuenta
// es identica: "ganados" no baja nunca porque es el desplazamiento, y lo
// gastado se apunta en "abiertos".
function dueloPendiente(u) {
  return Math.max(0, (u.duelo_ganados || 0) - (u.duelo_abiertos || 0));
}

// Los sobres extra que adelantan ranuras: los que regala el panel y los que da
// ganar duelos. Para la cuenta de ranuras son la misma cosa, asi que estadoSobres
// recibe la suma y no le importa de donde viene cada uno.
function extrasDe(u) {
  return (u.regalo || 0) + (u.duelo_ganados || 0);
}

function estadoSobres(alta, abiertos, ahora, regalo = 0) {
  const actual = ranuraDe(ahora);
  // El kit resta ranuras: adelanta a todo el mundo cinco posiciones, asi que
  // cuentan como ya ganadas. No toca la ranura con la que se guarda el sobre
  // (esa sigue siendo alta + abiertos), solo cuantos se pueden abrir ya.
  const kit = ahora >= KIT_DESDE ? KIT : 0;
  // Los regalados se restan igual que el kit, y por la misma razon: la ranura
  // con la que se GUARDA el sobre sigue siendo alta + abiertos, y esa no se
  // puede mover hacia atras sin chocar con las que ya se gastaron.
  const siguiente = alta + abiertos - kit - regalo;  // la ranura que gastaria ahora
  const bruto = Math.max(0, actual - siguiente + 1);
  const listos = Math.min(TOPE_SOBRES, bruto);
  // Lo que sobra del tope. Quien lo lee se encarga de asentarlo; aqui no se
  // toca la base, que esta funcion la llaman hasta el panel y la lista del
  // admin, y esos no tienen por que escribir.
  const perdidos = bruto - listos;
  return {
    listos,
    perdidos,
    lleno: listos >= TOPE_SOBRES,
    // Para que la pagina pueda contar la regla del kit solo cuando ya aplica.
    kit,
    // Cuando se enciende el proximo. Siempre hay uno en camino: el juego ya no
    // cierra, asi que esto no vuelve a ser null por haberse acabado el set,
    // solo por tener alguno listo ya.
    proxima: listos > 0 ? null : empiezaRanura(siguiente),
    // Se queda en false y no se borra: la pagina lo lee y la suite lo vigila.
    // El dia que haya un cierre de verdad, vuelve aqui.
    cerrado: false,
  };
}

// --------------------------------------------------------------- el sorteo

// Los pesos eran 6 menos las estrellas: 5, 4, 3, 2 y 1. Ahora van al doble,
// 10, 8, 6 y 4, y la de cinco estrellas se queda en 1 en vez de 2. Es la unica
// que cambia de verdad, y a proposito: Rick las quiso mas dificiles sin tocar
// el resto del reparto.
//
// No suman 100 ni tienen por que: el sorteo reparte sobre la suma que haya,
// sea cual sea. En la Serie 31 suman 187, asi que una de cinco estrellas sale
// el 2.67% de las veces, justo la mitad que antes, y una concreta el 0.53%.
// Las demas se mueven menos de punto y medio: una estrella pasa de 26.0% a
// 26.7%, dos de 37.5% a 38.5%, tres de 18.8% a 19.3% y cuatro de 12.5% a
// 12.8%. Mover una rareza en el catalogo cambia estos numeros solo.
//
// La suma de aqui abajo es la de las 55 juntas, 324, y el sorteo no la usa:
// cada sobre reparte dentro de su serie. Se queda porque la prueba la mide
// para ver que ninguna carta se haya quedado sin peso.
const PESOS = CARTAS.map((c) => (c.rareza === 5 ? 1 : 2 * (6 - c.rareza)));
const PESO_TOTAL = PESOS.reduce((a, b) => a + b, 0);

// Las series. Un sobre DE LA RANURA pertenece a una y solo reparte cartas de la
// suya, asi que quien ya tiene la Serie 31 completa puede gastar todos sus
// sobres en la Expansion sin que le vuelvan a salir las de siempre.
//
// Los de regalo y los de batalla no: esos no son de ninguna serie y reparten de
// todas las abiertas juntas (ver montonAbierto, mas abajo). No se elige, porque
// no hay nada que elegir.
//
// El peso se vuelve a sumar por serie y no se reaprovecha el total de arriba:
// cada sobre sortea dentro de su propio monton. En la Expansion suman 137, asi
// que una de cinco estrellas sale el 3.65% (en la Serie 31 es el 2.67%), pero
// una CONCRETA sale el 0.73% contra el 0.53%, que es lo que tiene un set mas
// chico: se completa antes, y eso es a proposito.
//
// Estuvo descuadrado un rato. El 29 de diciembre de 2026 Rick quiso de cinco
// estrellas a cuatro de las siete ilustraciones nuevas, y con SIETE cartas de
// cinco dentro la Expansion repartia al doble que la Serie 31. No habia forma
// de compensarlo desde abajo: cada carta de cinco pesa 1, asi que para bajar
// siete al 2.67% harian falta 255 puntos de peso en las otras diecisiete, y
// diecisiete cartas de UNA estrella solo dan 170. La unica salida era quitar
// cartas de cinco, y es lo que se hizo: la 047 y la 048 bajaron a cuatro. Si
// alguien vuelve a subir una, esto se descuadra otra vez y salta la prueba.
const SERIES = CATALOGO.series;
const POR_SERIE = new Map();
for (const s of SERIES) {
  const cartas = CARTAS.filter((c) => c.serie === s.id);
  const pesos = cartas.map((c) => (c.rareza === 5 ? 1 : 2 * (6 - c.rareza)));
  POR_SERIE.set(s.id, { ...s, cartas, pesos, total: pesos.reduce((a, b) => a + b, 0) });
}

// "abre" es el instante desde el que se puede sacar; 0 es "desde siempre". Esto
// es lo que hace que la Expansion no exista hasta el 24 a las 00:00 aunque su
// codigo lleve dias subido, y lo que decide de verdad es ESTO, en el servidor:
// la pagina tambien lo mira, pero la hora del navegador la pone cada quien.
function serieAbierta(id, ahora) {
  const s = POR_SERIE.get(id);
  return !!s && ahora >= s.abre;
}

// El catalogo tal como lo puede ver el navegador: solo lo que ya abrio. Es lo
// que hace que la Expansion pueda llevar dias subida sin que nadie la vea.
//
// Se sirve sin cache y no como archivo estatico justo por eso: un cacheado de
// las 23:59 seguiria escondiendo la Expansion despues de medianoche, y uno de
// las 00:01 la habria enseñado antes de tiempo a quien recargara.
function catalogo() {
  const ahora = Date.now();
  const vivas = SERIES.filter((s) => ahora >= s.abre);
  const ids = new Set(vivas.map((s) => s.id));
  return new Response(
    JSON.stringify({ _: CATALOGO._, series: vivas, cartas: CARTAS.filter((c) => ids.has(c.serie)) }),
    { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } }
  );
}

function seriesAbiertas(ahora) {
  return SERIES
    .filter((s) => ahora >= s.abre)
    .map((s) => ({ id: s.id, nombre: s.nombre, color: s.color, cartas: POR_SERIE.get(s.id).cartas.length }));
}

// De cuantas cartas se habla ahora mismo. NUNCA CARTAS.length: eso cuenta
// tambien las series que no han abierto, y la coleccion se veria con huecos
// que nadie puede llenar. Paso con la Expansion, subida el 23 y abierta el 24.
function cuantasHay(ahora) {
  return CARTAS.filter((c) => serieAbierta(c.serie, ahora)).length;
}

// Por defecto la de siempre: una peticion vieja, o sin cuerpo, se comporta como
// antes de que existieran las series.
function sortea(serie = 'base') {
  return sorteaDe(POR_SERIE.get(serie));
}

// El sorteo de verdad, separado para que lo puedan usar los dos montones: el de
// una serie y el de todas juntas. Es el mismo de siempre, solo que recibe de
// donde sacar en vez de buscarlo.
function sorteaDe(m) {
  if (!m || !m.cartas.length) return null;
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  let t = (buf[0] / 4294967296) * m.total;
  for (let i = 0; i < m.cartas.length; i++) {
    t -= m.pesos[i];
    if (t < 0) return m.cartas[i];
  }
  return m.cartas[m.cartas.length - 1];
}

// El monton de los sobres que no son de ninguna serie: TODAS las abiertas
// juntas. De aqui reparten los de regalo y los de batalla.
//
// Rick: "en los sobres de regalo y de batalla no debe existir el boton para
// seleccionar entre serie 31 o expansion... que esten las 48 cartas en esos
// sobres". Esos sobres llegan solos —te los manda el admin, o los gana una
// batalla— y no se piden de ningun escaparate, asi que no hay sobre del que
// decir de que serie es: el monton es todo lo que existe ese dia.
//
// Y sale igual de caro que un sobre normal, que es lo que importa: pegando los
// dos montones, una de cinco estrellas sale el 3.09% de las veces, entre el
// 2.67% de la Serie 31 y el 3.65% de la Expansion. Lo que si cambia es UNA
// CONCRETA, que se diluye entre cincuenta y cinco en vez de entre treinta y
// una: estos sobres dan variedad, no atajos.
//
// Se guarda armado porque esto corre en cada sobre que se abre, y la clave es
// que series habia abiertas: el dia que abra una nueva, el monton se rehace
// solo en vez de quedarse con el viejo.
const MONTONES = new Map();
function montonAbierto(ahora) {
  const vivas = SERIES.filter((s) => ahora >= s.abre).map((s) => s.id);
  const clave = vivas.join('+');
  let m = MONTONES.get(clave);
  if (!m) {
    const dentro = new Set(vivas);
    const cartas = CARTAS.filter((c) => dentro.has(c.serie));
    const pesos = cartas.map((c) => (c.rareza === 5 ? 1 : 2 * (6 - c.rareza)));
    m = { cartas, pesos, total: pesos.reduce((a, b) => a + b, 0) };
    MONTONES.set(clave, m);
  }
  return m;
}

// Cada carta que sale de un sobre tira ademas por gold, y esa tirada depende
// de su rareza: cuanto mas rara es la carta, mas cuesta su version dorada.
// El numero es cada cuantos sobres sale una, de media.
//
// Ojo a lo que significa de verdad: esto NO es "una de cada 300 cartas es una
// gold de cinco estrellas". Hay que sacar primero la de cinco estrellas, que
// ya es el 2.67%, y encima acertar el 1/300. Juntas salen una vez cada 11200
// sobres. A lo largo del evento se abren del orden de cinco mil en total
// entre todos, asi que lo mas probable es que no aparezca ninguna. Es a
// proposito: es la carta de la que se presume.
// OJO AL NOMBRE: para el jugador estas cartas se llaman STRICKE (STRICKES
// en plural). Dentro siguen siendo "gold" en todas partes: la columna de la
// base, estas constantes, los campos de la API y las clases del CSS. No es
// un descuido. Renombrar la columna de una base con la partida en marcha no
// lo nota nadie y puede tirar el sitio, que ya paso una vez. Si se cambia el
// nombre de cara al jugador otra vez, se cambia el texto y ya: aqui no.
const GOLD = { 1: 100, 2: 150, 3: 200, 4: 250, 5: 300 };

function esGold(rareza) {
  const cada = GOLD[rareza];
  // Una rareza que no este en la tabla no deberia existir, pero si algun dia
  // se añade una sexta, que no reparta gold gratis por descuido.
  if (!cada) return 0;
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] / 4294967296 < 1 / cada ? 1 : 0;
}

// ---------------------------------------------------------------- utileria

function json(cuerpo, status = 200, cabeceras = {}) {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...cabeceras,
    },
  });
}

const mal = (texto, status = 400) => json({ error: texto }, status);

const RE_CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function limpiaNombre(n) {
  // Lo que escriben aqui lo acaban viendo los demas invitados en la lista de
  // trueques. Se corta, se le quitan los controles y se escribe con
  // textContent en la pagina, nunca con innerHTML.
  return String(n || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24);
}

function jetonNuevo() {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function huellaDe(jeton) {
  const datos = new TextEncoder().encode(jeton);
  const hash = await crypto.subtle.digest('SHA-256', datos);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const COOKIE = 'cumple';
const DURA_SESION = 70 * 24 * 60 * 60 * 1000;   // bastante mas que la fiesta
// La liga dura lo mismo que la sesion y vale las veces que haga falta. Era de
// 30 minutos y de un solo uso, y eso salia carisimo: el invitado abre el correo
// desde la app de Gmail, la sesion se queda en ESE navegador, y al entrar luego
// desde WhatsApp o desde el icono de inicio no hay cookie y pide otra liga.
// Medido: 101 ligas para 53 personas, 18 sin llegar a usarse, y una sola
// direccion pidio 12. Con el limite de 100 correos al dia, el 23 nos
// quedabamos sin poder dejar entrar a nadie justo el dia de la fiesta.
//
// Ahora el correo que ya tienen en la bandeja es su llave: la tocan desde el
// navegador que sea, el dia que sea. A cambio, quien entre a ese buzon entra a
// la cuenta. Es el trato de siempre de un magic link, y es bastante mejor que
// la alternativa que valoramos, dejar entrar solo con el correo, que es no
// tener contraseña ninguna.
const DURA_LIGA = DURA_SESION;

// Si acabamos de mandar una, no se manda otra: se le dice que la busque. Mata
// los pedidos repetidos sin dejar fuera a quien de verdad la perdio, que puede
// volver a pedirla pasado este rato.
const ESPERA_REENVIO = 15 * 60 * 1000;

function galleta(request, nombre) {
  const crudo = request.headers.get('Cookie') || '';
  for (const trozo of crudo.split(';')) {
    const i = trozo.indexOf('=');
    if (i < 0) continue;
    if (trozo.slice(0, i).trim() === nombre) return trozo.slice(i + 1).trim();
  }
  return null;
}

function ponGalleta(jeton, segundos) {
  return `${COOKIE}=${jeton}; Path=/; Max-Age=${segundos}; HttpOnly; Secure; SameSite=Lax`;
}

function escapaHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ------------------------------------------------------------- la identidad

async function quienEs(request, env) {
  const jeton = galleta(request, COOKIE);
  if (!jeton) return null;
  const fila = await env.CUMPLE_DB.prepare(
    `SELECT u.id, u.correo, u.nombre, u.alta, u.regalo, u.regalo_abierto,
            s.expira,
            COALESCE(p.ganados, 0)  AS duelo_ganados,
            COALESCE(p.abiertos, 0) AS duelo_abiertos
       FROM sesiones s
       JOIN usuarios u ON u.id = s.usuario
       LEFT JOIN duelo_premios p ON p.usuario = u.id
      WHERE s.huella = ?`
  )
    .bind(await huellaDe(jeton))
    .first();
  if (!fila || fila.expira < Date.now()) return null;
  return fila;
}

// ------------------------------------------------------------ el correo


async function mandaLiga(env, correo, nombre, liga) {
  // El kit cambia lo que se encuentra el invitado nada mas entrar, asi que el
  // correo solo lo menciona mientras este repartiendo. Si algun dia se quita,
  // el correo deja de prometerlo solo.
  const kitAhora = Date.now() >= KIT_DESDE ? KIT : 0;

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: env.FROM_EMAIL,
      to: [correo],
      ...correoSobre(nombre, liga, kitAhora),
    }),
  });
  if (!res.ok) {
    console.error('Resend respondio', res.status, await res.text());
    return false;
  }
  return true;
}

// El correo de siempre: el que recibe quien entra por primera vez o pide que
// se la reenvien.
function correoSobre(nombre, liga, kitAhora) {
  return {
    subject: 'Tu sobre de Rickstar TCG',
    text:
        `Hola ${nombre}:\n\n` +
        `Abre esta liga para entrar a tu coleccion.\n\n${liga}\n\n` +
        `Guarda este correo: la misma liga te sirve para entrar las veces que ` +
        `quieras, desde el telefono o la computadora.\n\n` +
        (kitAhora
          ? `Arrancas con ${kitAhora} sobres de regalo ademas del tuyo.\n\n`
          : '') +
        `Despues cae un sobre nuevo cada cuatro horas (2, 6 y 10, mañana y ` +
        `tarde). Las cartas se cambian con los demas jugadores.\n\n` +
        `Si no pediste esto, puedes ignorarlo.\n`,
      html: `
        <div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:480px">
          <p>Hola ${escapaHtml(nombre)}:</p>
          <p><a href="${escapaHtml(liga)}"
                style="display:inline-block;background:#111;color:#fff;padding:14px 22px;
                       border-radius:4px;text-decoration:none;font-weight:600">
             Entrar a mi coleccion</a></p>
          <p style="color:#666;font-size:14px">Guarda este correo: la misma liga te
             sirve para entrar las veces que quieras, desde el telefono o la
             computadora.</p>
          ${kitAhora
            ? `<p style="font-size:14px"><b>Arrancas con ${kitAhora} sobres de
                 regalo</b> ademas del tuyo.</p>`
            : ''}
          <p style="font-size:14px">Despues cae un sobre nuevo cada cuatro horas
             (2, 6 y 10, mañana y tarde). Las cartas se cambian con los demas
             jugadores.</p>
          <p style="color:#999;font-size:13px">Si no pediste esto, puedes ignorarlo.</p>
        </div>
      `,
  };
}

// -------------------------------------------------------------- las rutas

async function entrar(request, env) {
  let cuerpo;
  try {
    cuerpo = await request.json();
  } catch {
    return mal('Peticion invalida.');
  }

  const correo = String(cuerpo.correo || '').trim().toLowerCase();
  const nombre = limpiaNombre(cuerpo.nombre);

  if (!RE_CORREO.test(correo) || correo.length > 120) return mal('Ese correo no se ve bien.');
  if (nombre.length < 2) return mal('Pon tu nombre, aunque sea el apodo.');
  // Se avisa aqui, mientras lo esta escribiendo, y no al canjear la liga: alli
  // puede ser horas despues, con el correo ya mandado y sin forma de corregirlo.
  if (await nombreTomado(env.CUMPLE_DB, nombre, 0)) {
    return mal('Ya hay alguien con ese nombre. Ponle algo que te distinga.', 409);
  }

  // Antes de mandar nada: que nadie use esto para llenarle el buzon a otro.
  if (env.CONTACT_LIMITER) {
    const ip = request.headers.get('CF-Connecting-IP') || 'desconocida';
    const { success } = await env.CONTACT_LIMITER.limit({ key: 'cumple:' + ip });
    if (!success) return mal('Espera un minuto y vuelve a intentarlo.', 429);
  }

  const faltan = ['RESEND_API_KEY', 'FROM_EMAIL'].filter((v) => !env[v]);
  if (faltan.length) {
    console.error('Faltan variables en el Worker: ' + faltan.join(', '));
    return mal('No pudimos mandar el correo. Intenta en un momento.', 500);
  }

  const ahora = Date.now();

  // Una cada cuarto de hora por correo. No se puede reenviar LA MISMA porque
  // de la liga solo se guarda el hash, asi que lo que se hace es no mandar
  // nada y decirle que la busque: la que ya tiene sigue valiendo.
  const ultima = await env.CUMPLE_DB.prepare(
    'SELECT creado FROM ligas WHERE correo = ? ORDER BY creado DESC LIMIT 1'
  )
    .bind(correo)
    .first();
  if (ultima && ahora - ultima.creado < ESPERA_REENVIO) {
    return json({ mandado: false, yaVa: true });
  }

  const jeton = jetonNuevo();
  await env.CUMPLE_DB.prepare(
    'INSERT INTO ligas (huella, correo, nombre, creado, expira) VALUES (?, ?, ?, ?, ?)'
  )
    .bind(await huellaDe(jeton), correo, nombre, ahora, ahora + DURA_LIGA)
    .run();

  const origen = new URL(request.url).origin;
  const liga = `${origen}/tcg/?e=${jeton}`;
  if (!(await mandaLiga(env, correo, nombre, liga))) {
    // Si el correo no salio, esta liga no existe para nadie: se borra. Si se
    // quedara, el freno de los quince minutos le diria al siguiente intento
    // que busque en su bandeja un correo que nunca se mando, y lo dejaria
    // encerrado fuera justo cuando mas falta le hace entrar.
    await env.CUMPLE_DB.prepare('DELETE FROM ligas WHERE huella = ?')
      .bind(await huellaDe(jeton))
      .run();
    return mal('No pudimos mandar el correo. Intenta en un momento.', 502);
  }

  return json({ mandado: true });
}

async function canjear(request, env) {
  let cuerpo;
  try {
    cuerpo = await request.json();
  } catch {
    return mal('Peticion invalida.');
  }
  const jeton = String(cuerpo.jeton || '');
  if (!jeton) return mal('Falta la liga.');

  const db = env.CUMPLE_DB;
  const ahora = Date.now();
  const huella = await huellaDe(jeton);

  const liga = await db.prepare('SELECT * FROM ligas WHERE huella = ?').bind(huella).first();
  if (!liga || liga.expira < ahora) {
    return mal('Esa liga ya no sirve. Pide una nueva.', 410);
  }
  // Ya no es de un solo uso. Se sigue anotando CUANDO se uso la primera vez,
  // que es lo que distingue un alta de una vuelta a entrar.
  const primeraVez = !liga.usado;
  await db.prepare('UPDATE ligas SET usado = ? WHERE huella = ? AND usado IS NULL')
    .bind(ahora, huella)
    .run();

  let usuario = await db.prepare('SELECT * FROM usuarios WHERE correo = ?').bind(liga.correo).first();
  if (!usuario) {
    // Se da de alta en la ranura actual: empieza con un sobre listo, no con
    // los cincuenta que lleva acumulados el que entro el primer dia. Sin tope:
    // con uno puesto, quien entrara despues del 24 se daria de alta en una
    // ranura vieja y le caerian de golpe todos los sobres de en medio.
    const alta = ranuraDe(ahora);
    // Hueco en vez de error: la liga se pudo pedir hace horas y el nombre
    // haberselo quedado otro mientras tanto. Quien canjea no tiene como saberlo.
    const suyo = await nombreLibre(db, liga.nombre);
    const r = await db.prepare(
      'INSERT INTO usuarios (correo, nombre, alta, creado, visto) VALUES (?, ?, ?, ?, ?) RETURNING *'
    )
      .bind(liga.correo, suyo, alta, ahora, ahora)
      .first();
    usuario = r;
  } else {
    // El nombre se toma solo la primera vez que se canjea esta liga. Antes se
    // reescribia en cada canje, y ahora que una liga vale muchas veces eso
    // haria que abrir un correo viejo te revirtiera el nombre que ya cambiaste.
    if (primeraVez) {
      const deLaLiga = await nombreLibre(db, liga.nombre);
      await db.prepare('UPDATE usuarios SET visto = ?, nombre = ? WHERE id = ?')
        .bind(ahora, deLaLiga, usuario.id)
        .run();
      usuario.nombre = deLaLiga;
    } else {
      await db.prepare('UPDATE usuarios SET visto = ? WHERE id = ?')
        .bind(ahora, usuario.id)
        .run();
    }
  }

  const sesion = jetonNuevo();
  await db.prepare('INSERT INTO sesiones (huella, usuario, creado, expira) VALUES (?, ?, ?, ?)')
    .bind(await huellaDe(sesion), usuario.id, ahora, ahora + DURA_SESION)
    .run();

  return json({ dentro: true, nombre: usuario.nombre }, 200, {
    'Set-Cookie': ponGalleta(sesion, Math.floor(DURA_SESION / 1000)),
  });
}

async function salir(request, env) {
  const jeton = galleta(request, COOKIE);
  if (jeton) {
    await env.CUMPLE_DB.prepare('DELETE FROM sesiones WHERE huella = ?')
      .bind(await huellaDe(jeton))
      .run();
  }
  return json({ dentro: false }, 200, { 'Set-Cookie': ponGalleta('', 0) });
}

// Cuantas copias gold tiene de cada carta. Va aparte de la coleccion y no
// mezclado dentro: son dos cuentas que no se suman. La rejilla de las 31 y
// los contadores miran solo las normales, y esta pestaña solo las doradas.
async function goldsDe(db, usuario) {
  const { results } = await db.prepare(
    'SELECT num, COUNT(*) AS copias FROM cartas WHERE usuario = ? AND gold = 1 GROUP BY num'
  )
    .bind(usuario)
    .all();
  const mapa = {};
  for (const f of results) mapa[f.num] = f.copias;
  return mapa;
}

// Tu coleccion son tus cartas normales, y solo esas. Las gold van aparte, en
// goldsDe(), y se enseñan en su pestaña.
//
// El gold = 0 de la consulta es una decision de Rick, no un descuido: la
// rejilla de las 31 enseña las normales, asi que una carta que solo tengas
// dorada sale bloqueada ahi y no suma al 31/31. Tiene precio y se acepto
// sabiendolo: alguien con suerte puede tener una carta y verla como que le
// falta. Lo que NO toca es el nivel, que va por tiempo hasta el cumple.
//
// De aqui cuelga mas de lo que parece: la rejilla, el contador de la
// cabecera, el de la coleccion y las cartas que puedes ofrecer en un
// trueque. Las cuatro quedan de acuerdo porque todas salen de esta funcion.
// La misma consulta del panel de admin NO lleva el filtro, y es a proposito:
// desde ahi se borran cartas, y tambien las doradas.
async function coleccionDe(db, usuario) {
  const { results } = await db.prepare(
    'SELECT num, COUNT(*) AS copias FROM cartas WHERE usuario = ? AND gold = 0 GROUP BY num'
  )
    .bind(usuario)
    .all();
  const mapa = {};
  for (const f of results) mapa[f.num] = f.copias;
  return mapa;
}

// Deja en la base lo que el tope ya decidio. Sube el alta, que es la ranura
// desde la que cuenta esta persona, tantas posiciones como sobres se le
// pasaron.
//
// Subirla es seguro y bajarla no: la ranura con la que se GUARDA un sobre es
// alta + abiertos, y esa solo puede ir hacia delante. Al subir el alta, las
// ranuras que quedan por el camino simplemente no se usan nunca, y no chocan
// con la clave unica (usuario, ranura). Bajarla metia el siguiente sobre en
// una ranura ya gastada y dejaba al invitado sin poder abrir nada; ya paso
// una vez. Por eso aqui solo se suma, y nunca se resta.
//
// El "AND alta = ?" es el seguro: si dos peticiones de la misma persona
// llegan a la vez, solo una de las dos encuentra el alta que leyo y la otra
// no toca nada, en vez de descontar el mismo sobrante dos veces.
async function asientaTope(db, usuario, perdidos) {
  if (!perdidos) return;
  await db.prepare('UPDATE usuarios SET alta = ? WHERE id = ? AND alta = ?')
    .bind(usuario.alta + perdidos, usuario.id, usuario.alta)
    .run();
  usuario.alta += perdidos;
}

async function yo(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return json({ dentro: false });

  const db = env.CUMPLE_DB;
  const abiertos = await db.prepare('SELECT COUNT(*) AS n FROM sobres WHERE usuario = ?')
    .bind(usuario.id)
    .first();
  // Cuantas ofertas tiene sin responder, para que INTERCAMBIAR pueda avisar
  // sin abrir el panel. Sale del indice trueques_para (para, estado), asi que
  // es una cuenta barata.
  const esperan = await db.prepare(
    "SELECT COUNT(*) AS n FROM trueques WHERE para = ? AND estado = 'abierto'"
  )
    .bind(usuario.id)
    .first();
  // Lo mismo para el duelo: retos sin responder, y si hay uno en juego. Las
  // dos cuentas van aqui y no en /duelos porque el boton tiene que avisar sin
  // que nadie abra el panel, igual que INTERCAMBIAR.
  const retan = await db.prepare(
    "SELECT COUNT(*) AS n FROM duelos WHERE contra = ? AND estado = 'abierto'"
  )
    .bind(usuario.id)
    .first();
  const enJuego = await db.prepare(
    "SELECT COUNT(*) AS n FROM duelos WHERE estado = 'jugando' AND movido > ? AND (reta = ? OR contra = ?)"
  )
    .bind(Date.now() - DUELO_CADUCA, usuario.id, usuario.id)
    .first();
  // Y las solicitudes de amistad sin contestar, por lo mismo que las otras dos:
  // no hay notificaciones todavia, asi que si el boton no avisa, una solicitud
  // se queda ahi para siempre y nadie se entera. Va por el indice amigos_para.
  const amigan = await db.prepare(
    "SELECT COUNT(*) AS n FROM amigos WHERE para = ? AND estado = 'pendiente'"
  )
    .bind(usuario.id)
    .first();
  const coleccion = await coleccionDe(db, usuario.id);
  const golds = await goldsDe(db, usuario.id);
  let estado = estadoSobres(usuario.alta, abiertos.n, Date.now(), extrasDe(usuario));
  // Aqui es donde el tope muerde: en cuanto el sitio mira a esta persona, lo
  // que se le paso de 25 ya no existe. Se hace en la lectura y no al abrir
  // porque si no, quien no entra en tres dias seguiria acumulando por detras
  // y el tope solo seria un numero pintado en la pantalla.
  if (estado.perdidos) {
    await asientaTope(db, usuario, estado.perdidos);
    estado = estadoSobres(usuario.alta, abiertos.n, Date.now(), extrasDe(usuario));
  }

  // La ultima que saco, para poder enseñarsela al volver en vez de un sobre
  // apagado y una carta en blanco.
  //
  // Sale de cartas y no de sobres porque hace falta saber si fue dorada, y
  // sobres guarda que carta toco pero no en que version. Sin esto una gold
  // se enseñaba aqui como normal, y desde que la coleccion cuenta solo
  // normales ademas saldria con una cuenta de copias que no es la suya.
  // El origen deja fuera las que llegaron por trueque: esas no son la
  // ultima que te salio.
  const ultima = await db.prepare(
    "SELECT num, gold FROM cartas WHERE usuario = ? AND origen = 'sobre' ORDER BY id DESC LIMIT 1"
  )
    .bind(usuario.id)
    .first();

  // Una sola lectura del reloj para las dos cuentas de abajo, que si no podrian
  // caer una a cada lado de la medianoche del 24 y no cuadrar entre si.
  const abiertas = seriesAbiertas(Date.now());

  return json({
    dentro: true,
    ultima: ultima ? ultima.num : null,
    ultimaGold: ultima ? ultima.gold === 1 : false,
    yo: { id: usuario.id, nombre: usuario.nombre, correo: usuario.correo },
    coleccion,
    golds,
    distintas: Object.keys(coleccion).length,
    esperan: esperan.n,
    retan: retan.n,
    amigan: amigan.n,
    duelo: enJuego.n > 0,
    // Las series que ya abrieron, con su nombre y su color, para que la pagina
    // pinte el selector de sobres sin saberse las reglas. Antes del 24 aqui
    // viene una sola y la pagina se comporta igual que siempre.
    series: abiertas,
    // De cuantas cartas se habla. Cuenta SOLO las de las series abiertas: si
    // dijera CARTAS.length contaria tambien las series que no han abierto, y la
    // coleccion se veria con huecos que nadie puede llenar todavia.
    total: abiertas.reduce((n, s) => n + s.cartas, 0),
    // Los de regalo que le quedan por abrir. La pagina solo mira si es
    // mayor que cero, para pintar el sobre de otro color.
    regalo: regaloPendiente(usuario),
    // Los ganados en duelos que le quedan por abrir. Como el de regalo, la
    // pagina solo mira si es mayor que cero, para pintar el sobre de naranja.
    duelosobre: dueloPendiente(usuario),
    ...estado,
    ahora: Date.now(),
  });
}

// Fundir repetidas en una STRICKE. Once copias normales de la misma carta: te
// quedas con la tuya y las otras diez se funden en una dorada.
//
// El numero sale de que el juego sigue despues del cumple. Con un sobre cada
// cuatro horas nadie junta once de nada antes del 23 (el record de la fiesta,
// con 53 jugadores, son cinco copias), y despues, a dos horas por sobre, se
// llega en un par de semanas. Es una puerta que se abre sola cuando el juego
// madura, no una que ya este abierta.
//
// Y da igual lo que diga la pagina: quien decide si tienes once es esto.
const FORJA = 11;

async function forja(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  let cuerpo;
  try {
    cuerpo = await request.json();
  } catch {
    return mal('No entendi la peticion.');
  }
  const num = String((cuerpo && cuerpo.num) || '');
  if (!CARTAS.some((c) => c.num === num)) return mal('Esa carta no existe.');

  const db = env.CUMPLE_DB;
  const ahora = Date.now();

  const { results } = await db.prepare(
    'SELECT id FROM cartas WHERE usuario = ? AND num = ? AND gold = 0 ORDER BY id DESC'
  )
    .bind(usuario.id, num)
    .all();
  if (results.length < FORJA) {
    return mal('Te faltan copias: hacen falta ' + FORJA + ' y tienes ' + results.length + '.', 409);
  }
  // Las mas nuevas. La primera que te toco se queda contigo.
  const funde = results.slice(0, FORJA - 1).map((f) => f.id);

  // Las dos sentencias van en un batch, que D1 corre como una transaccion, y
  // el orden no es casual:
  //
  // 1. El INSERT va PRIMERO, con la condicion de las once encima. Mete una
  //    fila con gold = 1, y esa no entra en el recuento de normales, asi que
  //    el DELETE de despues sigue viendo las once.
  // 2. El DELETE va por ids concretos, los que se leyeron arriba. Nada de
  //    contar dentro de su WHERE: SQLite puede volver a evaluar esa cuenta
  //    mientras borra, y entonces tras la primera fila ya no habria once y se
  //    quedaria a medias, con copias perdidas y sin dorada.
  //
  // Al reves no funcionaria, y es la parte que importa: borrando antes
  // quedaria una sola normal y el insert ya no encontraria las once.
  //
  // Dos peticiones a la vez no doblan nada: la transaccion las pone en fila y
  // la segunda ya solo ve una normal, asi que su condicion falla y sus ids ya
  // no existen. Por eso lo que decide si se forjo es lo que diga el batch, no
  // el recuento de antes, que para entonces puede ser mentira.
  const hecho = await db.batch([
    db.prepare(
      'INSERT INTO cartas (usuario, num, origen, obtenida, gold) ' +
      "SELECT ?, ?, 'forja', ?, 1 " +
      'WHERE (SELECT COUNT(*) FROM cartas WHERE usuario = ? AND num = ? AND gold = 0) >= ?'
    )
      .bind(usuario.id, num, ahora, usuario.id, num, FORJA),
    db.prepare(
      'DELETE FROM cartas WHERE usuario = ? AND gold = 0 AND id IN (' +
      funde.map(() => '?').join(',') + ')'
    )
      .bind(usuario.id, ...funde),
  ]);

  if (!hecho[0].meta.changes) return mal('Te quedaste sin copias que fundir.', 409);

  const coleccion = await coleccionDe(db, usuario.id);
  const golds = await goldsDe(db, usuario.id);
  return json({
    num,
    forjada: true,
    coleccion,
    golds,
    distintas: Object.keys(coleccion).length,
    total: cuantasHay(Date.now()),
  });
}


async function abreSobre(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  const db = env.CUMPLE_DB;
  const ahora = Date.now();

  // Que serie quiere abrir. Sin cuerpo, o con uno que no se puede leer, se
  // entiende la de siempre: asi una pestaña que lleve dias abierta con la
  // version vieja de la pagina sigue funcionando en vez de dar error.
  let serie = 'base';
  try {
    const cuerpo = await request.json();
    if (cuerpo && typeof cuerpo.serie === 'string') serie = cuerpo.serie;
  } catch {}

  // Y aqui es donde de verdad se decide. La pagina esconde la Expansion hasta
  // su hora, pero la hora del navegador la pone cada quien: el que valida es
  // esto. Mismo mensaje para "no existe" que para "todavia no abre", que si no
  // se puede averiguar que series vienen de camino.
  if (!serieAbierta(serie, ahora)) return mal('Ese sobre todavia no existe.', 400);

  // Cuantos lleva abiertos, que es lo que fija su ranura. Va DESPUES de validar
  // la serie: no hay por que tocar la base para contestar que esa serie no
  // existe todavia.
  const abiertos = await db.prepare('SELECT COUNT(*) AS n FROM sobres WHERE usuario = ?')
    .bind(usuario.id)
    .first();

  const estado = estadoSobres(usuario.alta, abiertos.n, ahora, extrasDe(usuario));

  if (estado.cerrado) return mal('Ya no quedan sobres.', 409);
  if (estado.listos < 1) return mal('Todavia no toca. Espera al siguiente sobre.', 425);

  const ranura = usuario.alta + abiertos.n;

  // DE QUE MONTON SALE. Un sobre de regalo o de batalla no es de ninguna serie:
  // reparte de todas las abiertas juntas. Uno de la ranura si es de una, la que
  // eligio en la pantalla.
  //
  // Esto solo MIRA lo que le queda, no gasta nada; gastarlo sigue estando mas
  // abajo, despues del INSERT, que es el que decide de verdad si el sobre se
  // abrio. Y el orden —primero los de regalo, luego los de batalla— es el mismo
  // de abajo y el mismo que pinta la pagina, asi que el sobre que se ve en la
  // pantalla es el que de verdad se abre.
  const eraRegalo = regaloPendiente(usuario) > 0;
  const eraDuelo = !eraRegalo && dueloPendiente(usuario) > 0;
  const suelto = eraRegalo || eraDuelo;
  const carta = suelto ? sorteaDe(montonAbierto(ahora)) : sortea(serie);

  // Y que serie se apunta en la fila. En los de la ranura, la del sobre. En los
  // sueltos no hay serie de sobre, asi que se apunta la de la carta que salio,
  // que es lo unico cierto.
  const serieFila = suelto ? carta.serie : serie;

  // El INSERT con la clave unica (usuario, ranura) es el que manda. Si llegan
  // dos peticiones a la vez, la segunda choca aqui y no reparte carta.
  try {
    await db.prepare('INSERT INTO sobres (usuario, ranura, carta, abierto, serie) VALUES (?, ?, ?, ?, ?)')
      .bind(usuario.id, ranura, carta.num, ahora, serieFila)
      .run();
  } catch {
    return mal('Ese sobre ya estaba abierto.', 409);
  }

  // Si le quedaban de regalo, este lo era: se gastan primero. Va DESPUES del
  // INSERT de arriba, que es el que decide de verdad si el sobre se abrio;
  // ponerlo antes gastaria un regalo en una peticion repetida que luego
  // choca y no reparte carta.
  //
  // El AND lo vuelve a comprobar en la base y no aqui: dos sobres a la vez
  // no pueden gastar el mismo regalo dos veces.
  if (eraRegalo) {
    await db.prepare(
      'UPDATE usuarios SET regalo_abierto = regalo_abierto + 1 ' +
      'WHERE id = ? AND regalo_abierto < regalo'
    )
      .bind(usuario.id)
      .run();
  }

  // Y si no era de regalo, mira si era de los ganados en duelos. Primero los
  // de regalo y luego estos, no por nada profundo: hay que elegir un orden y
  // asi el que ya estaba no cambia de comportamiento. El AND vuelve a
  // comprobarlo en la base, igual que arriba, para que dos sobres a la vez no
  // gasten el mismo premio dos veces.
  if (eraDuelo) {
    await db.prepare(
      'UPDATE duelo_premios SET abiertos = abiertos + 1 ' +
      'WHERE usuario = ? AND abiertos < ganados'
    )
      .bind(usuario.id)
      .run();
  }

  // La tirada del gold va aqui y no dentro de sortea(): sortea() la usa
  // tambien la prueba para contar como caen las rarezas, y mezclarle una
  // segunda tirada le cambiaria el sentido.
  const gold = esGold(carta.rareza);
  await db.prepare('INSERT INTO cartas (usuario, num, origen, obtenida, gold) VALUES (?, ?, ?, ?, ?)')
    .bind(usuario.id, carta.num, 'sobre', ahora, gold)
    .run();

  const coleccion = await coleccionDe(db, usuario.id);
  const golds = await goldsDe(db, usuario.id);
  const despues = estadoSobres(usuario.alta, abiertos.n + 1, ahora, extrasDe(usuario));

  return json({
    carta,
    // Para que la pagina pueda cantarlo en el momento. Sin esto te enterarias
    // de que te toco uno solo si despues abres la coleccion.
    gold: gold === 1,
    // Si la que salio es gold se cuenta contra tus golds y no contra tus
      // normales: son dos cuentas separadas y mezclarlas diria tonterias,
      // del estilo de cantar "NUEVA" por una dorada repetida solo porque no
      // tienes la normal.
      copias: (gold ? golds : coleccion)[carta.num] || 1,
    nueva: ((gold ? golds : coleccion)[carta.num] || 1) === 1,
    coleccion,
    golds,
    distintas: Object.keys(coleccion).length,
    total: cuantasHay(ahora),
    // Ya descontado el que se acaba de abrir, si este era de regalo.
    regalo: regaloPendiente(usuario) - (eraRegalo ? 1 : 0),
    duelosobre: dueloPendiente(usuario) - (eraDuelo ? 1 : 0),
    ...despues,
    ahora,
  });
}


// ------------------------------------------------------------- los trueques

// ---------------------------------------------------------------------------
// EL PERFIL
//
// Casi todo lo que enseña ya estaba guardado y repartido por el juego: las
// cartas, las STRICKES, las batallas ganadas, los trueques cerrados. Lo unico
// que hubo que añadir es el avatar. Por eso un perfil no cuesta casi nada de
// leer, que con D1 al 78% del tope diario no es un detalle.
//
// La coleccion de cada quien YA la ve todo el mundo desde que la pantalla de
// trueques pregunta "quien tiene esta carta". Esto no abre nada nuevo: lo
// junta en un sitio donde se entiende.
// ---------------------------------------------------------------------------

const NOMBRE_MAX = 24;

// Los colores que puede elegir uno para su perfil. Son los del propio sitio y
// no una rueda libre: sobre el fondo negro casi cualquier color elegido a mano
// sale ilegible, y estos ya estan probados en las cartas, los sobres y los
// elementos. El primero, el dorado, es el de siempre: quien no elija se queda
// con el, y por eso en la base se guarda NULL y no "#f0bf3f".
//
// Se guarda el color EN TEXTO y no su posicion: reordenar la lista le cambiaria
// el color a todo el mundo sin que nadie toque nada.
const COLORES = [
  '#f0bf3f', '#45f3ff', '#f9ccff', '#f58a20',
  '#8fd44a', '#55b8f0', '#6ee7a0', '#e06c6c',
];

// Desde que el nombre es unico hay tres sitios que lo escriben, y no todos
// pueden fallar igual:
//
//  - Donde la persona esta escribiendo su nombre a proposito (al pedir la
//    liga, al cambiarlo en su perfil, y el panel), se RECHAZA y se le dice.
//    Es lo unico honesto: eligio ese nombre.
//  - Donde el nombre llega solo (al canjear la liga, que puede ser horas
//    despues), se busca hueco con un numero detras. Fallar ahi dejaria a un
//    invitado sin entrar por algo que no puede ver ni arreglar, y eso es peor
//    que llamarse "Ana 2".
//
// El indice unico de la base es quien manda: estas comprobaciones son para dar
// un mensaje que se entienda, no para garantizar nada. Dos personas eligiendo
// el mismo nombre en el mismo segundo las corta el indice.
async function nombreTomado(db, nombre, excluye) {
  const f = await db
    .prepare('SELECT 1 AS si FROM usuarios WHERE lower(trim(nombre)) = lower(trim(?)) AND id <> ? LIMIT 1')
    .bind(nombre, excluye || 0)
    .first();
  return !!f;
}

async function nombreLibre(db, nombre) {
  if (!(await nombreTomado(db, nombre, 0))) return nombre;
  // El numero va dentro del limite de caracteres, que si no el recorte lo
  // tiraria y volveriamos a chocar.
  for (let n = 2; n <= 99; n++) {
    const cola = ' ' + n;
    const cabe = nombre.slice(0, NOMBRE_MAX - cola.length).trim() + cola;
    if (!(await nombreTomado(db, cabe, 0))) return cabe;
  }
  return nombre.slice(0, NOMBRE_MAX - 5).trim() + ' ' + Math.floor(Math.random() * 9000 + 1000);
}


// Los logros se calculan, no se guardan: no hay tabla que mantener ni fila que
// se pueda quedar a medias, y añadir uno nuevo se lo da de golpe a quien ya
// cumplia la condicion. Todos salen de las cuentas de abajo, sin una sola
// consulta de mas.
//
// 'serie' ata un logro a una serie que quiza no haya abierto. Mientras no
// abra, el logro NO SE ENSEÑA, ni siquiera bloqueado: un logro llamado
// "Expansion completa" en una pantalla publica cuenta que la Expansion existe
// y cuantas cartas trae, que es justo lo que las fechas estan escondiendo.
const LOGROS = [
  { id: 'primera',  nombre: 'Primera carta',      pista: 'Abre tu primer sobre.' },
  { id: 'diez',     nombre: 'Coleccionista',      pista: 'Diez cartas distintas.' },
  { id: 'abridor',  nombre: 'Abridor',            pista: 'Abre veinticinco sobres.' },
  { id: 'media',    nombre: 'Media Serie 31',     pista: 'Dieciseis cartas de la Serie 31.' },
  { id: 'serie31',  nombre: 'Serie 31 completa',  pista: 'Las treinta y una.' },
  { id: 'exp1',     nombre: 'Expansion completa', pista: 'Las veinticuatro.', serie: 'exp1' },
  { id: 'stricke',  nombre: 'Primera STRICKE',    pista: 'Consigue una carta dorada.' },
  { id: 'forjador', nombre: 'Forjador',           pista: 'Funde once copias en una STRICKE.' },
  { id: 'tratante', nombre: 'Tratante',           pista: 'Cierra un trueque.' },
  { id: 'mercader', nombre: 'Mercader',           pista: 'Cierra cinco trueques.' },
  { id: 'duelista', nombre: 'Primera victoria',   pista: 'Gana una batalla.' },
  { id: 'veterano', nombre: 'Veterano',           pista: 'Gana diez batallas.' },
  { id: 'campeon',  nombre: 'Campeon',            pista: 'Gana veinticinco batallas.' },
];

function cumpleLogro(id, c) {
  switch (id) {
    case 'primera':  return c.distintas >= 1;
    case 'diez':     return c.distintas >= 10;
    case 'abridor':  return c.sobres >= 25;
    case 'media':    return (c.porSerie.base || 0) >= 16;
    case 'serie31':  return (c.porSerie.base || 0) >= (c.deSerie.base || 0) && (c.deSerie.base || 0) > 0;
    case 'exp1':     return (c.porSerie.exp1 || 0) >= (c.deSerie.exp1 || 0) && (c.deSerie.exp1 || 0) > 0;
    case 'stricke':  return c.strickes >= 1;
    case 'forjador': return c.forjadas >= 1;
    case 'tratante': return c.trueques >= 1;
    case 'mercader': return c.trueques >= 5;
    case 'duelista': return c.batallas >= 1;
    case 'veterano': return c.batallas >= 10;
    case 'campeon':  return c.batallas >= 25;
    default:         return false;
  }
}

// El avatar vale si la carta existe, si su serie ya abrio y si es suya. Lo
// ultimo se comprueba aqui y no en la pagina: la pagina solo enseña lo que
// puede elegir, pero quien mande la peticion a mano podria pedir cualquiera, y
// un avatar de una carta que no tienes es presumir de lo que no es tuyo.
async function tieneCarta(db, usuario, num) {
  const f = await db
    .prepare('SELECT 1 AS si FROM cartas WHERE usuario = ? AND num = ? LIMIT 1')
    .bind(usuario, num)
    .first();
  return !!f;
}

// conCopias dice si en la respuesta va CUANTAS tiene de cada carta. Es un
// argumento y no algo que decida la pagina porque el perfil lo ve cualquiera:
// si el numero viaja siempre y solo se esconde al pintar, se lee abriendo la
// respuesta. Lo ven: tu mismo, y tus amigos desde que Rick lo pidio. Nadie mas.
async function juntaPerfil(db, fila, ahora, conCopias) {
  // Una sola pasada por las cartas de esa persona, que con el indice
  // cartas_usuario son solo las suyas. De aqui salen todas las cuentas.
  const { results: suyas } = await db
    .prepare('SELECT num, gold, origen FROM cartas WHERE usuario = ?')
    .bind(fila.id)
    .all();

  const normales = suyas.filter((c) => !c.gold);
  const distintas = new Set(normales.map((c) => c.num));
  const porSerie = {};
  for (const num of distintas) {
    const carta = CARTAS.find((c) => c.num === num);
    if (carta) porSerie[carta.serie] = (porSerie[carta.serie] || 0) + 1;
  }

  // Cuantas tiene cada serie ABIERTA. Las cerradas no se cuentan ni se
  // nombran, que si no la coleccion de cualquiera delataria el tamaño de lo
  // que viene.
  const deSerie = {};
  for (const s of seriesAbiertas(ahora)) deSerie[s.id] = s.cartas;

  const [sob, bat, tru] = await Promise.all([
    db.prepare('SELECT COUNT(*) AS n FROM sobres WHERE usuario = ?').bind(fila.id).first(),
    db.prepare("SELECT COUNT(*) AS n FROM duelos WHERE gana = ? AND estado = 'hecho'").bind(fila.id).first(),
    db.prepare("SELECT COUNT(*) AS n FROM trueques WHERE estado = 'hecho' AND (de = ? OR para = ?)")
      .bind(fila.id, fila.id).first(),
  ]);

  const c = {
    distintas: distintas.size,
    copias: normales.length,
    strickes: suyas.length - normales.length,
    forjadas: suyas.filter((x) => x.gold && x.origen === 'forja').length,
    sobres: sob.n,
    batallas: bat.n,
    trueques: tru.n,
    porSerie,
    deSerie,
  };

  // El avatar solo sale si su serie sigue abierta y la carta existe: una carta
  // de una serie que todavia no abre no puede asomar por aqui.
  let avatar = null;
  if (fila.avatar) {
    const carta = CARTAS.find((x) => x.num === fila.avatar);
    if (carta && serieAbierta(carta.serie, ahora)) {
      avatar = { num: carta.num, img: carta.img, alt: carta.alt, elemento: carta.elemento };
    }
  }

  return {
    id: fila.id,
    nombre: fila.nombre,
    desde: fila.creado,
    avatar,
    // El color lo ve todo el mundo, igual que el avatar: es parte de como se
    // presenta uno. Se comprueba contra la lista al salir y no solo al entrar,
    // para que quitar un color de la lista lo quite de los perfiles que ya lo
    // tuvieran, sin tener que tocar la base.
    color: COLORES.includes(fila.color) ? fila.color : null,
    // CUALES tiene, nunca CUANTAS DE CADA UNA. Es una peticion de Rick y aqui
    // esta la razon de que se cumpla en el servidor y no solo en la pantalla:
    // un numero que no sale de la base no se puede leer abriendo la respuesta.
    //
    // Importa porque el perfil es publico. Saber que a alguien le sobran tres
    // de la misma carta es informacion de negociacion: cambia lo que vale esa
    // carta en un trueque, y quien la mira no se entera de que la esta dando.
    // Lo que si se enseña es el total, que no delata ninguna carta concreta.
    tiene: [...distintas].sort(),
    // Cuantas de cada una. Solo para quien puede verlas; para el resto ni
    // siquiera va el campo, que un objeto vacio ya diria algo.
    copias: conCopias
      ? normales.reduce((cuenta, c) => {
          cuenta[c.num] = (cuenta[c.num] || 0) + 1;
          return cuenta;
        }, {})
      : undefined,
    cartas: {
      distintas: c.distintas,
      copias: c.copias,
      strickes: c.strickes,
      total: Object.values(deSerie).reduce((a, b) => a + b, 0),
    },
    series: seriesAbiertas(ahora).map((s) => ({
      id: s.id, nombre: s.nombre, color: s.color,
      tiene: porSerie[s.id] || 0, de: s.cartas,
    })),
    // Cuantos sobres ha abierto NO sale de aqui. La cuenta se sigue haciendo
    // arriba porque de ella vive el logro de Abridor, pero el numero se queda
    // en el servidor: lo que el logro dice es "paso de veinticinco", que es
    // una marca, no un historial de cuanto ha jugado alguien.
    batallas: c.batallas,
    trueques: c.trueques,
    logros: LOGROS
      .filter((l) => !l.serie || serieAbierta(l.serie, ahora))
      .map((l) => ({ id: l.id, nombre: l.nombre, pista: l.pista, hecho: cumpleLogro(l.id, c) })),
  };
}

async function perfil(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  const url = new URL(request.url);
  const pedido = url.searchParams.get('id');
  const id = pedido === null ? usuario.id : Number(pedido);
  if (!Number.isInteger(id) || id < 1) return mal('Peticion invalida.');

  const db = env.CUMPLE_DB;
  const fila = await db
    .prepare('SELECT id, nombre, creado, avatar, color, correo FROM usuarios WHERE id = ?')
    .bind(id)
    .first();
  // La maquina no tiene perfil: no es una persona. No colecciona ni abre
  // sobres, asi que no habria nada que enseñar.
  if (!fila || fila.correo === CORREO_MAQUINA) return mal('No encontramos a esa persona.', 404);

  // Si sois amigos. En el tuyo no se pregunta: ahi ya puedes verlo todo.
  const propio = fila.id === usuario.id;
  const lazo = propio ? null : await entreDos(db, usuario.id, fila.id);
  const amigo = !!lazo && lazo.estado === 'si';

  const datos = await juntaPerfil(db, fila, Date.now(), propio || amigo);
  datos.yo = propio;
  // Para que la pagina sepa si ofrecer dejar de ser amigo, y de paso si
  // enseñar las copias. Quien decide las dos cosas es el servidor.
  datos.amigo = amigo;
  // La lista de colores solo viaja en el tuyo: es para pintarte el selector, y
  // en el de otra persona no hay nada que elegir. Va desde aqui para que la
  // pantalla no tenga su propia copia que se quede vieja.
  if (datos.yo) datos.colores = COLORES;
  // El correo no sale de aqui ni en el perfil propio: la pagina no lo enseña y
  // asi no viaja por si acaso.
  return json(datos);
}

async function cambiaNombre(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  let cuerpo;
  try { cuerpo = await request.json(); } catch { return mal('Peticion invalida.'); }
  const nombre = String(cuerpo && cuerpo.nombre || '').trim().slice(0, NOMBRE_MAX);
  if (nombre.length < 2) return mal('Pon tu nombre, aunque sea el apodo.');

  const db = env.CUMPLE_DB;
  // Se mira antes para poder contestar algo que se entienda. La carrera entre
  // dos que eligen el mismo nombre a la vez la corta el indice unico, que es
  // quien manda de verdad; por eso el UPDATE va envuelto.
  const tomado = await db
    .prepare('SELECT 1 AS si FROM usuarios WHERE lower(trim(nombre)) = lower(trim(?)) AND id <> ? LIMIT 1')
    .bind(nombre, usuario.id)
    .first();
  if (tomado) return mal('Ya hay alguien con ese nombre. Ponle algo que te distinga.', 409);

  try {
    await db.prepare('UPDATE usuarios SET nombre = ? WHERE id = ?').bind(nombre, usuario.id).run();
  } catch {
    return mal('Ya hay alguien con ese nombre. Ponle algo que te distinga.', 409);
  }
  return json({ nombre });
}

async function cambiaAvatar(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  let cuerpo;
  try { cuerpo = await request.json(); } catch { return mal('Peticion invalida.'); }
  const num = cuerpo && cuerpo.num === null ? null : String(cuerpo && cuerpo.num || '');

  const db = env.CUMPLE_DB;
  if (num !== null) {
    const carta = CARTAS.find((c) => c.num === num);
    if (!carta || !serieAbierta(carta.serie, Date.now())) return mal('Esa carta no existe.', 400);
    if (!(await tieneCarta(db, usuario.id, num))) return mal('Esa carta no es tuya todavia.', 403);
  }
  await db.prepare('UPDATE usuarios SET avatar = ? WHERE id = ?').bind(num, usuario.id).run();
  return json({ avatar: num });
}

// El color del perfil. Solo los de la lista: lo que llegue de fuera no se
// guarda, aunque sea un color valido de CSS. Mandar null vuelve al dorado.
/* ===== los amigos =====
Una fila por pareja en `amigos`, con quien pidio en `de`. La amistad es mutua
al aceptarse, pero la peticion no lo es, asi que todas las consultas de amigos
miran los DOS lados: `(de = ? OR para = ?)`. */

// Como esta la cosa entre dos personas, mirando la fila venga de donde venga.
async function entreDos(db, uno, otro) {
  return db.prepare(
    'SELECT de, para, estado FROM amigos WHERE (de = ? AND para = ?) OR (de = ? AND para = ?)'
  ).bind(uno, otro, otro, uno).first();
}

async function misAmigos(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);
  const db = env.CUMPLE_DB;

  // Todo lo que te toca de amigos en una consulta: los que ya lo son, los que
  // te han pedido y los que esperas. Partirlo en tres costaria tres lecturas
  // de la misma tabla, y esto se pide cada vez que abres el panel.
  const { results } = await db.prepare(
    `SELECT a.de, a.para, a.estado, a.creado,
            u.id AS otro_id, u.nombre AS otro_nombre, u.avatar AS otro_avatar, u.color AS otro_color
       FROM amigos a
       JOIN usuarios u ON u.id = CASE WHEN a.de = ? THEN a.para ELSE a.de END
      WHERE (a.de = ? OR a.para = ?) AND a.estado <> 'no'
      ORDER BY u.nombre COLLATE NOCASE`
  ).bind(usuario.id, usuario.id, usuario.id).all();

  const amigos = [], recibidas = [], enviadas = [];
  for (const r of results || []) {
    // El avatar viaja como la carta entera, igual que en el perfil: la pagina
    // no tiene por que saber convertir un numero en una ilustracion.
    const carta = r.otro_avatar ? CARTAS.find((c) => c.num === r.otro_avatar) : null;
    const quien = {
      id: r.otro_id,
      nombre: r.otro_nombre,
      avatar: carta && serieAbierta(carta.serie, Date.now())
        ? { num: carta.num, img: carta.img, alt: carta.alt } : null,
      color: COLORES.includes(r.otro_color) ? r.otro_color : null,
      desde: r.creado,
    };
    if (r.estado === 'si') amigos.push(quien);
    else if (r.para === usuario.id) recibidas.push(quien);
    else enviadas.push(quien);
  }

  // Los nombres de todos, para el buscador de "pedir amistad". Van AQUI y no
  // pidiendo /gente, que para sacar estos sesenta nombres lee ademas la tabla
  // entera de cartas: es la consulta mas cara del sitio y la que mas pesa en el
  // tope diario de D1. Esto son sesenta filas de usuarios y nada mas.
  const { results: todos } = await db.prepare(
    `SELECT id, nombre FROM usuarios
      WHERE id <> ? AND correo <> ?
      ORDER BY nombre COLLATE NOCASE`
  ).bind(usuario.id, CORREO_MAQUINA).all();

  return json({ amigos, recibidas, enviadas, todos: todos || [] });
}

// ===== los avisos al telefono =====
//
// Solo estos servicios. Un endpoint es una direccion a la que el worker hace
// POST, asi que sin esta lista cualquiera con sesion podria registrar la suya
// y usar el sitio para mandar peticiones a donde quisiera. Son los cuatro que
// existen: Chrome y Android, Safari y iOS, Firefox, y Edge.
const PUSH_BUENOS = [
  'fcm.googleapis.com',
  'web.push.apple.com',
  'updates.push.services.mozilla.com',
];
const PUSH_SUFIJOS = ['.push.apple.com', '.notify.windows.com', '.googleapis.com'];

function endpointVale(e) {
  let u;
  try { u = new URL(e); } catch { return false; }
  if (u.protocol !== 'https:') return false;
  if (e.length > 700) return false;
  if (PUSH_BUENOS.indexOf(u.hostname) >= 0) return true;
  return PUSH_SUFIJOS.some((s) => u.hostname.endsWith(s));
}

// Manda un aviso al telefono de alguien, si lo tiene activado.
//
// NO SE ESPERA A QUE LLEGUE. El aviso es un extra y la respuesta de la pagina
// no puede quedarse colgada mientras un servicio de push ajeno se lo piensa:
// quien propone un intercambio veria la rueda girando por algo que no es suyo.
// Por eso va en waitUntil, que lo deja corriendo despues de contestar.
//
// Y no tira nunca: si falla, falla el aviso, no la jugada.
async function avisa(env, ctx, aQuien, aviso) {
  if (!env.VAPID_PRIVADA || !env.VAPID_PUBLICA) return;
  if (!aQuien) return;

  const tarea = (async () => {
    try {
      const db = env.CUMPLE_DB;
      const { results } = await db
        .prepare('SELECT endpoint, p256dh, auth FROM avisos WHERE usuario = ?')
        .bind(aQuien)
        .all();
      if (!results || !results.length) return;

      const texto = JSON.stringify(aviso);
      const muertos = [];
      for (const s of results) {
        const codigo = await mandaPush(s, texto, env);
        // 404 y 410 quieren decir "esa suscripcion ya no existe": desinstalo
        // la app, limpio los datos del navegador o quito el permiso. Se borran
        // o se quedarian para siempre haciendo un envio fallido cada vez.
        if (codigo === 404 || codigo === 410) muertos.push(s.endpoint);
      }
      if (muertos.length) {
        await db
          .prepare(
            'DELETE FROM avisos WHERE endpoint IN (' +
              muertos.map(() => '?').join(',') + ')'
          )
          .bind(...muertos)
          .run();
      }
    } catch {
      // Sin avisos se juega igual.
    }
  })();

  if (ctx && ctx.waitUntil) ctx.waitUntil(tarea);
  else await tarea;
}

// Como se llama una carta en un aviso. El aviso lo lee una persona en la
// pantalla de bloqueo, no la fuente del juego, asi que aqui si valen acentos:
// los que no caben son los de Press Start 2P, que no se usa fuera de la web.
function nombraCarta(num, gold) {
  const c = POR_NUM.get(num);
  if (!c) return gold ? 'una STRICKE' : 'una carta';
  return (gold ? 'la STRICKE ' : 'la ') + 'No.' + num + ' ' + c.nombre;
}

// La clave publica con la que el navegador se suscribe. Es publica de verdad:
// con ella solo se puede comprobar una firma, no hacerla.
function clavePush(env) {
  return json({ clave: env.VAPID_PUBLICA || null });
}

async function apuntaAvisos(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  let cuerpo;
  try { cuerpo = await request.json(); } catch { return mal('Peticion invalida.'); }
  const endpoint = cuerpo && typeof cuerpo.endpoint === 'string' ? cuerpo.endpoint : '';
  const p256dh = cuerpo && typeof cuerpo.p256dh === 'string' ? cuerpo.p256dh : '';
  const auth = cuerpo && typeof cuerpo.auth === 'string' ? cuerpo.auth : '';

  if (!endpointVale(endpoint)) return mal('Peticion invalida.');
  // Longitudes de las claves: 65 bytes y 16 bytes en base64url. Se comprueban
  // para no guardar basura que luego falle en cada envio sin decir por que.
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(p256dh)) return mal('Peticion invalida.');
  if (!/^[A-Za-z0-9_-]{16,32}$/.test(auth)) return mal('Peticion invalida.');

  // REPLACE y no INSERT: al volver a suscribirse el navegador manda el mismo
  // endpoint, y sin esto se acumularian filas muertas de la misma persona.
  // Tambien cambia de dueño si el aparato lo usa otro invitado, que en una
  // fiesta pasa.
  await env.CUMPLE_DB
    .prepare(
      'INSERT OR REPLACE INTO avisos (endpoint, usuario, p256dh, auth, creado)' +
        ' VALUES (?, ?, ?, ?, ?)'
    )
    .bind(endpoint, usuario.id, p256dh, auth, Date.now())
    .run();

  return json({ estado: 'activado' });
}

async function quitaAvisos(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  let cuerpo;
  try { cuerpo = await request.json(); } catch { return mal('Peticion invalida.'); }
  const endpoint = cuerpo && typeof cuerpo.endpoint === 'string' ? cuerpo.endpoint : '';
  if (!endpoint) return mal('Peticion invalida.');

  // Atado al usuario: nadie puede dar de baja el aparato de otro aunque sepa
  // su endpoint.
  await env.CUMPLE_DB
    .prepare('DELETE FROM avisos WHERE endpoint = ? AND usuario = ?')
    .bind(endpoint, usuario.id)
    .run();

  return json({ estado: 'apagado' });
}

async function pideAmigo(request, env, ctx) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  let cuerpo;
  try { cuerpo = await request.json(); } catch { return mal('Peticion invalida.'); }
  const id = Number(cuerpo && cuerpo.id);
  if (!Number.isInteger(id) || id < 1) return mal('Peticion invalida.');
  if (id === usuario.id) return mal('No puedes pedirtelo a ti.', 400);

  const db = env.CUMPLE_DB;
  const otro = await db.prepare('SELECT id, correo FROM usuarios WHERE id = ?').bind(id).first();
  // La maquina contesta lo mismo que alguien que no existe: no es una persona
  // y no hace falta confirmar que esta ahi.
  if (!otro || otro.correo === CORREO_MAQUINA) return mal('No encontramos a esa persona.', 404);

  const ahora = Date.now();
  const ya = await entreDos(db, usuario.id, id);
  if (ya && ya.estado === 'si') return json({ estado: 'si' });
  // Si ya te lo habia pedido la otra persona, pedirselo tu es decir que si.
  // Dos peticiones cruzadas que se quedan las dos pendientes es un cepo: cada
  // uno ve que ya lo pidio y ninguno ve nada que contestar.
  if (ya && ya.estado === 'pendiente' && ya.para === usuario.id) {
    await db.prepare("UPDATE amigos SET estado = 'si', movido = ? WHERE de = ? AND para = ?")
      .bind(ahora, id, usuario.id).run();
    // El otro lo habia pedido y nunca le dijeron que si: se entera por aqui.
    await avisa(env, ctx, id, {
      t: 'Ya son amigos',
      c: usuario.nombre + ' acepto tu solicitud',
      g: 'ami'
    });
    return json({ estado: 'si' });
  }
  if (ya && ya.estado === 'pendiente') return json({ estado: 'pendiente' });

  // Reescribe la fila: asi un "no" de antes no deja a nadie sin poder volver a
  // pedirlo, que es como se arregla un no dado sin querer.
  await db.prepare(
    `INSERT INTO amigos (de, para, estado, creado, movido) VALUES (?, ?, 'pendiente', ?, ?)
       ON CONFLICT (de, para) DO UPDATE SET estado = 'pendiente', creado = ?, movido = ?`
  ).bind(usuario.id, id, ahora, ahora, ahora, ahora).run();
  await avisa(env, ctx, id, {
    t: 'Solicitud de amistad',
    c: usuario.nombre + ' quiere ser tu amigo',
    g: 'ami'
  });
  return json({ estado: 'pendiente' });
}

// Dejar de ser amigo. BORRA la fila, no la deja en 'no': dejar de serlo no es
// rechazar a nadie, y con la fila fuera cualquiera de los dos puede volver a
// pedirlo sin arrastrar un historial que no le importa a nadie.
async function quitaAmigo(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  let cuerpo;
  try { cuerpo = await request.json(); } catch { return mal('Peticion invalida.'); }
  const id = Number(cuerpo && cuerpo.id);
  if (!Number.isInteger(id) || id < 1) return mal('Peticion invalida.');

  // Cualquiera de los dos lados: no importa quien lo pidio en su dia.
  const r = await env.CUMPLE_DB
    .prepare(
      `DELETE FROM amigos
        WHERE estado = 'si' AND ((de = ? AND para = ?) OR (de = ? AND para = ?))`
    )
    .bind(usuario.id, id, id, usuario.id)
    .run();
  const fuera = r && r.meta ? r.meta.changes : 0;
  if (!fuera) return mal('No erais amigos.', 404);
  return json({ estado: 'fuera' });
}

async function respondeAmigo(request, env, ctx) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  let cuerpo;
  try { cuerpo = await request.json(); } catch { return mal('Peticion invalida.'); }
  const id = Number(cuerpo && cuerpo.id);
  if (!Number.isInteger(id) || id < 1) return mal('Peticion invalida.');
  const si = cuerpo.si === true;

  // Solo contesta quien recibio: la fila tiene que ir del otro hacia ti. Que
  // el que pide pueda "aceptar" su propia peticion seria regalarse amigos.
  const db = env.CUMPLE_DB;
  const fila = await db
    .prepare("SELECT de FROM amigos WHERE de = ? AND para = ? AND estado = 'pendiente'")
    .bind(id, usuario.id).first();
  if (!fila) return mal('Esa solicitud ya no esta.', 404);

  await db.prepare('UPDATE amigos SET estado = ?, movido = ? WHERE de = ? AND para = ?')
    .bind(si ? 'si' : 'no', Date.now(), id, usuario.id).run();
  // Solo cuando es que si. Un "no" no se avisa: decirle a alguien que le
  // dijeron que no es una crueldad que no hace falta.
  if (si) {
    await avisa(env, ctx, id, {
      t: 'Ya son amigos',
      c: usuario.nombre + ' acepto tu solicitud',
      g: 'ami'
    });
  }
  return json({ estado: si ? 'si' : 'no' });
}

async function cambiaColor(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  let cuerpo;
  try { cuerpo = await request.json(); } catch { return mal('Peticion invalida.'); }
  const pedido = cuerpo && cuerpo.color;
  const color = pedido === null || pedido === undefined || pedido === '' ? null : String(pedido);
  if (color !== null && !COLORES.includes(color)) return mal('Ese color no existe.', 400);

  await env.CUMPLE_DB
    .prepare('UPDATE usuarios SET color = ? WHERE id = ?')
    .bind(color, usuario.id)
    .run();
  return json({ color });
}

async function gente(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  // Quien tiene que, para poder pedirle. Se enseña el nombre y el conteo, no
  // el correo de nadie.
  // Solo los nombres. Antes esto hacia LEFT JOIN con cartas y agrupaba, o sea
  // que leia la tabla entera de cartas en cada llamada para sacar tres numeros:
  // copias, distintas y tiene. De esos, distintas y tiene no los usaba nadie, y
  // copias sale de la consulta de abajo sumando. Con 57 invitados y 1133 cartas
  // eran 1190 filas leidas por llamada en vez de 57, y esto solo era el 34% del
  // gasto diario de D1 de la cuenta.
  // La maquina se queda fuera: no se le puede ofrecer un cambio, y en la lista
  // de rivales del duelo tampoco pinta nada, que tiene su propio boton.
  const { results } = await env.CUMPLE_DB.prepare(
    `SELECT id, nombre FROM usuarios
      WHERE id <> ? AND correo <> ?
      ORDER BY nombre COLLATE NOCASE`
  )
    .bind(usuario.id, CORREO_MAQUINA)
    .all();

  // Quien tiene que. Desde que no hace falta tener una carta repetida para
  // darla, la pantalla pregunta al reves: eliges primero la carta que buscas y
  // luego sale quien la tiene. Eso solo se puede contestar sabiendo que tiene
  // cada uno.
  //
  // Y eso enseña mas de lo que se enseñaba antes, a sabiendas: hasta ahora
  // esto solo decia si la carta que ibas a ofrecer le servia al otro, sin
  // contar el resto de su coleccion. Con el flujo nuevo no hay forma de no
  // contarla. Lo que sigue sin salir de aqui es el correo de nadie.
  const { results: suyas } = await env.CUMPLE_DB.prepare(
    `SELECT usuario, num, COUNT(*) AS copias, SUM(gold) AS golds
       FROM cartas WHERE usuario <> ?
      GROUP BY usuario, num`
  )
    .bind(usuario.id)
    .all();

  // Las dos versiones van por separado y nunca sumadas: se cambian las dos,
  // pero cada una solo con las de su clase, asi que mezclarlas aqui acabaria
  // ofreciendo una dorada por una normal.
  const suCarta = {}, suGold = {};
  // copias es cuantas tiene en total, contando repetidas y doradas. La pagina
  // solo mira si pasa de cero, para no ofrecerle un cambio a quien no tiene
  // nada todavia.
  const cuantas = {};
  for (const f of suyas) {
    const golds = f.golds || 0;
    const normales = f.copias - golds;
    cuantas[f.usuario] = (cuantas[f.usuario] || 0) + f.copias;
    if (normales > 0) (suCarta[f.usuario] ||= {})[f.num] = normales;
    if (golds > 0) (suGold[f.usuario] ||= {})[f.num] = golds;
  }

  return json({
    gente: results.map((u) => ({
      id: u.id,
      nombre: u.nombre,
      copias: cuantas[u.id] || 0,
      cartas: suCarta[u.id] || {},
      strickes: suGold[u.id] || {},
    })),
  });
}

async function creaTrueque(request, env, ctx) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  let cuerpo;
  try {
    cuerpo = await request.json();
  } catch {
    return mal('Peticion invalida.');
  }

  const para = parseInt(cuerpo.para, 10);
  const ofrece = String(cuerpo.ofrece || '');
  const pide = String(cuerpo.pide || '');
  // Un trueque es entero de normales o entero de STRICKES. Una sola bandera
  // para las dos cartas y no una por lado: asi no hay forma de expresar
  // "mi dorada por tu normal", que es justo lo que no se quiere. La regla no
  // se comprueba, es que no cabe.
  const gold = cuerpo.gold === true ? 1 : 0;

  if (!Number.isInteger(para) || para === usuario.id) return mal('Elige a quien le propones.');
  if (!POR_NUM.has(ofrece) || !POR_NUM.has(pide)) return mal('Esa carta no existe.');
  if (ofrece === pide) return mal('Esa es la misma carta.');

  const db = env.CUMPLE_DB;
  const otro = await db.prepare('SELECT id, nombre FROM usuarios WHERE id = ?').bind(para).first();
  if (!otro) return mal('Ese invitado no existe.');

  // Basta con tenerla. Ya no hace falta que este repetida, ni de este lado ni
  // del otro.
  //
  // Eso tiene precio y queda dicho aqui: se puede dar la unica copia que
  // tienes y quedarte en 30 de 31. La regla de las repetidas existia justo
  // para que eso no pasara por accidente. Es una decision de Rick, tomada
  // sabiendolo. La pantalla marca cual es tu unica copia, pero solo avisa:
  // quien decide es esto, y esto deja hacerlo.
  //
  // Lo que no se ha tocado es la version: una STRICKE sigue cambiandose solo
  // por otra STRICKE, y eso no se comprueba aqui, es que el trueque guarda
  // una sola bandera para las dos cartas y uno mezclado no se puede escribir.
  const mias = await db.prepare(
    'SELECT COUNT(*) AS n FROM cartas WHERE usuario = ? AND num = ? AND gold = ?'
  )
    .bind(usuario.id, ofrece, gold)
    .first();
  if (mias.n < 1) return mal(gold ? 'No tienes esa STRICKE.' : 'No tienes esa carta.');

  // Y el otro tiene que tenerla en la misma version. El gold = ? es lo que
  // impide que una oferta se acepte aqui y reviente despues al ir a mover una
  // copia que no existe en esa version.
  const suyas = await db.prepare(
    'SELECT COUNT(*) AS n FROM cartas WHERE usuario = ? AND num = ? AND gold = ?'
  )
    .bind(para, pide, gold)
    .first();
  if (suyas.n < 1) {
    return mal(gold ? 'Esa persona no tiene esa STRICKE.' : 'Esa persona no tiene esa carta.');
  }

  const abiertos = await db.prepare(
    "SELECT COUNT(*) AS n FROM trueques WHERE de = ? AND estado = 'abierto'"
  )
    .bind(usuario.id)
    .first();
  if (abiertos.n >= TOPE_OFERTAS) return mal('Tienes demasiadas ofertas sin responder.');

  const r = await db.prepare(
    `INSERT INTO trueques (de, para, ofrece, pide, estado, creado, gold)
     VALUES (?, ?, ?, ?, 'abierto', ?, ?) RETURNING id`
  )
    .bind(usuario.id, para, ofrece, pide, Date.now(), gold)
    .first();

  // El grupo 'tru' hace que un aviso nuevo de intercambio sustituya al
  // anterior en la pantalla en vez de apilarse: quien juega mucho se
  // encontraria veinte iguales.
  await avisa(env, ctx, para, {
    t: 'Te proponen un intercambio',
    c: usuario.nombre + ' quiere ' + nombraCarta(pide, gold),
    g: 'tru',
    u: '/tcg/'
  });

  return json({ id: r.id, hecho: true });
}

async function misTrueques(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  // Dos consultas y no una: los abiertos se ordenan por cuando se crearon y
  // los cerrados por cuando se resolvieron, que es lo que interesa de cada uno.
  //
  // Hasta ahora esto solo devolvia los abiertos, asi que un trueque desaparecia
  // de la pantalla en cuanto se cerraba y no habia modo de saber como acabo. El
  // peor caso era el 'caducado': la oferta se cae sola cuando una de las dos
  // cartas se va en otro trueque, sin que nadie la rechace, y se esfumaba.
  const db = env.CUMPLE_DB;
  const campos = `t.id, t.de, t.para, t.ofrece, t.pide, t.estado, t.creado, t.resuelto, t.gold,
                  ud.nombre AS de_nombre, up.nombre AS para_nombre`;
  const de = (donde, orden, tope) =>
    db.prepare(
      `SELECT ${campos}
         FROM trueques t
         JOIN usuarios ud ON ud.id = t.de
         JOIN usuarios up ON up.id = t.para
        WHERE (t.de = ? OR t.para = ?) AND ${donde}
        ORDER BY ${orden} DESC
        LIMIT ${tope}`
    ).bind(usuario.id, usuario.id);

  const [abiertos, cerrados] = await db.batch([
    de("t.estado = 'abierto'", 't.creado', 60),
    de("t.estado <> 'abierto'", 't.resuelto', 20),
  ]);

  return json({
    recibidos: abiertos.results.filter((t) => t.para === usuario.id),
    enviados: abiertos.results.filter((t) => t.de === usuario.id),
    // 'mia' dice si la propuesta la hizo quien pregunta. Hace falta para
    // contarlo bien: 'ofrece' es siempre la carta de quien propuso y 'pide' la
    // del otro, asi que sin saber de que lado estas no se sabe quien dio que.
    // Se manda este booleano y no el id del usuario, que no pinta nada aqui.
    historial: cerrados.results.map((t) => ({ ...t, mia: t.de === usuario.id })),
  });
}

async function respondeTrueque(request, env, ctx) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  let cuerpo;
  try {
    cuerpo = await request.json();
  } catch {
    return mal('Peticion invalida.');
  }
  const id = parseInt(cuerpo.id, 10);
  const acepta = cuerpo.acepta === true;
  if (!Number.isInteger(id)) return mal('Falta la oferta.');

  const db = env.CUMPLE_DB;
  const t = await db.prepare('SELECT * FROM trueques WHERE id = ?').bind(id).first();
  if (!t || t.estado !== 'abierto') return mal('Esa oferta ya no esta abierta.', 409);

  const ahora = Date.now();

  // El que la mando puede cancelarla; el que la recibe, aceptarla o rechazarla.
  if (t.de === usuario.id) {
    await db.prepare("UPDATE trueques SET estado = 'cancelado', resuelto = ? WHERE id = ? AND estado = 'abierto'")
      .bind(ahora, id)
      .run();
    return json({ estado: 'cancelado' });
  }
  if (t.para !== usuario.id) return mal('Esa oferta no es tuya.', 403);

  if (!acepta) {
    await db.prepare("UPDATE trueques SET estado = 'rechazado', resuelto = ? WHERE id = ? AND estado = 'abierto'")
      .bind(ahora, id)
      .run();
    await avisa(env, ctx, t.de, {
      t: 'No quisieron cambiar',
      c: usuario.nombre + ' rechazo tu oferta por ' + nombraCarta(t.pide, t.gold),
      g: 'tru'
    });
    return json({ estado: 'rechazado' });
  }

  // Entre que se propuso y que se acepto, cualquiera de los dos pudo cambiar
  // esa carta con alguien mas. Se vuelve a comprobar aqui.
  // La version va en la consulta, no solo al proponer: entre una cosa y la
  // otra la copia pudo irse en otro trueque y quedar solo la de la otra
  // version, y sin esto el ORDER BY id agarraria esa y la mandaria fuera. Un
  // trueque de normales moviendo una STRICKE es el peor fallo posible aqui.
  const suya = await db.prepare(
    'SELECT id FROM cartas WHERE usuario = ? AND num = ? AND gold = ? ORDER BY id LIMIT 1'
  )
    .bind(t.de, t.ofrece, t.gold)
    .first();
  const mia = await db.prepare(
    'SELECT id FROM cartas WHERE usuario = ? AND num = ? AND gold = ? ORDER BY id LIMIT 1'
  )
    .bind(t.para, t.pide, t.gold)
    .first();

  if (!suya || !mia) {
    await db.prepare("UPDATE trueques SET estado = 'caducado', resuelto = ? WHERE id = ?")
      .bind(ahora, id)
      .run();
    return mal('Alguna de las dos cartas ya cambio de dueño.', 409);
  }

  // Las tres en un batch: D1 lo corre como una transaccion, asi que no hay
  // forma de que una carta se mueva y la otra no.
  await db.batch([
    db.prepare("UPDATE cartas SET usuario = ?, origen = 'trueque', obtenida = ? WHERE id = ?")
      .bind(t.para, ahora, suya.id),
    db.prepare("UPDATE cartas SET usuario = ?, origen = 'trueque', obtenida = ? WHERE id = ?")
      .bind(t.de, ahora, mia.id),
    db.prepare("UPDATE trueques SET estado = 'hecho', resuelto = ? WHERE id = ? AND estado = 'abierto'")
      .bind(ahora, id),
  ]);

  // Cualquier otra oferta que dependiera de esas dos copias ya no se sostiene.
  //
  // El gold = ? acota la barrida a la misma version: mover una carta normal no
  // tiene por que tumbar una oferta por la dorada de ese mismo numero, que son
  // copias distintas y la dorada sigue donde estaba.
  await db.prepare(
    `UPDATE trueques SET estado = 'caducado', resuelto = ?
      WHERE estado = 'abierto' AND id <> ? AND gold = ?
        AND ((de = ? AND ofrece = ?) OR (de = ? AND ofrece = ?)
          OR (para = ? AND pide = ?) OR (para = ? AND pide = ?))`
  )
    .bind(ahora, id, t.gold, t.de, t.ofrece, t.para, t.pide, t.de, t.ofrece, t.para, t.pide)
    .run();

  // Al que propuso: es el unico que no estaba mirando cuando paso.
  await avisa(env, ctx, t.de, {
    t: 'Intercambio hecho',
    c: usuario.nombre + ' te dio ' + nombraCarta(t.pide, t.gold),
    g: 'tru'
  });

  return json({ estado: 'hecho' });
}

// ------------------------------------------------------- el panel de Rick

// El admin es un unico correo, y aqui va su SHA-256 y no la direccion en
// claro: este repositorio es publico y un correo escrito en el codigo lo
// recogen los rastreadores de spam en cuestion de dias. Comparar el hash hace
// exactamente lo mismo y se puede auditar en git sin publicar nada.
//
// ---------------------------------------------------------------------------
// EL DUELO
//
// Rueda de tres, la de toda la vida: la planta puede con el agua, el agua
// apaga el fuego y el fuego quema la planta. Cada elemento gana a uno y pierde
// contra otro, asi que ninguno es el bueno.
//
// Se eligio esta y no una inventada por una razon sola: no hay que explicarla.
// Quien llega a la fiesta y abre el panel ya sabe quien gana a quien.
//
// Esto es lo que hace que una carta de una estrella pueda con una de cinco: el
// numero solo decide cuando los dos elementos son el mismo. Si el poder
// mandara siempre, el que abrio mas sobres ganaria sin jugar, y la mitad del
// catalogo no se sacaria nunca de la mano.
const GANA_A = { PLANTA: 'AGUA', AGUA: 'FUEGO', FUEGO: 'PLANTA' };

// Cartas en la mano y rondas que hay que ganar.
const MANO = 5;
const DUELO_GANA = 3;

// Un duelo que nadie toca en diez minutos se cae solo. Sin esto, quien se
// guarda el telefono a media partida deja al otro mirando la pantalla, y
// ademas bloqueado: solo se puede tener un duelo en juego a la vez.
const DUELO_CADUCA = 10 * 60 * 1000;

// Retos sin responder que puedes tener a la vez. Mas bajo que el de las
// ofertas porque un reto se contesta en el momento, no se deja para luego.
const TOPE_RETOS = 5;

// Quien gana la ronda: 'a', 'b' o null si es empate.
//
// Solo se juega con normales. Una STRICKE vale de 6 a 10 y ganaria todos los
// desempates de su elemento sin que el rival pueda hacer nada; dejarlas fuera
// mantiene el duelo entre cartas comparables y les deja su papel, que es ser
// la pieza de coleccion. Por eso aqui la rareza es la del catalogo y nunca se
// le suman los cinco de la version dorada.
function ganaRonda(a, b) {
  const ca = POR_NUM.get(a);
  const cb = POR_NUM.get(b);
  if (!ca || !cb) return null;
  if (ca.elemento !== cb.elemento) {
    return GANA_A[ca.elemento] === cb.elemento ? 'a' : 'b';
  }
  if (ca.rareza === cb.rareza) return null;
  return ca.rareza > cb.rareza ? 'a' : 'b';
}

// Si entre las cartas ganadas hay tres que cierran la partida: tres del mismo
// elemento, o una de cada uno.
//
// Lo que queda fuera es justo el dos-y-uno, y es la regla entera del juego:
// ganar tres rondas no basta, tienen que ganarse repartidas. Sin esto, el que
// tiene seis cartas de un elemento arrasa y nadie necesita cambiar ninguna.
function cierra(nums) {
  const cuenta = { PLANTA: 0, AGUA: 0, FUEGO: 0 };
  for (const n of nums) {
    const c = POR_NUM.get(n);
    if (c) cuenta[c.elemento]++;
  }
  const hayTresIguales = Object.values(cuenta).some((n) => n >= DUELO_GANA);
  const hayUnaDeCada = Object.values(cuenta).every((n) => n >= 1);
  return hayTresIguales || hayUnaDeCada;
}

// Reparte cartas de la coleccion de alguien, sin repetir copia: si tienes
// cuatro Desayunos puedes llevar hasta cuatro en la mano, y si tienes una sola
// carta llevas esa sola. Las que ya estan en la mano no se vuelven a sacar.
//
// Se roba de la coleccion entera y no de un mazo que se gaste: la coleccion no
// se toca, no se pierde nada jugando. Si se acaba lo que queda fuera de la
// mano, se vuelve a barajar desde el principio, que un duelo largo no se
// quede sin cartas.
// Cuantos sobres le debe ganar duelos, apuntado en duelo_premios.
//
// Se recuenta ENTERO desde los duelos en vez de ir sumando de uno en uno. Es
// una consulta mas, y a cambio no se puede descuadrar: llamarla dos veces por
// la misma victoria no regala un sobre de mas, y si alguna vez se deja de
// llamar, la siguiente victoria recupera la cuenta sola. Con un contador que
// solo sube, cualquiera de esas dos cosas se queda mal para siempre.
//
// El WHERE del final es el que impide que baje. No deberia bajar nunca, pero
// si algun dia se borra un duelo ya jugado, el invitado no se queda debiendo
// un sobre que a lo mejor ya abrio.
// La maquina: el rival de VS CPU. Se busca por correo y no por un id fijo,
// porque pinchar un id a mano moveria la secuencia de AUTOINCREMENT y los
// invitados nuevos empezarian a numerarse detras de ella.
const CORREO_MAQUINA = 'maquina@jrhm.local';
let MAQ_ID = null;

async function idMaquina(db) {
  if (MAQ_ID !== null) return MAQ_ID;
  const f = await db.prepare('SELECT id FROM usuarios WHERE correo = ?').bind(CORREO_MAQUINA).first();
  // Solo se recuerda si existe: si todavia no se ha corrido el esquema nuevo,
  // se vuelve a preguntar la proxima vez en vez de quedarse con que no hay.
  if (f) MAQ_ID = f.id;
  return f ? f.id : null;
}

// SE OLVIDA DEL ID CUANDO RESULTA QUE NO EXISTE.
//
// Guardarlo en memoria ahorra una lectura por peticion, y con la base al 78%
// de su tope eso vale la pena. Pero si la fila deja de tener ese id —una base
// restaurada, un borrado— el worker seguiria mandando a todo el mundo a retar
// a un id muerto: el VS CPU contestaria 'Ese invitado no existe' y no habria
// manera de arreglarlo desde fuera, solo esperar a que el worker se reciclara
// solo. Olvidarlo cuesta una lectura y SOLO cuando algo ya ha fallado.
function olvidaMaquina() {
  MAQ_ID = null;
}

// EL RESPALDO, no el reparto de siempre: la maquina juega con la coleccion
// del rival (ver reparte). Esto solo se usa cuando no hay rival a quien
// copiar, o cuando el rival se quedo sin cartas a media partida, porque una
// mano vacia cuelga la partida y eso seria peor. Sin repetir dentro de la
// misma mano, igual que las de verdad.
//
// SOLO DE SERIES ABIERTAS, y esto no es un detalle. El catalogo que recibe el
// navegador trae nada mas lo abierto, asi que una carta de una serie que aun
// no sale no existe para la pantalla del jugador: sale un "?" sin elemento ni
// estrellas, y sin elemento no se puede contar cuanto le falta al rival para
// cerrar. El 23 dic 2026, con la Expansion 1 todavia sin abrir, 19 de las 25
// batallas contra la maquina se jugaron asi y la gente lo conto como que la
// maquina ganaba sin cumplir las condiciones. Las cumplia; no se veia.
//
// Entre personas no pasaba: las cartas de una persona salen de su coleccion y
// de una serie cerrada no hay cartas.
function reparteMaquina(mano, cuantas) {
  const ahora = Date.now();
  const quedan = CARTAS.filter((c) => serieAbierta(c.serie, ahora))
    .map((c) => c.num)
    .filter((n) => mano.indexOf(n) < 0);
  const sale = [];
  for (let i = 0; i < cuantas && quedan.length; i++) {
    const j = Math.floor(Math.random() * quedan.length);
    sale.push(quedan[j]);
    quedan.splice(j, 1);
  }
  return sale;
}

// Lo que juega: una de su mano, al azar. No mira la carta que le acabas de
// poner, que esta boca abajo, asi que decide con la misma informacion que
// tendrias tu. Y juega con tu misma coleccion, asi que en los empates del
// mismo elemento —que los gana la de mas estrellas— no parte con ventaja.
// Quita de una mano lo que la pantalla del rival no sabria dibujar y rellena
// el hueco con algo que si. Es para las partidas que ya estaban empezadas
// cuando se arreglo lo de arriba, y para el dia que una serie se cierre.
//
// RELLENA, no se limita a quitar: una mano vacia dejaria a la maquina sin
// carta que poner, y la partida colgada esperando para siempre una jugada que
// no llega. Eso seria peor que el problema que arregla.
async function manoVisible(db, mano, rival) {
  const ahora = Date.now();
  const vale = mano.filter((n) => {
    const c = POR_NUM.get(n);
    return c && serieAbierta(c.serie, ahora);
  });
  if (vale.length === mano.length) return mano;
  // El hueco se rellena de la coleccion del rival, como todo lo que juega la
  // maquina. Si de ahi no saliera nada —te borraron las cartas a media
  // partida— se tira de la baraja entera antes que dejarla sin carta que
  // poner, que colgaria la partida esperando una jugada que no llega.
  const faltan = mano.length - vale.length;
  const nuevas = await reparte(db, rival, vale, faltan);
  return vale.concat(nuevas.length ? nuevas : reparteMaquina(vale, faltan));
}

function juegaMaquina(mano) {
  if (!mano.length) return null;
  return mano[Math.floor(Math.random() * mano.length)];
}

async function apuntaVictorias(db, id) {
  // La maquina no colecciona ni abre sobres: apuntarle victorias no haria daño,
  // pero si ruido en duelo_premios.
  if (id === (await idMaquina(db))) return;
  const v = await db
    .prepare("SELECT COUNT(*) AS n FROM duelos WHERE gana = ? AND estado = 'hecho'")
    .bind(id)
    .first();
  const debe = Math.floor((v.n || 0) / VICTORIAS_POR_SOBRE);
  if (debe < 1) return;
  await db
    .prepare(
      `INSERT INTO duelo_premios (usuario, ganados) VALUES (?, ?)
       ON CONFLICT(usuario) DO UPDATE SET ganados = ? WHERE ganados < ?`
    )
    .bind(id, debe, debe, debe)
    .run();
}

// Cuantas veces han jugado hoy estos dos. Solo los que empezaron: ver CUENTA_HOY.
async function partidasDeHoy(db, a, b, ahora) {
  const f = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM duelos
        WHERE ((reta = ? AND contra = ?) OR (reta = ? AND contra = ?))
          AND ${CUENTA_HOY}
          AND creado >= ?`
    )
    .bind(a, b, b, a, arrancaElDia(ahora))
    .first();
  return f.n || 0;
}

// LA MAQUINA JUEGA CON TU COLECCION, NO CON TODAS LAS CARTAS.
//
// Tenia las 55 y tu las que llevaras abiertas. Como los empates del mismo
// elemento los gana la de mas estrellas, eso no era un rival: era una
// coleccion completa contra la tuya, y el unico modo de un jugador se jugaba
// siempre cuesta arriba. Ahora reparte de LO MISMO que tu, asi que la
// partida se decide por la mano y no por quien tiene mas cartas.
//
// Se hace recursivo a proposito, llamando a reparte con tu id: asi la
// maquina no solo saca de tus cartas, las saca con TUS MISMAS REGLAS —el
// DISTINCT, el no repetir en la mano, el relleno cuando se acaban— y no hay
// dos repartos que puedan separarse con el tiempo.
async function reparte(db, usuario, mano, cuantas, rival) {
  // DISTINCT: cada carta que tienes pesa una vez, tengas una copia o diez.
  //
  // Antes salia una fila por carta fisica, asi que tener tres copias de una
  // metia tres papeletas en el sorteo. Eso sonaba razonable y hacia justo lo
  // contrario de lo que se queria: abriendo sobres acumulas copias de comunes
  // mucho mas rapido que cartas nuevas, asi que tus repetidas ahogaban a las
  // raras y tu unica cinco estrellas competia contra tus ocho copias de una
  // comun. Medido sobre el catalogo y los pesos de sobre de verdad, la mano
  // salia identica con un sobre que con veinticinco: 4.62 cartas distintas,
  // 61% de manos con los tres elementos y 2.26 estrellas de media, plano.
  // Coleccionar no se notaba al jugar.
  //
  // Con DISTINCT la mano son 5 opciones de verdad (una de cada tres llevaba
  // una repetida, que es relleno: jugar una copia u otra es identico), los
  // tres elementos suben al 68%, y las estrellas medias pasan a subir con la
  // coleccion, de 2.28 a 2.69. Como los empates del mismo elemento los gana la
  // de mas estrellas, ahi es donde coleccionar se paga. Decision de Rick,
  // 18 dic 2026, sabiendo que eso da ventaja a quien mas ha coleccionado.
  //
  // De paso, forjar once copias en una STRICKE ya no te cambia las
  // probabilidades sin avisar: antes te quitaba diez papeletas de la bolsa.
  // La maquina no tiene cartas en la tabla: usa las del rival. Sin rival a
  // quien copiar —o si por lo que sea fuera ella misma— se cae a la baraja
  // entera, que es lo que hacia siempre y deja la partida en marcha.
  if (usuario === (await idMaquina(db))) {
    if (rival === undefined || rival === null || rival === usuario) {
      return reparteMaquina(mano, cuantas);
    }
    const suyas = await reparte(db, rival, mano, cuantas);
    return suyas.length ? suyas : reparteMaquina(mano, cuantas);
  }

  const filas = await db
    .prepare('SELECT DISTINCT num FROM cartas WHERE usuario = ? AND gold = 0')
    .bind(usuario)
    .all();
  const todas = (filas.results || []).map((f) => f.num);
  if (!todas.length) return [];

  const quedan = todas.slice();
  for (const n of mano) {
    const i = quedan.indexOf(n);
    if (i >= 0) quedan.splice(i, 1);
  }

  // A ciegas, sin mirar el elemento: la mano sale como sea tu coleccion.
  //
  // Se probo a asegurar que siempre llevaras uno de cada, porque repartiendo
  // asi una de cada tres manos viene sin alguno de los tres y entonces lo de
  // "una de cada" no se puede ni intentar. Se quito a proposito (decision de
  // Rick, 18 dic 2026): si el juego te tapa el hueco, da igual lo que tengas
  // guardado, y la gracia es justo esa, que coleccionar mas y mas variado se
  // note al jugar. Una mano coja es la señal de que te falta coleccion.
  const sale = [];
  for (let i = 0; i < cuantas; i++) {
    const bolsa = quedan.length ? quedan : todas.slice();
    if (!bolsa.length) break;
    const j = Math.floor(Math.random() * bolsa.length);
    sale.push(bolsa[j]);
    if (quedan.length) quedan.splice(j, 1);
  }
  return sale;
}

function leeLista(t) {
  try {
    const v = JSON.parse(t || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

// Un duelo que lleva mucho parado se da por caducado en cuanto alguien lo mira.
// No hay tarea de fondo que los barra: se limpian al pasar por aqui, que es la
// unica vez que le importan a alguien.
async function caducaSiToca(db, d, ahora) {
  if (d.estado !== 'abierto' && d.estado !== 'jugando') return d;
  if (ahora - d.movido < DUELO_CADUCA) return d;
  await db
    .prepare("UPDATE duelos SET estado = 'caducado', resuelto = ? WHERE id = ? AND estado = ?")
    .bind(ahora, d.id, d.estado)
    .run();
  return { ...d, estado: 'caducado', resuelto: ahora };
}

// Retar a alguien. El reto no reparte cartas: las manos se echan al aceptar,
// que si no, un reto que se queda ahi dos horas llega con una mano hecha de
// una coleccion que ya no es la que tienes.
async function creaDuelo(request, env, ctx) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  let cuerpo;
  try {
    cuerpo = await request.json();
  } catch {
    return mal('Peticion invalida.');
  }

  const contra = parseInt(cuerpo.contra, 10);
  if (!Number.isInteger(contra) || contra === usuario.id) return mal('Elige a quien retas.');

  const db = env.CUMPLE_DB;
  const otro = await db.prepare('SELECT id, nombre FROM usuarios WHERE id = ?').bind(contra).first();
  if (!otro) {
    // Si a quien no existe es justo al que llamamos la maquina, lo que esta
    // viejo es lo que tenemos guardado. Se olvida: la siguiente vez que la
    // pantalla pregunte por sus duelos ya le llegara el id bueno.
    if (contra === (await idMaquina(db))) olvidaMaquina();
    return mal('Ese invitado no existe.');
  }

  const ahora = Date.now();

  // Sin cartas no hay duelo, ni tuyo ni suyo. Se mira antes de escribir nada
  // para no dejar un reto que al aceptarse no se podria repartir.
  const mias = await db
    .prepare('SELECT COUNT(*) AS n FROM cartas WHERE usuario = ? AND gold = 0')
    .bind(usuario.id)
    .first();
  if (mias.n < 1) return mal('Abre un sobre antes de retar a nadie.');
  const maq = await idMaquina(db);
  const esMaquina = maq !== null && contra === maq;

  // A la maquina no se le pregunta si tiene cartas: juega con las tuyas, y
  // que tengas alguna se acaba de mirar ahi arriba.
  if (!esMaquina) {
    const suyas = await db
      .prepare('SELECT COUNT(*) AS n FROM cartas WHERE usuario = ? AND gold = 0')
      .bind(contra)
      .first();
    if (suyas.n < 1) return mal('Esa persona todavia no tiene cartas.');
  }

  // Uno en juego a la vez, por cabeza. Dos duelos abiertos en la misma mano
  // seria un lio en la pantalla y, en una fiesta, en la mesa.
  // "Uno en juego a la vez" vale para las personas, NO para la maquina. Si se
  // le aplicara, con cincuenta invitados en la fiesta solo uno podria estar
  // jugando contra ella en todo el salon, y los demas verian "ya esta en una
  // batalla" sin entender por que. Juega tantas partidas a la vez como haga
  // falta: cada duelo es una fila aparte y no comparte nada con las otras.
  const jugando = esMaquina
    ? await db
        .prepare("SELECT id, movido FROM duelos WHERE estado = 'jugando' AND (reta = ? OR contra = ?)")
        .bind(usuario.id, usuario.id)
        .all()
    : await db
        .prepare(
          "SELECT id, movido FROM duelos WHERE estado = 'jugando' AND (reta = ? OR contra = ? OR reta = ? OR contra = ?)"
        )
        .bind(usuario.id, usuario.id, contra, contra)
        .all();
  for (const d of jugando.results || []) {
    if (ahora - d.movido < DUELO_CADUCA) return mal('Uno de los dos ya esta en una batalla.');
    await db
      .prepare("UPDATE duelos SET estado = 'caducado', resuelto = ? WHERE id = ? AND estado = 'jugando'")
      .bind(ahora, d.id)
      .run();
  }

  // Un reto por pareja, venga de quien venga: dos retos cruzados entre los
  // mismos dos acabarian en dos duelos y solo cabe uno.
  const yaRetado = await db
    .prepare(
      "SELECT id FROM duelos WHERE estado = 'abierto' AND ((reta = ? AND contra = ?) OR (reta = ? AND contra = ?))"
    )
    .bind(usuario.id, contra, contra, usuario.id)
    .first();
  if (yaRetado) return mal('Ya hay un reto entre ustedes dos.');

  const hoy = await partidasDeHoy(db, usuario.id, contra, ahora);
  if (hoy >= TOPE_DIARIO) {
    return mal('Ya jugaron ' + TOPE_DIARIO + ' veces hoy. Reta a alguien mas.');
  }

  const abiertos = await db
    .prepare("SELECT COUNT(*) AS n FROM duelos WHERE reta = ? AND estado = 'abierto'")
    .bind(usuario.id)
    .first();
  if (abiertos.n >= TOPE_RETOS) return mal('Tienes demasiados retos sin responder.');

  // Contra la maquina no hay reto que aceptar: no hay nadie al otro lado que
  // pulse el boton, asi que la partida nace ya empezada y con las dos manos
  // echadas. Es el unico sitio donde se crea un duelo en 'jugando'.
  if (esMaquina) {
    const miMano = await reparte(db, usuario.id, [], MANO, contra);
    if (!miMano.length) return mal('Abre un sobre antes de retar a nadie.');
    // La suya sale de la tuya: el rival a copiar eres tu.
    const suMano = await reparte(db, contra, [], MANO, usuario.id);
    const r = await db
      .prepare(
        `INSERT INTO duelos (reta, contra, estado, mano_reta, mano_contra, creado, movido)
         VALUES (?, ?, 'jugando', ?, ?, ?, ?) RETURNING id`
      )
      .bind(usuario.id, contra, JSON.stringify(miMano), JSON.stringify(suMano), ahora, ahora)
      .first();
    return json({ id: r.id, hecho: true, empezo: true });
  }

  const r = await db
    .prepare(
      `INSERT INTO duelos (reta, contra, estado, creado, movido)
       VALUES (?, ?, 'abierto', ?, ?) RETURNING id`
    )
    .bind(usuario.id, contra, ahora, ahora)
    .first();

  // Aqui no hace falta mirar si es la maquina: la rama de arriba (esMaquina)
  // ya se fue con su return, asi que si se llega hasta aqui hay una persona al
  // otro lado.
  await avisa(env, ctx, contra, {
    t: 'Te retaron a una batalla',
    c: usuario.nombre + ' quiere jugar contigo',
    g: 'due'
  });

  return json({ id: r.id, hecho: true });
}

// Aceptar, rechazar, cancelar o rendirse. Las cuatro caben aqui porque las
// cuatro son lo mismo visto desde la base: cerrar o abrir una fila, y nada mas.
async function respondeDuelo(request, env, ctx) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  let cuerpo;
  try {
    cuerpo = await request.json();
  } catch {
    return mal('Peticion invalida.');
  }

  const id = parseInt(cuerpo.id, 10);
  const que = String(cuerpo.que || '');
  if (!Number.isInteger(id)) return mal('Esa batalla no existe.');
  if (['aceptar', 'rechazar', 'cancelar', 'rendirse'].indexOf(que) < 0) return mal('Peticion invalida.');

  const db = env.CUMPLE_DB;
  const ahora = Date.now();
  let d = await db.prepare('SELECT * FROM duelos WHERE id = ?').bind(id).first();
  if (!d) return mal('Esa batalla no existe.');
  if (d.reta !== usuario.id && d.contra !== usuario.id) return mal('Esa batalla no es tuya.');
  d = await caducaSiToca(db, d, ahora);

  if (que === 'cancelar') {
    if (d.estado !== 'abierto' || d.reta !== usuario.id) return mal('Ese reto ya no se puede cancelar.');
    await db
      .prepare("UPDATE duelos SET estado = 'cancelado', resuelto = ? WHERE id = ? AND estado = 'abierto'")
      .bind(ahora, id)
      .run();
    return json({ hecho: true });
  }

  if (que === 'rechazar') {
    if (d.estado !== 'abierto' || d.contra !== usuario.id) return mal('Ese reto ya no esta.');
    await db
      .prepare("UPDATE duelos SET estado = 'rechazado', resuelto = ? WHERE id = ? AND estado = 'abierto'")
        .bind(ahora, id)
        .run();
      await avisa(env, ctx, d.reta, {
        t: 'No quisieron pelear',
        c: usuario.nombre + ' rechazo tu reto',
        g: 'due'
      });
      return json({ hecho: true });
  }

  if (que === 'rendirse') {
    if (d.estado !== 'jugando') return mal('Esa batalla ya termino.');
    const otro = d.reta === usuario.id ? d.contra : d.reta;
    const r = await db
      .prepare("UPDATE duelos SET estado = 'hecho', gana = ?, resuelto = ? WHERE id = ? AND estado = 'jugando'")
      .bind(otro, ahora, id)
      .run();
    // Rendirse tambien es ganar para el otro, y cuenta para sus sobres. Va
    // dentro del if para no apuntar nada si el UPDATE no cambio nada, que es
    // lo que pasa cuando dos peticiones iguales llegan a la vez.
    if (r.meta && r.meta.changes === 1) await apuntaVictorias(db, otro);
    // Rendirse es ganar para el otro, y el otro no esta mirando: para el, la
    // batalla sigue abierta hasta que vuelva a abrir el juego. Sin esto es el
    // unico final de batalla del que nadie te avisa.
    //
    // A la maquina no, que no tiene telefono.
    if (r.meta && r.meta.changes === 1) {
      const maqui = await idMaquina(db);
      if (otro !== maqui) {
        await avisa(env, ctx, otro, {
          t: 'Ganaste la batalla',
          c: usuario.nombre + ' se rindio',
          g: 'due'
        });
      }
    }
    return json({ hecho: true });
  }

  // Aceptar: aqui se echan las dos manos.
  if (d.estado !== 'abierto' || d.contra !== usuario.id) return mal('Ese reto ya no esta.');

  const otroJuega = await db
    .prepare(
      "SELECT id FROM duelos WHERE estado = 'jugando' AND movido > ? AND (reta IN (?, ?) OR contra IN (?, ?))"
    )
    .bind(ahora - DUELO_CADUCA, d.reta, d.contra, d.reta, d.contra)
    .first();
  if (otroJuega) return mal('Uno de los dos ya esta en una batalla.');

  const manoReta = await reparte(db, d.reta, [], MANO, d.contra);
  const manoContra = await reparte(db, d.contra, [], MANO, d.reta);
  if (!manoReta.length || !manoContra.length) return mal('Alguno de los dos se quedo sin cartas.');

  const puesto = await db
    .prepare(
      `UPDATE duelos SET estado = 'jugando', mano_reta = ?, mano_contra = ?, movido = ?
       WHERE id = ? AND estado = 'abierto'`
    )
    .bind(JSON.stringify(manoReta), JSON.stringify(manoContra), ahora, id)
    .run();
  if (!puesto.meta || puesto.meta.changes !== 1) return mal('Ese reto ya no esta.');

  // El que reto no esta mirando: acepto el otro, no el. Sin este aviso se
  // entera cuando vuelva a abrir el juego, y para entonces la batalla puede
  // haber caducado esperandolo.
  await avisa(env, ctx, d.reta, {
    t: 'Empezo la batalla',
    c: usuario.nombre + ' acepto tu reto. Te toca.',
    g: 'due'
  });

  return json({ hecho: true });
}

// Poner una carta. Se queda boca abajo hasta que el otro pone la suya; la
// ronda la resuelve quien llega segundo.
async function poneDuelo(request, env, ctx) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  let cuerpo;
  try {
    cuerpo = await request.json();
  } catch {
    return mal('Peticion invalida.');
  }

  const id = parseInt(cuerpo.id, 10);
  const num = String(cuerpo.carta || '');
  if (!Number.isInteger(id)) return mal('Esa batalla no existe.');
  if (!POR_NUM.has(num)) return mal('Esa carta no existe.');

  const db = env.CUMPLE_DB;
  const ahora = Date.now();
  let d = await db.prepare('SELECT * FROM duelos WHERE id = ?').bind(id).first();
  if (!d) return mal('Esa batalla no existe.');
  if (d.reta !== usuario.id && d.contra !== usuario.id) return mal('Esa batalla no es tuya.');
  d = await caducaSiToca(db, d, ahora);
  if (d.estado !== 'jugando') return mal('Esa batalla ya termino.');

  const soyReta = d.reta === usuario.id;
  const mano = leeLista(soyReta ? d.mano_reta : d.mano_contra);
  if (mano.indexOf(num) < 0) return mal('Esa carta no esta en tu mano.');

  // El WHERE con el IS NULL es lo que impide poner dos veces en la misma
  // ronda: si ya hay carta puesta, esta no cambia nada y se sabe aqui mismo.
  const col = soyReta ? 'pone_reta' : 'pone_contra';
  const puesto = await db
    .prepare(`UPDATE duelos SET ${col} = ?, movido = ? WHERE id = ? AND estado = 'jugando' AND ${col} IS NULL`)
    .bind(num, ahora, id)
    .run();
  if (!puesto.meta || puesto.meta.changes !== 1) return mal('Ya pusiste carta en esta ronda.');

  // Si el rival es la maquina, pone la suya aqui mismo y la ronda se resuelve
  // en esta misma peticion. El IS NULL hace el mismo trabajo que arriba: si dos
  // peticiones tuyas llegan a la vez, solo una le pone carta a la maquina.
  //
  // Se elige DESPUES de que la tuya este guardada, pero sin mirarla: juegaMaquina
  // solo recibe su propia mano. Si alguna vez se le quiere dar cabeza, ese es el
  // sitio, y hay que seguir sin pasarle d.pone_reta.
  const maqui = await idMaquina(db);
  if (maqui !== null && d.contra === maqui) {
    // La mano se repasa antes de jugar: si trae algo de una serie cerrada se
    // cambia por algo que el rival pueda ver. Se guarda ademas de usarse, que
    // si no habria que repasarla otra vez en cada ronda.
    const suMano = await manoVisible(db, leeLista(d.mano_contra), d.reta);
    const suya = juegaMaquina(suMano);
    if (suya) {
      await db
        .prepare(
          `UPDATE duelos SET pone_contra = ?, mano_contra = ?, movido = ?
            WHERE id = ? AND estado = 'jugando' AND pone_contra IS NULL`
        )
        .bind(suya, JSON.stringify(suMano), ahora, id)
        .run();
    }
  }

  d = await db.prepare('SELECT * FROM duelos WHERE id = ?').bind(id).first();
  if (!d.pone_reta || !d.pone_contra) return json({ hecho: true, espera: true });

  // Los dos han puesto: se resuelve. El UPDATE lleva los dos IS NOT NULL para
  // que solo una de las dos peticiones resuelva la ronda aunque lleguen a la
  // vez; la que pierda la carrera vera changes = 0 y no toca nada.
  const quien = ganaRonda(d.pone_reta, d.pone_contra);
  const rondas = leeLista(d.rondas);
  rondas.push({ r: d.pone_reta, c: d.pone_contra, g: quien === 'a' ? 'reta' : quien === 'b' ? 'contra' : null });

  // Sale la carta jugada (una copia, no todas las iguales) y entra una nueva.
  const nuevaR = quitaUna(leeLista(d.mano_reta), d.pone_reta);
  const nuevaC = quitaUna(leeLista(d.mano_contra), d.pone_contra);
  nuevaR.push(...(await reparte(db, d.reta, nuevaR, 1, d.contra)));
  nuevaC.push(...(await reparte(db, d.contra, nuevaC, 1, d.reta)));

  const ganaReta = rondas.filter((x) => x.g === 'reta').map((x) => x.r);
  const ganaContra = rondas.filter((x) => x.g === 'contra').map((x) => x.c);
  let fin = null;
  if (cierra(ganaReta)) fin = d.reta;
  else if (cierra(ganaContra)) fin = d.contra;

  const cerrado = await db
    .prepare(
      `UPDATE duelos SET rondas = ?, pone_reta = NULL, pone_contra = NULL,
         mano_reta = ?, mano_contra = ?, movido = ?,
         estado = ?, gana = ?, resuelto = ?
       WHERE id = ? AND estado = 'jugando' AND pone_reta IS NOT NULL AND pone_contra IS NOT NULL`
    )
    .bind(
      JSON.stringify(rondas),
      JSON.stringify(nuevaR),
      JSON.stringify(nuevaC),
      ahora,
      fin ? 'hecho' : 'jugando',
      fin,
      fin ? ahora : null,
      id
    )
    .run();
  if (!cerrado.meta || cerrado.meta.changes !== 1) return json({ hecho: true, espera: false });

  // Ya esta cerrado de verdad en la base: ahora se le apunta la victoria. En
  // este orden a proposito, que el UPDATE de arriba es el que decide quien
  // gano y solo lo gana uno aunque lleguen las dos cartas a la vez.
  if (fin) await apuntaVictorias(db, fin);

  // Al OTRO, que es el que no esta mirando: quien manda esta peticion ve el
  // resultado en su pantalla al instante. Y solo al cerrarse, no en cada
  // ronda, que serian cinco avisos por partida.
  if (fin) {
    const otro = d.reta === usuario.id ? d.contra : d.reta;
    const maqui = await idMaquina(db);
    if (otro !== maqui) {
      await avisa(env, ctx, otro, {
        t: fin === otro ? 'Ganaste la batalla' : 'Perdiste la batalla',
        c: (fin === otro ? 'Le ganaste a ' : 'Te gano ') + usuario.nombre,
        g: 'due'
      });
    }
  }

  return json({ hecho: true, espera: false, cerro: !!fin });
}

function quitaUna(lista, num) {
  const fuera = lista.slice();
  const i = fuera.indexOf(num);
  if (i >= 0) fuera.splice(i, 1);
  return fuera;
}

// Lo que ve una persona de sus duelos. Lo pide la pantalla cada pocos segundos
// mientras el panel esta abierto, asi que devuelve poco y nada que no sea suyo.
//
// Lo que NUNCA sale de aqui: la mano del rival y su carta de esta ronda si
// todavia no han puesto los dos. Eso no es un detalle de intimidad, es la
// mecanica: si la carta boca abajo viajara, bastaria mirar la red para ganar
// siempre.
async function misDuelos(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  const db = env.CUMPLE_DB;
  const ahora = Date.now();

  const filas = await db
    .prepare(
      // Esto se pregunta cada dos segundos con el panel abierto, asi que es
      // la consulta mas repetida del sitio con diferencia y cada fila que lee
      // se multiplica por mucho.
      //
      // Un solo JOIN, el del rival. Antes se traian los dos nombres, el tuyo y
      // el suyo, y el tuyo se tiraba a la linea siguiente: de cada duelo salian
      // tres filas leidas en vez de dos. Tu nombre ya lo sabemos sin preguntar.
      //
      // El OR se queda. Se probo cambiarlo por un IN con UNION de las dos
      // mitades, cada una por su indice, y sale PEOR: medido contra la base de
      // verdad, con un usuario de 43 duelos, son 208 filas con UNION contra 131
      // con OR. SQLite resuelve el OR con MULTI-INDEX OR y ya usa los dos
      // indices; el UNION ademas materializa la lista de ids y luego vuelve a
      // buscar cada fila por rowid, que es el trabajo de mas.
      `SELECT d.*, o.nombre AS rival_nombre
         FROM duelos d
         JOIN usuarios o
           ON o.id = CASE WHEN d.reta = ?1 THEN d.contra ELSE d.reta END
        WHERE d.reta = ?1 OR d.contra = ?1
        ORDER BY d.id DESC LIMIT 40`
    )
    .bind(usuario.id)
    .all();

  const recibidos = [];
  const enviados = [];
  const historial = [];
  let duelo = null;

  for (let d of filas.results || []) {
    d = await caducaSiToca(db, d, ahora);
    const soyReta = d.reta === usuario.id;
    const rival = d.rival_nombre;
    const rivalId = soyReta ? d.contra : d.reta;

    if (d.estado === 'abierto') {
      const fila = { id: d.id, rival, rival_id: rivalId, creado: d.creado };
      if (soyReta) enviados.push(fila);
      else recibidos.push(fila);
      continue;
    }

    if (d.estado === 'jugando' && !duelo) {
      const rondas = leeLista(d.rondas).map((x) => ({
        mia: soyReta ? x.r : x.c,
        suya: soyReta ? x.c : x.r,
        gane: x.g === null ? null : (x.g === 'reta') === soyReta
      }));
      duelo = {
        id: d.id,
        rival,
        rival_id: rivalId,
        mano: leeLista(soyReta ? d.mano_reta : d.mano_contra),
        // La mia la puedo ver, que ya la puse yo. La suya no sale hasta que
        // la ronda se resuelve y pasa a rondas.
        puse: (soyReta ? d.pone_reta : d.pone_contra) || null,
        puso: !!(soyReta ? d.pone_contra : d.pone_reta),
        rondas,
        movido: d.movido
      };
      continue;
    }

    if (d.estado !== 'jugando') {
      historial.push({
        id: d.id,
        rival,
        estado: d.estado,
        gane: d.gana === null || d.gana === undefined ? null : d.gana === usuario.id,
        resuelto: d.resuelto,
        // Las rondas tal como las vio esta persona. Van aqui para que la
        // pantalla pueda enseñar como quedo el duelo sin volver a preguntar, y
        // sobre todo para que pueda enseñar la ULTIMA: esa se juega y se cierra
        // en el mismo movimiento, asi que el navegador del que la pierde nunca
        // llega a tenerla si no sale por aqui. Un reto rechazado no tiene
        // ninguna, y entonces es una lista vacia.
        rondas: leeLista(d.rondas).map((x) => ({
          mia: soyReta ? x.r : x.c,
          suya: soyReta ? x.c : x.r,
          gane: x.g === null ? null : (x.g === 'reta') === soyReta
        }))
      });
    }
  }

  // Cuantas partidas llevan hoy con cada quien, para que la lista de a quien
  // retar lo diga antes de que lo diga un error. Una consulta y no una por
  // invitado: se piden todas las de hoy y se agrupan aqui.
  const { results: deHoy } = await db
    .prepare(
      `SELECT reta, contra, COUNT(*) AS n FROM duelos
        WHERE (reta = ? OR contra = ?)
          AND ${CUENTA_HOY}
          AND creado >= ?
        GROUP BY reta, contra`
    )
    .bind(usuario.id, usuario.id, arrancaElDia(ahora))
    .all();
  const hoy = {};
  for (const f of deHoy || []) {
    const otro = f.reta === usuario.id ? f.contra : f.reta;
    hoy[otro] = (hoy[otro] || 0) + f.n;
  }

  // Quien es la maquina. Va por aqui porque /gente la esconde a proposito, y
  // la pantalla necesita su id para el boton de VS CPU. idMaquina se queda en
  // memoria despues de la primera vez, asi que no es una consulta por sondeo.
  //
  // Si viene null es que el esquema nuevo todavia no se ha corrido: la pantalla
  // simplemente no enseña el boton, en vez de enseñar uno que daria error.
  const maq = await idMaquina(db);

  return json({
    recibidos,
    enviados,
    duelo,
    historial: historial.slice(0, 10),
    hoy,
    maquina: maq === null ? null : { id: maq, hoy: hoy[maq] || 0 },
    tope: TOPE_DIARIO,
    // Para que la pantalla pueda decir cuanto falta para el proximo sobre sin
    // saberse la regla.
    porSobre: VICTORIAS_POR_SOBRE
  });
}

// Las diez personas con mas duelos ganados, y donde quedas tu.
//
// Ruta aparte y no un campo mas de /duelos porque /duelos se pide cada dos
// segundos mientras el panel esta abierto, y esto son tres consultas que no
// cambian casi nunca. Aqui se pide solo al abrir el panel.
async function tablaDuelos(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  const db = env.CUMPLE_DB;

  // Solo sale quien ha ganado alguno: una tabla con cuarenta ceros detras no
  // es una tabla, es la lista de invitados.
  const { results: tabla } = await db
    .prepare(
      // Sin la maquina: juega contra todos, asi que encabezaria la tabla
      // siempre y no es una invitada a la que ganarle en la clasificacion.
      `SELECT u.id, u.nombre, COUNT(d.id) AS gana
         FROM usuarios u
         JOIN duelos d ON d.gana = u.id AND d.estado = 'hecho'
        WHERE u.correo <> ?
        GROUP BY u.id
        ORDER BY gana DESC, u.nombre COLLATE NOCASE
        LIMIT 10`
    )
    .bind(CORREO_MAQUINA)
    .all();

  const mias = await db
    .prepare("SELECT COUNT(*) AS n FROM duelos WHERE gana = ? AND estado = 'hecho'")
    .bind(usuario.id)
    .first();

  // El puesto se cuenta por victorias y no por filas: dos empatados comparten
  // numero, que es lo que espera cualquiera que haya visto una clasificacion.
  const delante = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM (
         SELECT gana, COUNT(*) AS v FROM duelos
          WHERE estado = 'hecho' AND gana IS NOT NULL
          GROUP BY gana
       ) WHERE v > ?`
    )
    .bind(mias.n || 0)
    .first();

  return json({
    // Sale el nombre, nunca el correo, igual que en el resto del juego. El id
    // si, porque tocar un nombre de esta tabla abre su perfil y hace falta
    // para pedirlo; no dice nada que la lista no estuviera diciendo ya.
    tabla: (tabla || []).map((t) => ({
      id: t.id,
      nombre: t.nombre,
      gana: t.gana,
      yo: t.id === usuario.id
    })),
    mias: {
      gana: mias.n || 0,
      puesto: mias.n ? (delante.n || 0) + 1 : null
    },
    porSobre: VICTORIAS_POR_SOBRE
  });
}

// ========================= LA LOTERIA =========================
//
// Como funciona, en una frase: LA SALA NO GUARDA QUE CARTA HA SALIDO. Guarda
// una semilla y la hora de arranque, y con esas dos cada telefono calcula la
// baraja entera por su cuenta.
//
// Por eso durante la partida no se le pregunta NADA al servidor. Ocho
// telefonos con la misma semilla cantan lo mismo, en el mismo orden y en el
// mismo segundo. La alternativa, guardar el cante, serian ocho lecturas cada
// dos segundos durante dos minutos: unas setecientas peticiones por partida,
// como seis batallas, en una base que ya va al 78% de su tope de lecturas.
//
// Y por eso al arrancar se manda la tabla de TODOS, no solo la tuya: con las
// dieciseis cartas de cada quien y la semilla, tu telefono sabe resolver la partida
// entera sin volver a preguntar. Las tablas no son secretas —el perfil ya dice
// que cartas tiene cada quien— y asi la partida se juega sin tocar la base.

// Cuatro de ancho por cuatro de alto. Fueron doce (tres por cuatro) hasta
// el 30 de diciembre de 2026.
//
// Subirlo no rompe nada guardado y por eso no lleva migracion: tablaDe
// revalida la tabla contra este numero cada vez que se usa, asi que una
// de doce deja de servir sola y el lobby la vuelve a ofrecer como
// borrador de 12 de 16. Lo unico que hay que mirar al cambiarlo es a
// quien deja fuera, porque la tabla sale de TU coleccion: medido en
// produccion el 30 dic, 54 de los 68 jugadores con cartas tenian 16 o
// mas distintas y NINGUNO estaba entre 12 y 15, asi que este salto no
// dejo fuera a nadie. El siguiente puede no ser gratis.
const LOTERIA_HUECOS = 16;

// De 2 a 8. El minimo no es capricho: una loteria de uno no es nada, y la
// partida se resuelve comparando tablas.
const LOTERIA_MIN = 2;
const LOTERIA_MAX = 8;

// Cada cuanto sale una carta. Con 55 en la baraja, cantarlas todas son dos
// minutos y cuarto; con ocho tablas alguien suele llenar hacia la mitad.
//
// Pasar la tabla de doce a dieciseis casi no alarga la partida, que es lo
// que uno teme: lo que manda es la ULTIMA de tus cartas en salir, y esa
// cae cerca del final de la baraja tengas doce o dieciseis. De media son
// 51 cantes con doce y 52 con dieciseis, dos segundos y medio mas.
const LOTERIA_CANTE = 2500;

// Una sala que nadie toca en media hora se da por muerta, igual que un duelo.
// No hay tarea de fondo que las barra: se limpian cuando alguien las mira.
const LOTERIA_CADUCA = 30 * 60 * 1000;

// Y cuanto rato sigue a la vista el resultado despues de acabar. Esto hace
// falta por algo que no es evidente: la sala la resuelve EL PRIMERO que
// pregunta, y en cuanto pasa a 'hecha' dejaria de ser "su sala" para todos
// los demas. Sin esta ventana, el que gana ve que gano y los otros siete ven
// la pantalla vacia, como si la partida no hubiera existido. En una loteria
// decirle al que pierde quien gano no es un extra: es el final.
const LOTERIA_RESULTADO = 5 * 60 * 1000;

// El alfabeto del codigo. Sin I, O, 0 ni 1: el codigo se dicta en voz alta y
// se teclea en un telefono, y esas cuatro se confunden entre si. Quedan 32
// letras y cuatro posiciones, que son un millon de codigos.
const LOTERIA_ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// 32 divide a 256 exacto, asi que el resto no favorece a ninguna letra. Con
// otro tamano de alfabeto habria que descartar los bytes de arriba.
function codigoSala() {
  const b = new Uint8Array(4);
  crypto.getRandomValues(b);
  let s = '';
  for (let i = 0; i < 4; i++) s += LOTERIA_ABC[b[i] % LOTERIA_ABC.length];
  return s;
}

function semillaNueva() {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return [...b].map((n) => n.toString(16).padStart(2, '0')).join('');
}

// LA BARAJA. Esta funcion esta DOS VECES: aqui y en public/tcg/index.html, y
// tiene que dar exactamente lo mismo en las dos. Si se separan, el servidor y
// los telefonos dejan de coincidir en quien gano. La suite compara las dos
// copias letra a letra y falla si difieren: no la toques en un sitio y no en
// el otro.
//
// Math.random no vale: cada telefono daria otra baraja. Hace falta que la
// misma semilla de la misma secuencia en todas partes, y eso lo da un
// xorshift32 con Math.imul y los "| 0", que fijan la aritmetica a 32 bits
// exactos en cualquier navegador.
function barajaDe(semilla, nums) {
  let x = 0;
  for (let i = 0; i < semilla.length; i++) x = (Math.imul(x, 31) + semilla.charCodeAt(i)) | 0;
  if (x === 0) x = 1;
  const b = nums.slice();
  for (let i = b.length - 1; i > 0; i--) {
    x ^= x << 13; x |= 0;
    x ^= x >>> 17;
    x ^= x << 5; x |= 0;
    const j = (x >>> 0) % (i + 1);
    const t = b[i]; b[i] = b[j]; b[j] = t;
  }
  return b;
}

// QUIEN GANA. No se fia de lo que diga ningun navegador: recalcula la baraja
// desde la semilla, mira las dieciseis cartas de cada tabla y se queda con quien la
// completa antes. Es determinista, asi que con la misma sala siempre sale el
// mismo y no hay carrera entre las ocho peticiones.
function resuelveSala(semilla, monton, dentro) {
  const baraja = barajaDe(semilla, monton);
  const donde = new Map();
  baraja.forEach((n, i) => donde.set(n, i));
  let cuando = -1;
  let ganan = [];
  for (const d of dentro) {
    const tabla = leeLista(d.tabla);
    if (tabla.length !== LOTERIA_HUECOS) continue;
    let ultima = -1;
    let entera = true;
    for (const n of tabla) {
      const p = donde.get(n);
      // Una carta que no esta en el monton no sale nunca. No deberia pasar
      // —al entrar se comprueba—, pero si pasara, esa tabla no se llena jamas
      // y hay que dejarla fuera, no darla por ganadora con once.
      if (p === undefined) { entera = false; break; }
      if (p > ultima) ultima = p;
    }
    if (!entera) continue;
    // LLENAR EN EL MISMO CANTE ES EMPATAR, Y EL EMPATE LO GANAN LOS DOS.
    // Esto lo desempataba el id mas bajo, que es la cuenta mas antigua del
    // sitio: quien se registro primero ganaba TODOS los empates y nadie
    // podia verlo desde fuera. Y no es raro: en la primera partida de
    // verdad las dos tablas se llenaron con la ULTIMA carta del monton, la
    // misma para las dos. Lo que decide es el cante, que es igual para todos
    // y no depende de quien eres ni de que peticion llega antes.
    if (ganan.length === 0 || ultima < cuando) {
      cuando = ultima;
      ganan = [d.usuario];
    } else if (ultima === cuando) {
      ganan.push(d.usuario);
    }
  }
  if (ganan.length === 0) return null;
  // Ordenados para que ganan[0] sea siempre el mismo llegue la peticion de
  // quien llegue: ese es el que se escribe en la columna gana y cierra la
  // sala. Guardar la lista entera habria pedido un ALTER TABLE, que aqui no
  // se puede; por eso quienes llenaron se vuelve a sacar de la baraja.
  ganan.sort((a, b) => a - b);
  return { ganan, cuando };
}

// LAS TRES FIGURAS: el chorro (una linea llena en cualquier direccion), las
// cuatro esquinas y el centrito. No ganan la partida ni dan sobres: quedan
// escritas, que es todo lo que se les pide.
//
// Salen de lo mismo que el ganador —la baraja y las tablas, que quedaron
// congeladas al entrar— asi que no hay nada que sondear y el navegador saca
// lo mismo con su propia copia.
//
// Solo tienen sentido en una tabla cuadrada de lado par. Con dieciseis huecos
// el lado son cuatro y el centrito son los cuatro de enmedio; con los doce de
// antes no habia centrito que valiera, asi que estas figuras existen porque la
// tabla paso a ser 4x4. Si alguien vuelve a cambiar el numero y deja de ser un
// cuadrado par, esto devuelve null y no hay figuras, que es mejor que
// inventarse unas esquinas que no estan en las esquinas.
function cuadroDe(huecos) {
  const lado = Math.round(Math.sqrt(huecos));
  if (lado * lado !== huecos || lado % 2 !== 0) return null;
  const lineas = [];
  for (let f = 0; f < lado; f++) {
    lineas.push(Array.from({ length: lado }, (_, c) => f * lado + c));
    lineas.push(Array.from({ length: lado }, (_, c) => c * lado + f));
  }
  lineas.push(Array.from({ length: lado }, (_, i) => i * lado + i));
  lineas.push(Array.from({ length: lado }, (_, i) => i * lado + (lado - 1 - i)));
  const m = lado / 2 - 1;
  return {
    lado,
    lineas,
    esquinas: [0, lado - 1, lado * (lado - 1), lado * lado - 1],
    centro: [m * lado + m, m * lado + m + 1, (m + 1) * lado + m, (m + 1) * lado + m + 1],
  };
}

// En que cante se completa un grupo de huecos de una tabla. null si alguna de
// esas cartas no esta en el monton: entonces no se completa nunca.
function cuandoSale(tabla, donde, huecos) {
  let peor = -1;
  for (const h of huecos) {
    const p = donde.get(tabla[h]);
    if (p === undefined) return null;
    if (p > peor) peor = p;
  }
  return peor;
}

// Quien hizo cada figura primero. hasta es el cante en que alguien lleno la
// tabla: LA PARTIDA SE PARA AHI, asi que una figura que habria salido tres
// cantes despues no salio nunca y no se apunta.
function figurasDe(semilla, monton, dentro, hasta) {
  const cuadro = cuadroDe(LOTERIA_HUECOS);
  const sale = { chorro: null, esquinas: null, centro: null };
  if (!cuadro) return sale;
  const baraja = barajaDe(semilla, monton);
  const donde = new Map();
  baraja.forEach((n, i) => donde.set(n, i));
  for (const d of dentro) {
    const tabla = leeLista(d.tabla);
    if (tabla.length !== LOTERIA_HUECOS) continue;
    let chorro = null;
    for (const linea of cuadro.lineas) {
      const c = cuandoSale(tabla, donde, linea);
      if (c !== null && (chorro === null || c < chorro)) chorro = c;
    }
    const suyas = {
      chorro,
      esquinas: cuandoSale(tabla, donde, cuadro.esquinas),
      centro: cuandoSale(tabla, donde, cuadro.centro),
    };
    for (const cual of ['chorro', 'esquinas', 'centro']) {
      const c = suyas[cual];
      if (c === null || c > hasta) continue;
      // Empatar una figura la gana los dos, igual que empatar la partida.
      if (sale[cual] === null || c < sale[cual].c) sale[cual] = { q: [d.usuario], c };
      else if (c === sale[cual].c) sale[cual].q.push(d.usuario);
    }
  }
  for (const cual of ['chorro', 'esquinas', 'centro']) {
    if (sale[cual]) sale[cual].q.sort((a, b) => a - b);
  }
  return sale;
}

// EL MARCADOR DE LA MESA. Suma una ronda a lo que lleva cada quien en esta
// sala. No baja nunca y no se borra al empezar otra ronda: eso es lo que lo
// hace el marcador de la noche y no el resultado de la ultima partida.
//
// Una sentencia por persona con algo que sumar —ocho como mucho, y casi
// siempre tres o cuatro— todas en el mismo batch. Solo la llama quien cerro
// la sala de verdad; de eso se encarga el gana IS NULL de arriba.
async function sumaMarcador(db, sala, ganan, figuras) {
  const suma = new Map();
  const apunta = (id, que) => {
    if (!suma.has(id)) suma.set(id, { loterias: 0, chorros: 0, esquinas: 0, centros: 0 });
    suma.get(id)[que]++;
  };
  for (const id of ganan) apunta(id, 'loterias');
  if (figuras.chorro) for (const id of figuras.chorro.q) apunta(id, 'chorros');
  if (figuras.esquinas) for (const id of figuras.esquinas.q) apunta(id, 'esquinas');
  if (figuras.centro) for (const id of figuras.centro.q) apunta(id, 'centros');
  if (!suma.size) return suma;
  const q = db.prepare(
    'UPDATE loteria_dentro SET loterias = loterias + ?, chorros = chorros + ?, ' +
    'esquinas = esquinas + ?, centros = centros + ? WHERE sala = ? AND usuario = ?'
  );
  await db.batch(
    [...suma].map(([id, c]) => q.bind(c.loterias, c.chorros, c.esquinas, c.centros, sala, id))
  );
  return suma;
}

// La gente de la sala se lee ANTES de que se cierre la ronda, asi que lo que
// se acaba de sumar no esta en lo leido. Sin esto, justo a quien le toco
// cerrar la sala le saldria el marcador de la ronda anterior, y solo se le
// arreglaria al siguiente refresco: el unico que no ve su propia lotería
// contada. Se suma aqui en vez de volver a leer la tabla, que serian ocho
// filas mas de lectura por partida.
function sumaALaVista(gente, suma) {
  for (const g of gente) {
    const c = suma.get(g.id);
    if (!c) continue;
    for (const k of ['loterias', 'chorros', 'esquinas', 'centros']) {
      g.marca[k] = (g.marca[k] || 0) + c[k];
    }
  }
}

// Una figura guardada vuelve a ser {q, c}, o null si no hay nada escrito o si
// lo escrito no se entiende.
function leeFigura(texto) {
  if (!texto) return null;
  try {
    const v = JSON.parse(texto);
    if (!v || !Array.isArray(v.q) || typeof v.c !== 'number') return null;
    return { q: v.q, c: v.c };
  } catch { return null; }
}

// Los numeros del monton abierto, en el orden del catalogo. El orden importa:
// es la entrada de la baraja, y si cambiara cambiaria el resultado.
function montonLoteria(ahora) {
  return montonAbierto(ahora).cartas.map((c) => c.num);
}

// LA TABLA DE ESTA PERSONA, comprobada contra su coleccion AHORA MISMO. Es la
// revalidacion que hace falta porque la tabla sale de lo que tienes y puedes
// intercambiar tu unica copia de una carta que tienes puesta: lo que se guardo
// hace una semana puede tener un agujero hoy. Devuelve null si no sirve.
async function tablaDe(db, usuario, ahora) {
  const fila = await db
    .prepare('SELECT cartas FROM loteria_tablas WHERE usuario = ?')
    .bind(usuario)
    .first();
  if (!fila) return null;
  const tabla = leeLista(fila.cartas);
  if (tabla.length !== LOTERIA_HUECOS) return null;
  if (new Set(tabla).size !== LOTERIA_HUECOS) return null;
  const mia = await coleccionDe(db, usuario);
  const abiertas = new Set(montonLoteria(ahora));
  for (const n of tabla) {
    if (!mia[n]) return null;
    if (!abiertas.has(n)) return null;
  }
  return tabla;
}

// En que sala anda. Una a la vez: estar en dos seria ver dos barajas con el
// mismo telefono.
//
// Incluye la que ACABA DE TERMINAR, durante LOTERIA_RESULTADO, para que todos
// vean quien gano y no solo el primero que pregunto. Una sala 'hecha' no
// estorba: las comprobaciones de "ya estas en una sala" miran solo 'abierta'
// y 'jugando', asi que se puede abrir otra enseguida.
async function salaDe(db, usuario, ahora) {
  return db
    .prepare(
      'SELECT s.* FROM loteria_salas s JOIN loteria_dentro d ON d.sala = s.id ' +
      "WHERE d.usuario = ? AND (s.estado IN ('abierta', 'jugando') " +
      "  OR (s.estado = 'hecha' AND s.movida > ?)) " +
      'ORDER BY s.id DESC LIMIT 1'
    )
    .bind(usuario, ahora - LOTERIA_RESULTADO)
    .first();
}

// Una sala parada mucho rato se da por muerta en cuanto alguien la mira, igual
// que un duelo.
//
// OJO A LO QUE NO HACE: no mata la sala por haber cantado ya la baraja entera.
// Lo hacia, y estaba mal. La baraja son dos minutos justos y el momento en que
// el telefono pregunta quien gano es precisamente cuando se le acaba: con la
// sala muriendo a los 125s, un telefono que pregunta cinco segundos tarde
// —pantalla apagada un momento, mala cobertura— se encontraba la sala caducada
// y la partida se quedaba SIN GANADOR. Y encima caducar va antes que resolver,
// asi que no habia segunda oportunidad.
//
// Una sala en juego vive hasta que alguien la resuelve (pasa a 'hecha') o hasta
// que se cumple la media hora sin que nadie la toque. Esa regla ya cubre de
// sobra el caso de que todo el mundo cierre el telefono a media partida.
async function caducaSala(db, sala, ahora) {
  if (!sala) return sala;
  if (sala.estado !== 'abierta' && sala.estado !== 'jugando') return sala;
  if (ahora - sala.movida < LOTERIA_CADUCA) return sala;
  await db
    .prepare("UPDATE loteria_salas SET estado = 'caducada' WHERE id = ? AND estado = ?")
    .bind(sala.id, sala.estado)
    .run();
  return { ...sala, estado: 'caducada' };
}

// Lo que ve la pagina de una sala. Mientras es antesala no manda ni semilla ni
// tablas: no hay nada que calcular todavia, y asi nadie ve la baraja antes de
// que el host arranque.
async function pintaSala(db, sala, ahora) {
  const { results } = await db
    .prepare(
      'SELECT d.usuario, d.tabla, d.loterias, d.chorros, d.esquinas, d.centros, ' +
      'u.nombre, u.avatar FROM loteria_dentro d ' +
      'JOIN usuarios u ON u.id = d.usuario WHERE d.sala = ? ORDER BY d.entrado'
    )
    .bind(sala.id)
    .all();

  // El tablero viaja tambien con la partida ya acabada: al final lo que se
  // mira es justo eso, la baraja entera y la tabla de cada quien.
  const jugando = (sala.estado === 'jugando' || sala.estado === 'hecha') && sala.arranca;
  const salida = {
    codigo: sala.codigo,
    host: sala.host,
    estado: sala.estado,
    // Por que ronda va la mesa. La primera no se ensena: decir "ronda 1"
    // antes de que nadie haya jugado nada solo pide explicacion.
    ronda: sala.ronda || 1,
    cante: LOTERIA_CANTE,
    huecos: LOTERIA_HUECOS,
    tope: LOTERIA_MAX,
    minimo: LOTERIA_MIN,
    gente: results.map((f) => ({
      id: f.usuario,
      nombre: f.nombre,
      avatar: f.avatar || null,
      // La tabla de los demas solo viaja con la partida ya arrancada, que es
      // cuando hace falta para resolverla en el telefono.
      tabla: jugando ? leeLista(f.tabla) : null,
      // Lo que lleva en esta mesa. No es secreto —es un marcador— y viaja
      // siempre, tambien en la antesala, que es donde se mira entre ronda y
      // ronda.
      marca: {
        loterias: f.loterias || 0,
        chorros: f.chorros || 0,
        esquinas: f.esquinas || 0,
        centros: f.centros || 0,
      },
    })),
  };

  if (jugando) {
    salida.semilla = sala.semilla;
    salida.arranca = sala.arranca;
    salida.monton = montonLoteria(sala.arranca);
  }
  return salida;
}

// EL ESTADO. Es lo unico que la pagina pregunta, y en la antesala es una fila
// por su clave mas los que estan dentro: la consulta mas barata que hay.
//
// Aqui tambien se cierra la partida. No hay endpoint de "canto loteria"
// aparte: cuando ya ha pasado el momento en que alguien la llena, el servidor
// lo resuelve el solo recalculando la baraja. Lo que diga el navegador no
// hace falta para nada.
async function loteria(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  const db = env.CUMPLE_DB;
  const ahora = Date.now();

  const guardada = await db
    .prepare('SELECT cartas FROM loteria_tablas WHERE usuario = ?')
    .bind(usuario.id)
    .first();

  let sala = await caducaSala(db, await salaDe(db, usuario.id, ahora), ahora);
  let vista = null;
  let ganan = [];
  let figuras = { chorro: null, esquinas: null, centro: null };

  if (sala) {
    vista = await pintaSala(db, sala, ahora);

    if (sala.estado === 'hecha') {
      // LO QUE PASO, PASO: UNA PARTIDA ACABADA SE LEE, NO SE VUELVE A JUGAR.
      //
      // Esto se recalculaba cada vez y el recalculo le ganaba a lo guardado.
      // Parecia seguro —misma semilla, mismas tablas congeladas— pero faltaba
      // una pieza: el monton no se guarda, se arma con las series ABIERTAS, y
      // por eso crece cuando crece el catalogo. Al pasar la Expansion de 48
      // cartas a 55 el 29 dic, las partidas de antes empezaron a resolverse
      // con otra baraja: la numero 10, seis personas, ganada de verdad en el
      // cante 38, pasaba a ensenarse como un triple empate en el 52. A sus
      // seis jugadores les cambio el resultado tres dias despues.
      //
      // Las de antes del cambio solo tienen gana, un id, asi que de aquellas
      // se pierde si alguna fue empate. Es lo unico que se pierde, y es mejor
      // que un ganador inventado.
      const lista = leeLista(sala.ganaron);
      if (lista.length) ganan = lista;
      else if (sala.gana !== null && sala.gana !== undefined) ganan = [sala.gana];
      figuras = {
        chorro: leeFigura(sala.chorro),
        esquinas: leeFigura(sala.esquinas),
        centro: leeFigura(sala.centro),
      };
    } else if (sala.estado === 'jugando' && sala.arranca && vista.semilla) {
      const monton = montonLoteria(sala.arranca);
      const dentro = vista.gente.map((g) => ({
        usuario: g.id,
        tabla: JSON.stringify(g.tabla || []),
      }));
      const fin = resuelveSala(sala.semilla, monton, dentro);
      // Se cierra cuando YA PASO el cante que la llena, no antes: si se
      // escribiera al arrancar, el resultado existiria desde el primer
      // segundo y una pestana curiosa lo veria antes que la mesa.
      if (fin && ahora >= sala.arranca + (fin.cuando + 1) * LOTERIA_CANTE) {
        figuras = figurasDe(sala.semilla, monton, dentro, fin.cuando);
        if (sala.gana === null || sala.gana === undefined) {
          // Las figuras se escriben en el MISMO update que el ganador, que es
          // la unica escritura de toda la partida y corre una sola vez.
          const cerro = await db
            .prepare(
              "UPDATE loteria_salas SET estado = 'hecha', gana = ?, ganaron = ?, " +
              'chorro = ?, esquinas = ?, centro = ?, movida = ? WHERE id = ? AND gana IS NULL'
            )
            .bind(
              fin.ganan[0],
              JSON.stringify(fin.ganan),
              figuras.chorro ? JSON.stringify(figuras.chorro) : null,
              figuras.esquinas ? JSON.stringify(figuras.esquinas) : null,
              figuras.centro ? JSON.stringify(figuras.centro) : null,
              ahora,
              sala.id
            )
            .run();
          // Y EL MARCADOR LO SUMA QUIEN CERRO DE VERDAD, NADIE MAS. Los ocho
          // telefonos preguntan a la vez al acabarse la partida y los ocho
          // entran en este if, porque todos leyeron la sala con gana a NULL.
          // El unico que cambia algo es el primero: el gana IS NULL del
          // update deja fuera a los otros siete. Sin mirar si cambio algo, una
          // partida sumaria ocho loterias en vez de una.
          if (cerro.meta.changes) {
            const suma = await sumaMarcador(db, sala.id, fin.ganan, figuras);
            sumaALaVista(vista.gente, suma);
          }
        }
        ganan = fin.ganan;
        vista.estado = 'hecha';
      }
    }
  }

  return json({
    tabla: guardada ? leeLista(guardada.cartas) : [],
    huecos: LOTERIA_HUECOS,
    sala: vista,
    ganan,
    figuras,
    // Para una pestana que lleve abierta desde antes de este cambio y siga
    // leyendo un solo ganador. Le toca el primero de la lista.
    gana: ganan.length ? ganan[0] : null,
    ahora,
  });
}

// GUARDAR TU TABLA. Doce cartas de tu coleccion, sin repetir, y en el orden en
// que se ven. Se comprueba aqui y no solo en la pagina: la pagina la pone
// cada quien.
async function guardaTabla(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  const cuerpo = await pideCuerpo(request);
  if (!cuerpo || !Array.isArray(cuerpo.cartas)) return mal('Peticion invalida.');

  const pedida = cuerpo.cartas.map((n) => String(n));
  if (pedida.length !== LOTERIA_HUECOS) {
    return mal('La tabla son ' + LOTERIA_HUECOS + ' cartas.');
  }
  if (new Set(pedida).size !== LOTERIA_HUECOS) return mal('No puedes repetir carta en la tabla.');

  const db = env.CUMPLE_DB;
  const ahora = Date.now();
  const mia = await coleccionDe(db, usuario.id);
  const abiertas = new Set(montonLoteria(ahora));
  for (const n of pedida) {
    if (!abiertas.has(n)) return mal('Esa carta no existe.');
    if (!mia[n]) return mal('Solo puedes poner cartas que tengas.');
  }

  // Con la partida en marcha no se cambia la tabla: la que juega es la copia
  // que se hizo al entrar, asi que cambiarla aqui no haria nada y confundiria.
  const sala = await caducaSala(db, await salaDe(db, usuario.id, ahora), ahora);
  if (sala && sala.estado === 'jugando') return mal('No puedes cambiar la tabla con la partida empezada.');

  await db
    .prepare(
      'INSERT INTO loteria_tablas (usuario, cartas, guardada) VALUES (?, ?, ?) ' +
      'ON CONFLICT(usuario) DO UPDATE SET cartas = excluded.cartas, guardada = excluded.guardada'
    )
    .bind(usuario.id, JSON.stringify(pedida), ahora)
    .run();

  return json({ ok: true, tabla: pedida });
}

// CREAR SALA. El host entra en ella de una vez: una sala sin su host dentro no
// tendria a quien ensenarle el codigo.
async function creaSala(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  const db = env.CUMPLE_DB;
  const ahora = Date.now();

  const tabla = await tablaDe(db, usuario.id, ahora);
  if (!tabla) {
    return mal('Arma tu tabla de ' + LOTERIA_HUECOS + ' cartas antes de abrir una sala.');
  }

  // Una a la vez. Si la que tenia esta muerta, caducaSala ya la cerro arriba y
  // esta comprobacion la deja pasar.
  const ya = await caducaSala(db, await salaDe(db, usuario.id, ahora), ahora);
  if (ya && (ya.estado === 'abierta' || ya.estado === 'jugando')) {
    return mal('Ya estas en una sala.', 409);
  }

  // El UNIQUE del codigo es quien decide de verdad. Se intenta varias veces
  // por si dos salas sacan el mismo codigo en el mismo segundo.
  for (let intento = 0; intento < 6; intento++) {
    const codigo = codigoSala();
    try {
      const fila = await db
        .prepare(
          'INSERT INTO loteria_salas (codigo, host, estado, semilla, creada, movida) ' +
          "VALUES (?, ?, 'abierta', ?, ?, ?) RETURNING id"
        )
        .bind(codigo, usuario.id, semillaNueva(), ahora, ahora)
        .first();
      await db
        .prepare('INSERT INTO loteria_dentro (sala, usuario, tabla, entrado) VALUES (?, ?, ?, ?)')
        .bind(fila.id, usuario.id, JSON.stringify(tabla), ahora)
        .run();
      return json({ ok: true, codigo });
    } catch {
      // Codigo repetido: se prueba otro.
    }
  }
  return mal('No se pudo abrir la sala. Intenta otra vez.', 503);
}

// ENTRAR CON EL CODIGO.
async function entraSala(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  const cuerpo = await pideCuerpo(request);
  const codigo = String((cuerpo && cuerpo.codigo) || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (codigo.length !== 4) return mal('Ese codigo no es de ninguna sala.');

  const db = env.CUMPLE_DB;
  const ahora = Date.now();

  const tabla = await tablaDe(db, usuario.id, ahora);
  if (!tabla) {
    return mal('Arma tu tabla de ' + LOTERIA_HUECOS + ' cartas antes de entrar.');
  }

  const ya = await caducaSala(db, await salaDe(db, usuario.id, ahora), ahora);
  if (ya && (ya.estado === 'abierta' || ya.estado === 'jugando')) {
    if (ya.codigo === codigo) return json({ ok: true, codigo });
    return mal('Ya estas en otra sala.', 409);
  }

  let sala = await db.prepare('SELECT * FROM loteria_salas WHERE codigo = ?').bind(codigo).first();
  sala = await caducaSala(db, sala, ahora);
  // Mismo mensaje para "no existe" que para "ya caduco" o "ya empezo": no hay
  // por que dejar que nadie averigue codigos a base de probar.
  if (!sala || sala.estado !== 'abierta') return mal('Ese codigo no es de ninguna sala.');

  const cuantos = await db
    .prepare('SELECT COUNT(*) AS n FROM loteria_dentro WHERE sala = ?')
    .bind(sala.id)
    .first();
  if (cuantos.n >= LOTERIA_MAX) return mal('Esa sala esta llena.', 409);

  try {
    await db
      .prepare('INSERT INTO loteria_dentro (sala, usuario, tabla, entrado) VALUES (?, ?, ?, ?)')
      .bind(sala.id, usuario.id, JSON.stringify(tabla), ahora)
      .run();
  } catch {
    return mal('Ya estabas en esa sala.', 409);
  }
  await db.prepare('UPDATE loteria_salas SET movida = ? WHERE id = ?').bind(ahora, sala.id).run();

  return json({ ok: true, codigo });
}

// SALIRSE. Si se va el host se acaba la sala: sin el no hay quien la arranque.
async function dejaSala(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  const db = env.CUMPLE_DB;
  const ahora = Date.now();
  const sala = await caducaSala(db, await salaDe(db, usuario.id, ahora), ahora);
  if (!sala || (sala.estado !== 'abierta' && sala.estado !== 'jugando')) {
    return json({ ok: true });
  }

  if (sala.host === usuario.id) {
    await db
      .prepare("UPDATE loteria_salas SET estado = 'caducada', movida = ? WHERE id = ?")
      .bind(ahora, sala.id)
      .run();
    return json({ ok: true, cerrada: true });
  }

  await db
    .prepare('DELETE FROM loteria_dentro WHERE sala = ? AND usuario = ?')
    .bind(sala.id, usuario.id)
    .run();
  await db.prepare('UPDATE loteria_salas SET movida = ? WHERE id = ?').bind(ahora, sala.id).run();
  return json({ ok: true });
}

// ARRANCAR. Solo el host, y solo una vez: el "AND arranca IS NULL" es lo que
// impide que dos toques seguidos muevan la hora de salida y descoloquen a
// quien ya esta contando.
async function empiezaSala(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  const db = env.CUMPLE_DB;
  const ahora = Date.now();
  const sala = await caducaSala(db, await salaDe(db, usuario.id, ahora), ahora);
  if (!sala) return mal('No hay sala que empezar.');
  if (sala.host !== usuario.id) return mal('Solo quien abrio la sala puede empezarla.');

  // Tocar EMPEZAR dos veces no es un error: es un telefono lento. Se contesta
  // la misma hora de salida que la primera vez, que es justo lo que el host
  // necesita ver. Antes contestaba "no hay sala que empezar", que se lee como
  // si la sala hubiera desaparecido.
  if (sala.estado === 'jugando' && sala.arranca) return json({ ok: true, arranca: sala.arranca });
  if (sala.estado !== 'abierta') return mal('Esa sala ya se acabo.');

  const cuantos = await db
    .prepare('SELECT COUNT(*) AS n FROM loteria_dentro WHERE sala = ?')
    .bind(sala.id)
    .first();
  if (cuantos.n < LOTERIA_MIN) return mal('Hacen falta al menos ' + LOTERIA_MIN + ' para empezar.');

  // Unos segundos de margen para que a los ocho les de tiempo de preguntar y
  // arrancar la cuenta a la vez. Sin esto, el que pregunta tarde se encuentra
  // la primera carta ya cantada.
  const arranca = ahora + 4000;
  const hecho = await db
    .prepare("UPDATE loteria_salas SET estado = 'jugando', arranca = ?, movida = ? WHERE id = ? AND estado = 'abierta' AND arranca IS NULL")
    .bind(arranca, ahora, sala.id)
    .run();
  if (!hecho.meta.changes) return mal('Esa sala ya habia empezado.', 409);

  return json({ ok: true, arranca });
}

// OTRA RONDA EN LA MISMA SALA. Acabar una partida obligaba a cerrar la sala,
// abrir otra, pasar un codigo nuevo y que los ocho volvieran a entrar. En una
// mesa de verdad nadie se levanta entre partida y partida: se recoge y se
// vuelve a cantar. Asi que la sala deja de ser una partida y pasa a ser la
// mesa, con sus rondas.
//
// Se queda TODO el mundo con su tabla, que es lo que se hace en una loteria:
// la tabla es tuya para la noche. Y esto ademas evita el lio de volver a
// comprobarla contra una coleccion que puede haber cambiado por un trueque a
// media mesa.
//
// La semilla es nueva, claro, o la segunda ronda cantaria lo mismo que la
// primera en el mismo orden. Y se borra el resultado de la anterior: una sala
// guarda la ronda que esta jugando, no el historial.
async function otraSala(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  const db = env.CUMPLE_DB;
  const ahora = Date.now();
  const sala = await caducaSala(db, await salaDe(db, usuario.id, ahora), ahora);
  if (!sala) return mal('No hay sala.');
  if (sala.host !== usuario.id) return mal('Solo quien abrio la sala puede empezar otra ronda.');
  if (sala.estado !== 'hecha') return mal('Esa partida no ha acabado.');

  // El WHERE repite el estado: dos toques del host, o el host y su propia
  // pestana vieja, no pueden arrancar dos rondas y dejar a la mesa partida
  // entre dos semillas. El segundo no cambia nada y se le contesta que si,
  // porque para el la ronda nueva ya existe.
  const hecho = await db
    .prepare(
      "UPDATE loteria_salas SET estado = 'abierta', semilla = ?, arranca = NULL, " +
      'gana = NULL, ganaron = NULL, chorro = NULL, esquinas = NULL, centro = NULL, ' +
      "ronda = ronda + 1, movida = ? WHERE id = ? AND estado = 'hecha'"
    )
    .bind(semillaNueva(), ahora, sala.id)
    .run();

  return json({ ok: true, ronda: (sala.ronda || 1) + (hecho.meta.changes ? 1 : 0) });
}

// INVITAR A UN AMIGO. Le llega el codigo al telefono. Solo a amigos
// confirmados, para que la sala no sea una manera de escribirle a cualquiera.
async function invitaSala(request, env, ctx) {
  const usuario = await quienEs(request, env);
  if (!usuario) return mal('Entra primero.', 401);

  const cuerpo = await pideCuerpo(request);
  const aQuien = parseInt(cuerpo && cuerpo.id, 10);
  if (!Number.isInteger(aQuien) || aQuien === usuario.id) return mal('Elige a quien invitas.');

  const db = env.CUMPLE_DB;
  const ahora = Date.now();
  const sala = await caducaSala(db, await salaDe(db, usuario.id, ahora), ahora);
  if (!sala || sala.estado !== 'abierta') return mal('No tienes ninguna sala abierta.');

  const amigo = await entreDos(db, usuario.id, aQuien);
  // Mismo 404 que para alguien que no existe: no se confirma quien esta
  // apuntado ni quien es amigo de quien.
  if (!amigo || amigo.estado !== 'si') return mal('No encontramos a esa persona.', 404);

  // Los nombres de los campos son los cortos que lee el service worker: t es
  // el titulo, c el cuerpo, g la etiqueta que hace que un aviso nuevo
  // SUSTITUYA al anterior en vez de apilarse, y u a donde lleva el toque.
  await avisa(env, ctx, aQuien, {
    t: 'Te invitan a una loteria',
    c: usuario.nombre + ' abrio una sala. Codigo: ' + sala.codigo,
    g: 'lot',
    u: '/tcg/'
  });

  return json({ ok: true });
}

// Los correos se guardan siempre en minusculas (entrar() los pasa por
// toLowerCase), asi que el hash es el de la forma en minusculas.
const ADMIN_HUELLA = '54edb4dcfa8180c1d06a75a1db6e2c8a290f4a5d7ff6e34a87f76b7d16eb9ef6';

// Lo comprueba CADA endpoint por su cuenta. La pagina /admin/ no protege nada
// por el hecho de existir: lo que protege son estas lineas. Y se contesta 404
// y no 403 para no confirmarle a nadie que esa ruta existe.
async function quienAdmin(request, env) {
  const usuario = await quienEs(request, env);
  if (!usuario) return null;
  if ((await huellaDe(usuario.correo)) !== ADMIN_HUELLA) return null;
  return usuario;
}

// El cuerpo de las peticiones del panel: siempre un id de invitado.
async function pideCuerpo(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

async function conInvitado(request, env, cuerpo) {
  const id = parseInt(cuerpo && cuerpo.id, 10);
  if (!Number.isInteger(id)) return null;
  return env.CUMPLE_DB.prepare('SELECT * FROM usuarios WHERE id = ?').bind(id).first();
}

async function adminGente(request, env) {
  const jefe = await quienAdmin(request, env);
  if (!jefe) return mal('No existe esa ruta.', 404);

  const db = env.CUMPLE_DB;
  const ahora = Date.now();
  const d = new Date(ahora);
  const medianocheUTC = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

  const [filas, correos] = await db.batch([
    db.prepare(
      // asiste, acomp, platillo y platillo2 ya no se piden: el panel no los
      // enseña desde que la fiesta paso. Las COLUMNAS se quedan, que son el
      // registro de quien vino y que comio; lo que se fue es traerselas en
      // cada carga del panel para no enseñarlas.
      `SELECT u.id, u.correo, u.nombre, u.alta, u.regalo, u.visto, u.creado,
              (SELECT COUNT(*) FROM sobres  s WHERE s.usuario = u.id) AS abiertos,
              (SELECT COUNT(DISTINCT c.num) FROM cartas c WHERE c.usuario = u.id) AS distintas,
              (SELECT COUNT(*) FROM ligas   l WHERE l.correo = u.correo) AS ligas,
                (SELECT COALESCE(ganados, 0) FROM duelo_premios p WHERE p.usuario = u.id) AS duelo_ganados
         FROM usuarios u
        WHERE u.correo <> ?
        ORDER BY u.creado DESC`
    ).bind(CORREO_MAQUINA),
    // Las dos cuentas que importan para no pasarse del tope de Resend. Se dan
    // las dos porque no damos por hecho a que hora reinicia el proveedor: la
    // del dia UTC y la de las ultimas 24 horas, que es cota de cualquier
    // ventana de un dia.
    db.prepare(
      `SELECT SUM(CASE WHEN creado >= ? THEN 1 ELSE 0 END) AS hoy,
              SUM(CASE WHEN creado >= ? THEN 1 ELSE 0 END) AS dia
         FROM ligas`
    ).bind(medianocheUTC, ahora - 24 * 60 * 60 * 1000),
  ]);

  const c = correos.results[0] || {};
  return json({
    yo: jefe.nombre,
    ahora,
    // Cuantas cartas se pueden tener hoy, para el "14/55 cartas" de cada fila.
    // Va desde aqui y no escrita en el panel porque el numero cambia cada vez
    // que se añade una serie, y un panel que dice 31 habiendo 55 no se nota.
    total: cuantasHay(ahora),
    correos: { hoy: c.hoy || 0, dia: c.dia || 0, tope: TOPE_CORREOS },
    gente: filas.results.map((u) => ({
      id: u.id,
      nombre: u.nombre,
      correo: u.correo,
      visto: u.visto,
      abiertos: u.abiertos,
      distintas: u.distintas,
      ligas: u.ligas,
      ...estadoSobres(u.alta, u.abiertos, ahora, (u.regalo || 0) + (u.duelo_ganados || 0)),
    })),
  });
}

async function adminLiga(request, env) {
  const jefe = await quienAdmin(request, env);
  if (!jefe) return mal('No existe esa ruta.', 404);

  const u = await conInvitado(request, env, await pideCuerpo(request));
  if (!u) return mal('No existe ese invitado.', 404);

  const faltan = ['RESEND_API_KEY', 'FROM_EMAIL'].filter((v) => !env[v]);
  if (faltan.length) {
    console.error('Faltan variables en el Worker: ' + faltan.join(', '));
    return mal('No pudimos mandar el correo.', 500);
  }

  // Este camino se salta el freno de los quince minutos a proposito: es para
  // cuando el invitado no encuentra el suyo y hay alguien mirando el contador.
  const jeton = jetonNuevo();
  const ahora = Date.now();
  const huella = await huellaDe(jeton);
  await env.CUMPLE_DB.prepare(
    'INSERT INTO ligas (huella, correo, nombre, creado, expira) VALUES (?, ?, ?, ?, ?)'
  )
    .bind(huella, u.correo, u.nombre, ahora, ahora + DURA_LIGA)
    .run();

  const liga = `${new URL(request.url).origin}/tcg/?e=${jeton}`;
  if (!(await mandaLiga(env, u.correo, u.nombre, liga))) {
    await env.CUMPLE_DB.prepare('DELETE FROM ligas WHERE huella = ?').bind(huella).run();
    return mal('Resend no lo acepto.', 502);
  }
  return json({ mandado: true });
}


async function adminSobres(request, env, ctx) {
  const jefe = await quienAdmin(request, env);
  if (!jefe) return mal('No existe esa ruta.', 404);

  const cuerpo = await pideCuerpo(request);
  const u = await conInvitado(request, env, cuerpo);
  if (!u) return mal('No existe ese invitado.', 404);

  const n = parseInt(cuerpo && cuerpo.sobres, 10);
  if (!Number.isInteger(n) || n < 1 || n > 20) return mal('Entre 1 y 20 sobres.');

  // Se suman a "regalo", nunca restando de "alta". Lo segundo fue lo que se
  // hizo primero y dejo a un invitado sin poder abrir nada: la ranura con la
  // que se guarda el sobre es alta + abiertos, asi que bajar alta la manda a un
  // hueco ya gastado y el INSERT choca con la clave unica. Veia un sobre listo
  // que daba error cada vez. "regalo" solo cuenta cuantos puede abrir ya, que
  // es lo que hace el kit y por lo que el kit nunca rompio nada.
  await env.CUMPLE_DB.prepare('UPDATE usuarios SET regalo = regalo + ? WHERE id = ?')
    .bind(n, u.id)
    .run();

  // Un sobre de regalo se puede abrir YA, asi que avisar sirve de algo: no es
  // "espera a las seis", es "entra ahora". Mismo grupo que el aviso de la
  // ranura, 'sob', para que no se junten dos avisos de sobres en la pantalla.
  await avisa(env, ctx, u.id, {
    t: n === 1 ? 'Te regalaron un sobre' : 'Te regalaron ' + n + ' sobres',
    c: n === 1 ? 'Ya puedes abrirlo.' : 'Ya puedes abrirlos.',
    g: 'sob',
    u: '/tcg/'
  });

  return json({ regalados: n });
}

async function adminNombre(request, env) {
  const jefe = await quienAdmin(request, env);
  if (!jefe) return mal('No existe esa ruta.', 404);

  const cuerpo = await pideCuerpo(request);
  const u = await conInvitado(request, env, cuerpo);
  if (!u) return mal('No existe ese invitado.', 404);

  const nombre = limpiaNombre(cuerpo && cuerpo.nombre);
  if (nombre.length < 2) return mal('Pon un nombre, aunque sea el apodo.');
  if (await nombreTomado(env.CUMPLE_DB, nombre, u.id)) {
    return mal('Ya hay alguien con ese nombre.', 409);
  }

  await env.CUMPLE_DB.prepare('UPDATE usuarios SET nombre = ? WHERE id = ?')
    .bind(nombre, u.id)
    .run();
  return json({ nombre });
}

// El tope diario de Resend. Ahora solo se ENSEÑA: el panel pone cuantos van
// de los cien, para que Rick lo sepa antes de reenviar una liga. Quien lo
// hacia cumplir era el envio en lote, que se fue con la fiesta; las ligas
// sueltas nunca lo comprobaron, y como la liga ya no vence casi no se piden.
const TOPE_CORREOS = 100;

// Que cartas tiene alguien. Una fila por copia en la tabla, asi que aqui se
// agrupan: lo que se quiere ver es "tres del 002", no tres renglones iguales.
// El nombre y la rareza salen del catalogo del worker y no de otra peticion:
// el panel no carga cartas.json, y pedirselo aparte seria un viaje mas para
// repetir datos que aqui ya estan.
async function adminCartas(request, env) {
  const jefe = await quienAdmin(request, env);
  if (!jefe) return mal('No existe esa ruta.', 404);

  const cuerpo = await pideCuerpo(request);
  const u = await conInvitado(request, env, cuerpo);
  if (!u) return mal('No existe ese invitado.', 404);

  const db = env.CUMPLE_DB;
  const [copias, atadas] = await db.batch([
    db.prepare('SELECT num, COUNT(*) AS copias FROM cartas WHERE usuario = ? GROUP BY num')
      .bind(u.id),
    // Las ofertas abiertas que dependen de que siga teniendo esa carta: o la
    // ofrece el, o se la estan pidiendo. Se enseña para que quitar una carta
    // no tumbe un trato por sorpresa.
    db.prepare(
      `SELECT num, COUNT(*) AS n FROM (
           SELECT ofrece AS num FROM trueques WHERE estado = 'abierto' AND de = ?
           UNION ALL
           SELECT pide   AS num FROM trueques WHERE estado = 'abierto' AND para = ?
         ) GROUP BY num`
    ).bind(u.id, u.id),
  ]);

  const enTrueque = new Map(atadas.results.map((f) => [f.num, f.n]));
  const cartas = copias.results
    .map((f) => {
      const c = POR_NUM.get(f.num);
      return {
        num: f.num,
        nombre: (c && c.nombre) || f.num,
        rareza: (c && c.rareza) || 0,
        copias: f.copias,
        enTrueque: enTrueque.get(f.num) || 0,
      };
    })
    .sort((a, b) => a.num.localeCompare(b.num));

  return json({
    nombre: u.nombre,
    total: cartas.reduce((a, c) => a + c.copias, 0),
    cartas,
  });
}

// Quitar UNA copia. De una en una a proposito: con repetidas casi siempre se
// quiere bajar la cuenta, no vaciar la carta, y volver a pulsar es barato
// mientras que deshacerlo no se puede.
async function adminQuitaCarta(request, env) {
  const jefe = await quienAdmin(request, env);
  if (!jefe) return mal('No existe esa ruta.', 404);

  const cuerpo = await pideCuerpo(request);
  const u = await conInvitado(request, env, cuerpo);
  if (!u) return mal('No existe ese invitado.', 404);

  const num = String((cuerpo && cuerpo.num) || '');
  if (!POR_NUM.has(num)) return mal('Esa carta no existe.', 404);

  const db = env.CUMPLE_DB;
  // La mas vieja, que es el mismo criterio con el que el trueque elige copia.
  const copia = await db.prepare(
    'SELECT id FROM cartas WHERE usuario = ? AND num = ? ORDER BY id LIMIT 1'
  ).bind(u.id, num).first();
  if (!copia) return mal('No tiene esa carta.', 404);

  await db.prepare('DELETE FROM cartas WHERE id = ?').bind(copia.id).run();

  const resto = await db.prepare(
    'SELECT COUNT(*) AS n FROM cartas WHERE usuario = ? AND num = ?'
  ).bind(u.id, num).first();
  const quedan = (resto && resto.n) || 0;

  // Si era la ultima, las ofertas que la daban por suya dejan de sostenerse.
  // Es lo mismo que hace un trueque cuando se lleva una copia, y por el mismo
  // motivo: aceptarlas fallaria despues, y mas vale que se vea ahora en el
  // historial de los dos que quede una oferta fantasma.
  let caducados = 0;
  if (quedan === 0) {
    const x = await db.prepare(
      `UPDATE trueques SET estado = 'caducado', resuelto = ?
        WHERE estado = 'abierto'
          AND ((de = ? AND ofrece = ?) OR (para = ? AND pide = ?))`
    ).bind(Date.now(), u.id, num, u.id, num).run();
    caducados = (x.meta && x.meta.changes) || 0;
  }

  return json({ quitada: num, quedan, caducados });
}

async function adminBorrar(request, env) {
  const jefe = await quienAdmin(request, env);
  if (!jefe) return mal('No existe esa ruta.', 404);

  const cuerpo = await pideCuerpo(request);
  const u = await conInvitado(request, env, cuerpo);
  if (!u) return mal('No existe ese invitado.', 404);

  if (u.id === jefe.id) return mal('No te puedes borrar a ti mismo.', 409);

  // El nombre escrito tiene que coincidir. La pagina ya lo pide, pero esto no
  // puede depender de la pagina: un borrado no se deshace, y es lo unico de
  // todo el sitio que destruye algo de verdad.
  if (String((cuerpo && cuerpo.confirma) || '') !== u.nombre) {
    return mal('Escribe el nombre tal cual para confirmar.', 409);
  }

  // Se borra a mano y no por ON DELETE CASCADE: no damos por hecho que las
  // claves foraneas esten activas, y asi se ve aqui exactamente que se lleva.
  // Las ligas van por correo, que es como estan guardadas.
  const db = env.CUMPLE_DB;
  await db.batch([
    db.prepare('DELETE FROM trueques WHERE de = ? OR para = ?').bind(u.id, u.id),
    db.prepare('DELETE FROM cartas   WHERE usuario = ?').bind(u.id),
    db.prepare('DELETE FROM sobres   WHERE usuario = ?').bind(u.id),
    db.prepare('DELETE FROM sesiones WHERE usuario = ?').bind(u.id),
    db.prepare('DELETE FROM ligas    WHERE correo = ?').bind(u.correo),
    db.prepare('DELETE FROM usuarios WHERE id = ?').bind(u.id),
  ]);
  return json({ borrado: true });
}

// ------------------------------------------------- el aviso del sobre nuevo

// Lo llama el Worker cada hora en punto (triggers.crons en wrangler.jsonc).
//
// POR QUE HACE FALTA UN RELOJ. Los demas avisos salen de algo que alguien
// hace: te proponen un cambio, te retan, te regalan sobres. El sobre por
// tiempo no: nadie hace nada, simplemente llega la hora. Si no hay algo
// corriendo en ese momento, no hay nada que mandar.
//
// LA REGLA: se avisa SOLO a quien se le queda EXACTAMENTE UNO listo. Eso
// quiere decir que no tenia ninguno y acaba de encenderse este. Es una cuenta
// del momento, sin guardar nada en ninguna parte, y se limita sola:
//
//   - Quien no abre los suyos los va acumulando (2, 3, 4...), y a partir del
//     segundo ya no se le avisa. Recibe UN aviso, no uno por hora. Decirle
//     "tienes un sobre" a quien tiene cuatro sin abrir no es un aviso, es
//     ruido, y el ruido acaba con que apaguen las notificaciones.
//   - Quien va al dia recibe uno por ranura: hoy cada hora, y cada cuatro a
//     partir de mañana.
//   - A quien esta en el tope nunca se le avisa, porque no le entra ninguno
//     nuevo. Decirselo seria mentira.
//
// LO QUE CUESTA. Se pregunta SOLO por quien tiene los avisos puestos, no por
// los 65 invitados: la cuenta crece con cuantos los activan, no con cuantos
// juegan. Con la base al 78% de su tope de lecturas eso no es un detalle.
// Cuanto despues de abrirse una ranura sigue valiendo avisar de ella. El reloj
// corre A LA HORA, pero las ranuras no siempre: hoy caen cada hora y desde
// mañana cada cuatro. Sin esta ventana, en el ritmo de cada cuatro horas el
// reloj encontraria el mismo sobre sin abrir cuatro veces seguidas y mandaria
// cuatro avisos del mismo sobre. Con ella solo cuenta el primer paso despues de
// encenderse. De sobra para el retraso normal del reloj —Cloudflare no promete
// el segundo exacto— y muy lejos de la hora siguiente, que es lo que no debe
// alcanzar. Si algun dia tardara mas que esto, ese aviso se pierde: mejor que
// se pierda uno a que lleguen cuatro iguales.
const VENTANA_AVISO = 15 * 60 * 1000;

// "ahora" lo manda quien llama, y es LA HORA PARA LA QUE ESTABA PUESTO el
// reloj, no la de llegada. Cloudflare la da en el aviso del cron. Asi un paso
// que llega tarde sigue sabiendo de que ranura venia, en vez de descartarse
// por el retraso.
export async function porLaHora(env, ahora = Date.now()) {
  if (!env.CUMPLE_DB || !env.VAPID_PRIVADA) return { mirados: 0, avisados: 0 };

  // Si la ranura de ahora se encendio hace rato, este paso del reloj no es el
  // primero de la ranura y no hay nada nuevo que anunciar. Se mira antes de
  // preguntarle nada a la base: en el ritmo de cada cuatro horas esto se salta
  // tres de cada cuatro pasos sin gastar una sola lectura.
  if (ahora - empiezaRanura(ranuraDe(ahora)) >= VENTANA_AVISO) {
    return { mirados: 0, avisados: 0, pronto: false };
  }

  const { results } = await env.CUMPLE_DB.prepare(
      'SELECT u.id, u.alta, u.regalo,' +
      '       COALESCE(p.ganados, 0) AS duelo_ganados,' +
      '       (SELECT COUNT(*) FROM sobres s WHERE s.usuario = u.id) AS abiertos' +
      '  FROM usuarios u' +
      '  LEFT JOIN duelo_premios p ON p.usuario = u.id' +
      ' WHERE u.id IN (SELECT usuario FROM avisos)'
    ).all();
  if (!results || !results.length) return { mirados: 0, avisados: 0 };

  let avisados = 0;
  for (const u of results) {
    const estado = estadoSobres(u.alta, u.abiertos, ahora, extrasDe(u));
    if (estado.listos !== 1) continue;
    // Sin ctx: aqui SI hay que esperar. En una peticion se contesta y el envio
    // sigue por detras, pero un cron que no espera se apaga a media tanda y la
    // mitad de la gente se queda sin su aviso.
    await avisa(env, null, u.id, {
      t: 'Tienes un sobre',
      c: 'Ya puedes abrirlo.',
      g: 'sob',
      u: '/tcg/'
    });
    avisados++;
  }
  return { mirados: results.length, avisados };
}

// ---------------------------------------------------------------- el ruteo

export async function atiende(request, env, ruta, ctx) {
  if (!env.CUMPLE_DB) {
    console.error('Falta el binding CUMPLE_DB en el Worker.');
    return mal('El juego todavia no esta conectado.', 503);
  }

  const post = request.method === 'POST';
  const get = request.method === 'GET';

  if (ruta === 'entrar' && post) return entrar(request, env);
  if (ruta === 'canjear' && post) return canjear(request, env);
  if (ruta === 'salir' && post) return salir(request, env);
  if (ruta === 'yo' && get) return yo(request, env);
  if (ruta === 'catalogo' && !post) return catalogo();
  if (ruta === 'sobre' && post) return abreSobre(request, env);
  if (ruta === 'forja' && post) return forja(request, env);
  if (ruta === 'gente' && get) return gente(request, env);
  if (ruta === 'perfil' && get) return perfil(request, env);
  if (ruta === 'nombre' && post) return cambiaNombre(request, env);
  if (ruta === 'avatar' && post) return cambiaAvatar(request, env);
  if (ruta === 'color' && post) return cambiaColor(request, env);
  if (ruta === 'avisos-clave' && get) return clavePush(env);
  if (ruta === 'avisos' && post) return apuntaAvisos(request, env);
  if (ruta === 'avisos-fuera' && post) return quitaAvisos(request, env);
  if (ruta === 'amigos' && get) return misAmigos(request, env);
  if (ruta === 'amigo' && post) return pideAmigo(request, env, ctx);
  if (ruta === 'amigo-responder' && post) return respondeAmigo(request, env, ctx);
  if (ruta === 'amigo-quitar' && post) return quitaAmigo(request, env);
  if (ruta === 'trueques' && get) return misTrueques(request, env);
  if (ruta === 'trueque' && post) return creaTrueque(request, env, ctx);
  if (ruta === 'responder' && post) return respondeTrueque(request, env, ctx);
  if (ruta === 'duelos' && get) return misDuelos(request, env);
  if (ruta === 'duelo' && post) return creaDuelo(request, env, ctx);
  if (ruta === 'duelo-responder' && post) return respondeDuelo(request, env, ctx);
  if (ruta === 'duelo-pone' && post) return poneDuelo(request, env, ctx);
  if (ruta === 'duelo-tabla' && get) return tablaDuelos(request, env);

  // La loteria. El GET es lo unico que se pregunta, y durante la partida no
  // se pregunta ni eso: el telefono calcula la baraja con la semilla.
  if (ruta === 'loteria' && get) return loteria(request, env);
  if (ruta === 'loteria-tabla' && post) return guardaTabla(request, env);
  if (ruta === 'loteria-sala' && post) return creaSala(request, env);
  if (ruta === 'loteria-entrar' && post) return entraSala(request, env);
  if (ruta === 'loteria-fuera' && post) return dejaSala(request, env);
  if (ruta === 'loteria-empezar' && post) return empiezaSala(request, env);
  if (ruta === 'loteria-otra' && post) return otraSala(request, env);
  if (ruta === 'loteria-invita' && post) return invitaSala(request, env, ctx);

  // El panel. Cada uno comprueba el admin por su cuenta.
  if (ruta === 'admin/gente'  && get)  return adminGente(request, env);
  if (ruta === 'admin/liga'   && post) return adminLiga(request, env);
  if (ruta === 'admin/sobres' && post) return adminSobres(request, env, ctx);
  if (ruta === 'admin/nombre' && post) return adminNombre(request, env);
  if (ruta === 'admin/cartas' && post) return adminCartas(request, env);
  if (ruta === 'admin/quitarcarta' && post) return adminQuitaCarta(request, env);
  if (ruta === 'admin/borrar' && post) return adminBorrar(request, env);

  return mal('No existe esa ruta.', 404);
}

// Para las pruebas de scripts/.
export const _pruebas = { estadoSobres, ranuraDe, empiezaRanura, ORIGEN, RANURA, RANURA_FIESTA, CORTE, CORTE_EN, CORTE2, CORTE2_EN, ARRANCA_EXP1, CARTAS, PESO_TOTAL, sortea };
