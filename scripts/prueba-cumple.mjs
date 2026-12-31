// Prueba del juego de cartas de /tcg/ contra el Worker corriendo en local.
//
// Por qué existe: el juego tiene reglas que no se ven mirando la pantalla —
// que una ranura horaria no se pueda gastar dos veces, que nadie acepte un
// trueque ajeno, que no se pueda regalar la única copia de una carta. Esto las
// comprueba de una pasada.
//
// Cómo se corre (en tres terminales, o dos y esperar):
//
//   npx wrangler d1 execute cumple --local --file=schema.sql
//   npx wrangler dev --local --port 8788
//   node scripts/prueba-cumple.mjs
//
// OJO: borra todas las tablas de la base LOCAL antes de empezar. Nunca toca la
// de producción: wrangler d1 execute sin --remote solo escribe en .wrangler/.
//
// No manda correo. Mete la liga mágica directamente en la base y la canjea,
// que es exactamente lo que hace el invitado al abrirla desde su buzón.

import { execSync } from "node:child_process";
import { webcrypto as crypto } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = process.env.CUMPLE_URL || "http://127.0.0.1:8788";

let fallos = 0;
function vale(cond, que) {
  console.log((cond ? "  ok   " : "  FALLA") + "  " + que);
  if (!cond) fallos++;
}

// En Windows, Node no puede lanzar npx.cmd sin shell. El SQL de aquí solo
// lleva comillas simples, así que envolverlo en dobles basta.
function sql(cmd) {
  const salida = execSync(
    'npx wrangler d1 execute cumple --local --json --command "' + cmd.replace(/\s+/g, " ") + '"',
    {
      cwd: RAIZ,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, WRANGLER_HIDE_BANNER: "true" },
    }
  );
  return JSON.parse(salida.slice(salida.indexOf("[")))[0].results;
}

async function huella(jeton) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(jeton));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Cada cliente lleva su propia galleta, como un navegador distinto.
function cliente() {
  let galleta = null;
  return async function pide(ruta, cuerpo) {
    const r = await fetch(BASE + "/api/cumple/" + ruta, {
      method: cuerpo === undefined ? "GET" : "POST",
      headers: {
        ...(galleta ? { Cookie: galleta } : {}),
        ...(cuerpo === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const sc = r.headers.get("set-cookie");
    if (sc) galleta = sc.split(";")[0];
    return { status: r.status, datos: await r.json().catch(() => null) };
  };
}

async function entra(correo, nombre, retraso) {
  const jeton = "prueba-" + Math.random().toString(36).slice(2);
  const t = Date.now();
  sql(`INSERT INTO ligas (huella, correo, nombre, creado, expira)
       VALUES ('${await huella(jeton)}', '${correo}', '${nombre}', ${t}, ${t + 600000})`);
  const c = cliente();
  const r = await c("canjear", { jeton });
  if (r.status !== 200) throw new Error("no canjeó: " + JSON.stringify(r.datos));
  // Se le envejece el alta para que tenga varios sobres esperando.
  if (retraso) sql(`UPDATE usuarios SET alta = alta - ${retraso} WHERE correo = '${correo}'`);
  return c;
}

// amigos va antes que usuarios: apunta a usuarios con ON DELETE CASCADE, y
// borrar primero al dueño dejaria el orden a merced de la clave ajena.
const TABLAS = ["loteria_dentro", "loteria_salas", "loteria_tablas", "amigos", "trueques",
  "cartas", "sobres", "sesiones", "ligas", "usuarios"];

// El calculo de sobres del worker, recortado y traido aqui. Se recorta en vez
// de importar porque src/cumple.js es un modulo de Worker y traerlo entero
// arrastraria el fetch y los bindings.
//
// Va arriba del todo porque el kit de bienvenida cambia las cuentas de sobres
// de TODA la suite: desde el 16 de diciembre todo el mundo tiene cinco mas.
// Las pruebas de abajo decian "4 sobres" y "un sobre" a secas, y el dia que el
// kit entro se pusieron rojas de golpe con el sitio funcionando perfectamente.
// Ahora se le pregunta al worker cuanto reparte HOY en vez de escribirlo a
// mano, asi que valen igual antes y despues de la fecha, y seguiran valiendo
// si el kit se cambia o se quita.
const fuente = readFileSync(join(RAIZ, "src/cumple.js"), "utf8").split("\r\n").join("\n");
const desde = fuente.indexOf("const RANURA = ");
const hasta = fuente.indexOf("\n}", fuente.indexOf("function estadoSobres")) + 2;
vale(desde >= 0 && hasta > 2, "se pudo recortar el calculo de sobres del worker");
const reloj = new Function(
  fuente.slice(desde, hasta) +
  "\nreturn { estadoSobres, ranuraDe, empiezaRanura, CORTE, CORTE_EN, CORTE2, CORTE2_EN, KIT, KIT_DESDE, TOPE_SOBRES };")();
const KIT_HOY = reloj.estadoSobres(0, 0, Date.now()).kit;

console.log("\n--- limpieza ---");
for (const t of TABLAS) sql(`DELETE FROM ${t}`);
console.log("  tablas vacías");

console.log("\n--- entrar ---");
const ana = await entra("ana@ejemplo.test", "Ana", 3);
let r = await ana("yo");
vale(r.datos.dentro === true, "la sesión queda abierta");
vale(r.datos.yo.nombre === "Ana", "guarda el nombre");
// Cuantas cartas hay HOY. No se escribe un numero a mano: se cuenta de las
// series que ya abrieron, que si no esta prueba se pone roja sola a las 00:00
// del 24 con el sitio funcionando perfectamente, igual que paso con el kit.
const CATALOGO_ENTERO = JSON.parse(readFileSync(join(RAIZ, "datos/cartas.json"), "utf8"));
const SERIES_HOY = CATALOGO_ENTERO.series.filter((s) => Date.now() >= s.abre);
const CARTAS_HOY = CATALOGO_ENTERO.cartas.filter((c) => SERIES_HOY.some((s) => s.id === c.serie)).length;
vale(r.datos.total === CARTAS_HOY, "el set son las cartas de las series abiertas (" + CARTAS_HOY + ")");
vale(Array.isArray(r.datos.series) && r.datos.series.length === SERIES_HOY.length,
  "y dice cuales son esas series (" + SERIES_HOY.map((s) => s.id).join(", ") + ")");
// Lo que no puede pasar nunca: que una serie sin abrir se cuele en la respuesta.
vale(r.datos.series.every((s) => SERIES_HOY.some((x) => x.id === s.id)),
  "sin colar ninguna que todavia no abre");
vale(r.datos.listos === 4 + KIT_HOY,
  `con 3 ranuras de retraso tiene ${4 + KIT_HOY} sobres (tiene ${r.datos.listos})`);
vale(r.datos.distintas === 0, "empieza sin cartas");
vale(r.datos.ultima === null, "y sin última carta");

console.log("\n--- sin galleta ---");
const fuera = cliente();
vale((await fuera("yo")).datos.dentro === false, "un desconocido no está dentro");
vale((await fuera("sobre", {})).status === 401, "y no puede abrir sobres");
vale((await fuera("gente")).status === 401, "ni ver la lista de invitados");

console.log("\n--- abrir sobres ---");
const sacadas = [];
for (let i = 0; i < 4 + KIT_HOY; i++) {
  const s = await ana("sobre", {});
  if (s.status !== 200) { vale(false, "sobre " + (i + 1) + ": " + JSON.stringify(s.datos)); break; }
  sacadas.push(s.datos.carta.num);
}
vale(sacadas.length === 4 + KIT_HOY, `salen los ${4 + KIT_HOY} sobres que tenía`);
r = await ana("sobre", {});
vale(r.status === 425, "el quinto se rechaza con 425 (dio " + r.status + ")");

r = await ana("yo");
// Nueve sobres son nueve cartas, se repartan como se repartan. Hay que
// sumar las dos cuentas: desde que la coleccion lleva solo las normales,
// mirar solo ahi daba ocho cada vez que una de las nueve salia dorada.
// Con 1/147 por carta eso es un 6% de las corridas, que es justo el tipo
// de fallo que luego nadie se cree.
const normales = Object.values(r.datos.coleccion).reduce((a, b) => a + b, 0);
const doradas = Object.values(r.datos.golds).reduce((a, b) => a + b, 0);
vale(normales + doradas === 4 + KIT_HOY,
  `tiene ${4 + KIT_HOY} copias (${normales} normales + ${doradas} gold)`);
vale(r.datos.listos === 0, "y ningún sobre pendiente");
vale(r.datos.ultima === sacadas[sacadas.length - 1], "recuerda la última que sacó");
vale(typeof r.datos.proxima === "number" && r.datos.proxima > Date.now(), "sabe cuándo es el siguiente");

console.log("\n--- la ranura no se gasta dos veces ---");
// Con un solo sobre disponible, cuatro peticiones a la vez deben repartir una
// carta. Lo impide la clave única (usuario, ranura), no que el código se
// acuerde de comprobarlo.
for (const t of TABLAS) sql(`DELETE FROM ${t}`);
const zoe = await entra("zoe@ejemplo.test", "Zoe", 0);
vale((await zoe("yo")).datos.listos === 1 + KIT_HOY,
  `recién dada de alta tiene ${1 + KIT_HOY} sobres: el suyo y el kit`);
// Y para lo que viene hace falta que le quede UNO solo: se le adelanta el alta
// tantas ranuras como reparta el kit. Con seis disponibles, cuatro peticiones
// a la vez saldrian bien por su cuenta y no se veria lo que se quiere ver.
if (KIT_HOY) sql(`UPDATE usuarios SET alta = alta + ${KIT_HOY} WHERE correo = 'zoe@ejemplo.test'`);
vale((await zoe("yo")).datos.listos === 1, "y se le deja con un solo sobre para la prueba");
const simultaneas = await Promise.all([zoe("sobre", {}), zoe("sobre", {}), zoe("sobre", {}), zoe("sobre", {})]);
const exitos = simultaneas.filter((x) => x.status === 200).length;
vale(exitos === 1, "cuatro peticiones a la vez reparten una sola carta (fueron " + exitos + ")");
vale(sql("SELECT COUNT(*) AS n FROM cartas")[0].n === 1, "y solo una carta acaba en la base");

console.log("\n--- el juego no cierra ---");
// Aqui se comprobaba el cierre del 24: con el alta muy adelantada el worker
// contestaba 409, "ya no quedan sobres". Ese final ya no existe, asi que ahora
// se vigila lo contrario, que es lo que de verdad puede romperse: por lejos que
// quede su ranura, la respuesta tiene que ser "todavia no toca" y tiene que
// haber una hora concreta en camino. Un 409 aqui significaria que alguien
// resucito el cierre sin querer.
sql("UPDATE usuarios SET alta = 9999 WHERE correo = 'zoe@ejemplo.test'");
vale((await zoe("sobre", {})).status === 425,
  "con el alta lejisimos dice que todavia no toca, no que se acabo");
const nuncaCierra = (await zoe("yo")).datos;
vale(nuncaCierra.cerrado === false, "y el juego no se da por cerrado");
vale(typeof nuncaCierra.proxima === "number" && nuncaCierra.proxima > Date.now(),
  "siempre hay un sobre en camino, con su hora puesta");

console.log("\n--- el acelerón del 23 ---");
// Ese día los sobres caen cada hora en vez de cada cuatro. Se comprueba
// por la puerta de enfrente, moviéndole el alta y preguntando qué le queda: así
// se mide el reloj que de verdad contesta, no una copia de la fórmula.
//
// Lo que se coloca es la ranura que gastaría AHORA, que es el alta más lo que
// lleva abierto; por eso hay que descontarle los sobres que ya sacó, o todo
// sale corrido por uno.
const R23 = Date.UTC(2026, 11, 23, 7, 0, 0);   // 23 dic, 00:00 en Culiacán: el corte
const UNA_H = 60 * 60 * 1000;
const yaAbrio = sql(`SELECT COUNT(*) AS n FROM sobres
  WHERE usuario = (SELECT id FROM usuarios WHERE correo = 'zoe@ejemplo.test')`)[0].n;
async function enRanura(n) {
  sql("UPDATE usuarios SET alta = " + (n - yaAbrio + KIT_HOY) + " WHERE correo = 'zoe@ejemplo.test'");
  return (await zoe("yo")).datos;
}

const CUATRO_HORAS = 4 * 60 * 60 * 1000;

// Las horas del tramo rápido caen donde deben. El día del evento va entero de
// hora en hora, de medianoche a medianoche: son 24, no 22.
//
// Se miran con empiezaRanura y NO preguntándole al worker por `proxima`: una
// ranura que ya pasó tiene el sobre listo, y entonces `proxima` vale null en
// vez de una hora. Preguntando, estas pruebas se caen solas en cuanto el reloj
// las alcanza; ya pasó con la 101 el 18 de diciembre, y el día del evento
// pasaría una vez por hora. La fórmula no es una copia: sale recortada del
// propio src/cumple.js, y justo debajo se comprueba que el worker contesta lo
// mismo cuando se le pregunta de verdad.
vale(reloj.empiezaRanura(132) === R23,
  "la ranura 132 empieza a las 00:00 del 23, donde cae el corte de la fiesta");
vale(reloj.empiezaRanura(140) === R23 + 8 * UNA_H, "la ranura 140 empieza a las 08:00 del 23");
vale(reloj.empiezaRanura(154) === R23 + 22 * UNA_H, "la 154, a las 22:00 del 23");
vale(reloj.empiezaRanura(155) === R23 + 23 * UNA_H,
  "y la 155, a las 23:00 del 23: la última que cae cada hora");

// Y aquí es donde antes se acababa el juego. Ahora empieza el tercer tramo y
// los sobres vuelven a caer cada cuatro horas, sin fecha de cierre.
//
// Las de abajo son LA prueba de que el tramo de la fiesta acaba donde debe: la
// 156 tiene que caer a las 00:00 del 24, que es cuando abre la Expansión.
// Con la fórmula y no preguntándole al worker, por lo mismo que las de arriba:
// la 156 cayó a las 00:00 del 24 y desde ese momento el worker contesta
// proxima = null, porque ese sobre ya está listo. Preguntando, estas tres se
// caían solas en cuanto el reloj las alcanzaba, y el 24 alcanzó a dos.
vale(reloj.empiezaRanura(156) === R23 + 24 * UNA_H,
  "la 156 empieza a las 00:00 del 24, justo cuando abre la Expansión");
vale(reloj.empiezaRanura(157) === R23 + 24 * UNA_H + CUATRO_HORAS,
  "y la 157 cuatro horas después, no una: el ritmo de la fiesta se queda en la fiesta");
vale(reloj.empiezaRanura(162) === R23 + 24 * UNA_H + 6 * CUATRO_HORAS,
  "la 162 cae a las 00:00 del 25, o sea seis sobres al día como antes de la fiesta");

// Y que el worker conteste esa misma hora cuando se le pregunta de verdad, que
// es lo único que la fórmula sola no demuestra. La ranura NO se escribe a mano:
// se saca del reloj y se pide la de dentro de dos, que siempre está por venir
// y por tanto siempre tiene hora. Escrita a mano, esta prueba vuelve a tener
// fecha de caducidad.
const porVenir = reloj.ranuraDe(Date.now()) + 2;
let e = await enRanura(porVenir);
vale(e.proxima === reloj.empiezaRanura(porVenir),
  "y el worker da la misma hora que la fórmula para una ranura por venir");

// Y esta es la que habría cazado el fallo al adelantar la hora a medianoche: si
// se mueve el arranque del tramo rápido y no se mueve su final, el ritmo vuelve
// a ser de cuatro horas ANTES de que abra la Expansión, o después. Las dos
// fechas tienen que ser la misma y viven en archivos distintos, así que nada
// las ata salvo esto.
const serieExp = JSON.parse(readFileSync(join(RAIZ, "datos/cartas.json"), "utf8"))
  .series.find((s) => s.id === "exp1");
vale(!!serieExp && reloj.CORTE2_EN === serieExp.abre,
  "el tramo de cada hora acaba exactamente cuando abre la Expansión");
vale(reloj.CORTE2 - reloj.CORTE === 24, "y dura el día entero: 24 sobres, uno por hora");

// El juego ya no cierra: pedir un sobre de una ranura que no ha llegado es
// "todavía no toca" (425), nunca "se acabó" (409).
vale(e.cerrado === false, "y pasada la 153 el juego no se da por cerrado");
vale((await zoe("sobre", {})).status === 425,
  "pedir uno antes de tiempo dice que todavía no toca, no que el set cerró");

// Y lo que no se puede romper: las ranuras de antes del corte conservan su hora,
// porque el alta de cada invitado está guardada como uno de esos números y si se
// movieran le cambiaría el pasado a todo el mundo.
//
// La ranura se saca de la hora real y no se escribe a pelo. Antes aqui habia un
// 101, y la prueba se cayo sola a las 05:00 UTC del 18 de diciembre, en cuanto
// el reloj alcanzo esa ranura: quien esta en una ranura ya pasada tiene el
// sobre listo, y entonces proxima vale null en vez de una hora. La prueba no se
// habia roto, se habia quedado en el pasado.
const ORIGEN_RANURAS = Date.UTC(2026, 11, 1, 9, 0, 0);
const CUATRO_H = 4 * 60 * 60 * 1000;
const laDeAhora = Math.floor((Date.now() - ORIGEN_RANURAS) / CUATRO_H);
const futura = laDeAhora + 2;
if (futura < 132) {
  vale((await enRanura(futura)).proxima === ORIGEN_RANURAS + futura * CUATRO_H,
    "una ranura de antes del corte empieza donde siempre, cada cuatro horas desde el origen");
} else {
  // Pasado el corte ya no queda ninguna de a cuatro horas por venir, asi que no
  // hay nada que mirar: las de antes son todas pasado.
  console.log("  --     la hora ya paso el corte: no quedan ranuras de a cuatro horas por venir");
}

console.log("\n--- trueques ---");
for (const t of TABLAS) sql(`DELETE FROM ${t}`);
const uno = await entra("uno@ejemplo.test", "Ana", 0);
const dos = await entra("dos@ejemplo.test", "Beto", 0);
const idUno = sql("SELECT id FROM usuarios WHERE correo = 'uno@ejemplo.test'")[0].id;
const idDos = sql("SELECT id FROM usuarios WHERE correo = 'dos@ejemplo.test'")[0].id;
sql("DELETE FROM cartas");
const t0 = Date.now();
for (let i = 0; i < 3; i++)
  sql(`INSERT INTO cartas (usuario, num, origen, obtenida) VALUES (${idUno}, '031', 'sobre', ${t0})`);
sql(`INSERT INTO cartas (usuario, num, origen, obtenida) VALUES (${idDos}, '016', 'sobre', ${t0})`);

r = await uno("gente");
vale(r.datos.gente.some((g) => g.nombre === "Beto"), "Ana ve a Beto en la lista");
vale(!JSON.stringify(r.datos.gente).includes("@"), "la lista no enseña el correo de nadie");

// La lista SI dice ahora que cartas tiene cada uno, y es un cambio pedido, no
// un descuido. Desde que no hace falta tener una carta repetida para darla,
// la pantalla pregunta al reves: eliges la carta que buscas y sale quien la
// tiene. Eso no se puede contestar sin saber quien tiene que.
//
// Antes solo se mandaba, de las que YO repetia, cuales tenia ya el otro. Lo
// que sigue sin salir de aqui es el correo de nadie.
const beto = r.datos.gente.find((g) => g.nombre === "Beto");
vale(beto.cartas && beto.cartas["016"] === 1, "la lista dice que Beto tiene la 016");
vale(beto.cartas["031"] === undefined, "y que no tiene la 031");
vale(beto.yaTiene === undefined && beto.repetidas === undefined,
  "y ya no manda las listas viejas, que salian de la regla de las repetidas");

r = await uno("trueque", { para: idDos, ofrece: "031", pide: "016" });
vale(r.status === 200, "Ana propone una repetida por la que le falta");
const oferta = r.datos.id;
vale((await uno("trueque", { para: idDos, ofrece: "016", pide: "031" })).status === 400,
  "no puede ofrecer una carta que no tiene");
// Y esto, que antes era el 400 de "solo puedes ofrecer una repetida", ahora
// vale: Rick quito esa regla. Tiene precio y es el que se acepto, que puedes
// dar tu unica copia y quedarte en 30 de 31. La pantalla lo marca, el
// servidor lo deja.
r = await dos("trueque", { para: idUno, ofrece: "016", pide: "031" });
vale(r.status === 200, "ofrecer tu unica copia ya vale: la regla de las repetidas se quito");
// Se cancela para que no estorbe a lo que viene: depende de las mismas dos
// copias que la oferta de Ana.
if (r.status === 200) await dos("responder", { id: r.datos.id, acepta: false });

const tres = await entra("tres@ejemplo.test", "Caro", 0);
vale((await tres("responder", { id: oferta, acepta: true })).status === 403,
  "un tercero no puede aceptar una oferta ajena");

r = await dos("responder", { id: oferta, acepta: true });
vale(r.status === 200 && r.datos.estado === "hecho", "Beto acepta");
const cUno = (await uno("yo")).datos.coleccion;
const cDos = (await dos("yo")).datos.coleccion;
vale(cUno["031"] === 2 && cUno["016"] === 1, "Ana queda con 2 de la 031 y 1 de la 016");
vale(cDos["016"] === undefined && cDos["031"] === 1, "Beto queda con la 031 y sin la 016");
vale((await dos("responder", { id: oferta, acepta: true })).status === 409,
  "la misma oferta no se acepta dos veces");

// Y la lista se entera del cambio: las cartas se movieron de verdad.
r = await uno("gente");
const beto2 = r.datos.gente.find((g) => g.nombre === "Beto");
vale(beto2.cartas["031"] === 1, "tras el cambio, la lista dice que Beto ya tiene la 031");
vale(beto2.cartas["016"] === undefined, "y que ya no tiene la 016");

console.log("\n--- sobres regalados ---");
// Esto nacio de un fallo en produccion que dejo a un invitado sin poder abrir
// nada. Regalar sobres se hizo primero restando de "alta", creyendo que era lo
// mismo que hace el kit. No lo es: la ranura con la que se GUARDA cada sobre
// es alta + abiertos, asi que bajar alta la empuja hacia atras, a un hueco que
// ese invitado ya gasto, y el INSERT choca con UNIQUE(usuario, ranura). Veia un
// sobre listo que al tocarlo daba error, cada vez, para siempre. No fallaba
// nada en el servidor ni en el navegador: simplemente no se podia jugar.
for (const t of TABLAS) sql(`DELETE FROM ${t}`);
const mimado = await entra("regalo@ejemplo.test", "Mimado", 0);

// Primero gasta todo lo que le toca, para tener ranuras ya ocupadas detras.
let abrio = 0;
while (abrio < 40 && (await mimado("sobre", {})).status === 200) abrio++;
vale(abrio > 0, `gasta primero los suyos (${abrio})`);
vale((await mimado("sobre", {})).status === 425, "y se queda sin ninguno listo");

const comoEstaba = sql("SELECT ranura FROM sobres ORDER BY ranura").map((f) => f.ranura);

// Ahora el regalo, igual que lo hace el panel.
const REGALO = 3;
sql(`UPDATE usuarios SET regalo = regalo + ${REGALO} WHERE correo = 'regalo@ejemplo.test'`);
// Y en cuanto se le dan, el sitio ya sabe que esos tres son de regalo: es lo
// que hace que el sobre salga de otro color. Antes de esto "regalo" era solo
// un desplazamiento de ranuras y no habia forma de señalar un sobre.
vale((await mimado("yo")).datos.regalo === REGALO,
  `le quedan ${REGALO} de regalo por abrir`);
let repartidos = 0;
for (let i = 1; i <= REGALO; i++) {
  const r = await mimado("sobre", {});
  vale(r.status === 200, `el regalado ${i} se abre de verdad`);
  if (r.status === 200) repartidos++;
}

// Al abrirlos se gastan, y eso se cuenta aparte: "regalo" no baja nunca, que
// es el desplazamiento de las ranuras y bajarlo le quitaria los sobres. Si
// alguna vez se gastan de "regalo", esta pareja de comprobaciones salta.
{
  const tras = sql(`SELECT regalo, regalo_abierto FROM usuarios
    WHERE correo = 'regalo@ejemplo.test'`)[0];
  vale(tras.regalo_abierto === REGALO,
    `los ${REGALO} regalados quedan marcados como gastados (${tras.regalo_abierto})`);
  vale(tras.regalo === REGALO,
    `y el total regalado no baja, que es lo que le adelanta las ranuras (${tras.regalo})`);
  vale((await mimado("yo")).datos.regalo === 0,
    "asi que ya no le quedan de regalo y el sobre vuelve a ser el de siempre");
}

// Entre que empezo la prueba y llegamos aqui el reloj puede haber cruzado
// una ranura y haberle tocado un sobre de los suyos, que no tiene nada que
// ver con el regalo. Se vacia lo que haya antes de contar: si no, esto
// falla cada vez que la prueba cae encima de un cambio de ranura, y ya
// paso una vez (6 -> 10 donde se esperaba 6 -> 9). La prueba iba contra el
// reloj sin saberlo.
let ultimo;
while ((ultimo = (await mimado("sobre", {})).status) === 200) repartidos++;
vale(ultimo === 425, "y despues vuelve a esperar turno");

// Lo que de verdad fallaba: la ranura no puede volver sobre sus pasos.
const ahora = sql("SELECT ranura FROM sobres ORDER BY ranura").map((f) => f.ranura);
vale(ahora.length === comoEstaba.length + repartidos,
  `quedan ${repartidos} sobres mas guardados (${comoEstaba.length} -> ${ahora.length})`);
vale(new Set(ahora).size === ahora.length, "sin dos sobres en la misma ranura");
vale(ahora.every((n, i) => i === 0 || n > ahora[i - 1]), "y las ranuras solo avanzan");
vale(Math.min(...ahora.slice(comoEstaba.length)) > Math.max(...comoEstaba) - ahora.length,
  "los regalados no se meten por detras de los ya gastados");

// Y que no se vuelva a hacer de la otra forma.
vale(!/UPDATE usuarios SET alta = alta - /.test(fuente),
  "regalar sobres no toca el alta, que es lo que rompio al invitado");
vale(/UPDATE usuarios SET regalo = regalo \+ /.test(fuente),
  "sino que suma en una columna aparte, como el kit");

console.log("\n--- salir ---");
await uno("salir", {});
vale((await uno("yo")).datos.dentro === false, "al salir se cierra la sesión");

console.log("\n--- las rutas que se fueron con la fiesta ---");
for (const t of TABLAS) sql(`DELETE FROM ${t}`);
const lia = await entra("lia@ejemplo.test", "Lia", 0);
const max = await entra("max@ejemplo.test", "Max", 0);
const nel = await entra("nel@ejemplo.test", "Nel", 0);


const sinSesion = cliente();

// La fiesta fue el 23 de diciembre de 2026 y el formulario se fue con ella.
// Lo que se vigila es que la ruta NO CONTESTE, no solo que nadie la enlace:
// mientras contestara seguiria escribiendo en las cuatro columnas de la
// asistencia por una fiesta que ya paso. Las columnas se quedan en la base,
// que son el registro de quien vino y que comio, pero ya no las lee nadie:
// el panel dejo de enseñarlas seis dias despues de la fiesta.
vale(!("rsvp" in (await lia("yo")).datos), "/yo ya no manda la respuesta de la asistencia");
vale((await lia("rsvp", { nombre: "Lia", asiste: true, acomp: 2, plato: "angus" })).status === 404,
  "y la ruta que la guardaba ya no responde");
vale((await sinSesion("rsvp", { asiste: true })).status === 404, "tampoco sin sesion");

// La lista publica de quien viene ya no existe: lo que hacia se ve ahora en
// el panel, filtrando. Se comprueba que la ruta este cerrada de verdad y no
// solo sin enlace, porque mientras conteste sigue enseñando los nombres de
// todos los invitados a cualquiera que sepa la direccion.
r = await sinSesion("asistentes");
vale(r.status === 404, "la lista publica de quien viene ya no responde");

// El top 5 tambien se fue. La ruta tiene que estar cerrada de verdad y no
// solo sin enlace: mientras conteste sigue dando nombres de invitados a
// cualquiera con sesion.
r = await sinSesion("tabla");
vale(r.status === 404, "la ruta del top 5 ya no existe");
vale((await lia("tabla")).status === 404, "ni con sesion");

vale((await lia("sobre", {})).status === 200, "Lia abre su sobre");
// --- las gold no se cambian ---
// Se siembra la situacion en vez de esperar a que salga sola: antes esto
// dependia de que a Lia le tocara una repetida en la tanda, y las tandas en
// que no le tocaba se saltaban la prueba sin decir nada. Justo la prueba que
// mas importa de las dos cosas nuevas.
{
  const yoId = sql(`SELECT id FROM usuarios WHERE correo = 'lia@ejemplo.test'`)[0].id;
  const otroId = sql(`SELECT id FROM usuarios WHERE correo = 'max@ejemplo.test'`)[0].id;
  sql(`DELETE FROM cartas WHERE usuario IN (${yoId}, ${otroId}) AND num IN ('028', '029')`);
  // Lia: dos normales de la 028. Max: una de la 029, para que haya que pedir.
  sql(`INSERT INTO cartas (usuario, num, origen, obtenida, gold) VALUES
    (${yoId}, '028', 'sobre', 1, 0), (${yoId}, '028', 'sobre', 2, 0),
    (${otroId}, '029', 'sobre', 3, 0)`);

  let t = await lia("trueque", { para: otroId, ofrece: "028", pide: "029" });
  vale(t.status === 200, "con dos copias normales la oferta entra");
  if (t.status === 200) await lia("responder", { id: t.datos.id, acepta: false });

  // Las dos pasan a gold y se queda sin ninguna normal que dar. Una dorada
  // no cuenta como normal, y eso es lo que se comprueba aqui. Antes bastaba
  // con dorar una, porque hacian falta dos copias; desde que basta con tener
  // la carta, hay que dorar las dos para dejarla sin nada que ofrecer.
  sql(`UPDATE cartas SET gold = 1 WHERE usuario = ${yoId} AND num = '028'`);
  t = await lia("trueque", { para: otroId, ofrece: "028", pide: "029" });
  vale(t.status === 400, "con las dos en gold ya no le queda normal que ofrecer");

  // Y en modo dorada tampoco entra, porque la 029 de Max es normal. El aviso
  // va con el nombre que lee el jugador, no con el interno: este mensaje se
  // lo come alguien en la pantalla, asi que tiene que decir STRICKE.
  t = await lia("trueque", { para: otroId, ofrece: "028", pide: "029", gold: true });
  vale(t.status === 400, "ni en modo dorada, que la del otro es normal");
  vale(/stricke/i.test(t.datos.error || ""), "y el aviso lo dice con su nombre");

  // Y al reves: no se puede pedir en normal lo que el otro solo tiene en
  // gold. Lia recupera sus dos normales para que el 400 venga de lo que tiene
  // Max y no de lo que le falta a ella.
  sql(`UPDATE cartas SET gold = 0 WHERE usuario = ${yoId} AND num = '028'`);
  sql(`UPDATE cartas SET gold = 1 WHERE usuario = ${otroId} AND num = '029'`);
  t = await lia("trueque", { para: otroId, ofrece: "028", pide: "029" });
  vale(t.status === 400, "ni pedir lo que el otro solo tiene en gold");

  // Lo que mas duele si se escapa: que al aceptar se mueva una gold. Se deja
  // una oferta buena en el aire y luego se le quita por debajo la copia
  // normal, que es lo que pasaria si en medio se la cambiara a otro.
  sql(`UPDATE cartas SET gold = 0 WHERE usuario = ${yoId} AND num = '028'`);
  sql(`UPDATE cartas SET gold = 0 WHERE usuario = ${otroId} AND num = '029'`);
  t = await lia("trueque", { para: otroId, ofrece: "028", pide: "029" });
  const abierta = t.status === 200 ? t.datos.id : 0;
  sql(`UPDATE cartas SET gold = 1 WHERE usuario = ${yoId} AND num = '028'`);
  const acepta = await max("responder", { id: abierta, acepta: true });
  // 409 y no 400: el servidor lo trata como lo que es, una oferta que se
  // quedo vieja, y de paso la marca caducada.
  vale(abierta && acepta.status === 409,
    "al aceptar, si lo unico que queda es gold, no se manda: se cae la oferta");
  const siguen = sql(`SELECT COUNT(*) AS n FROM cartas
    WHERE usuario = ${yoId} AND num = '028' AND gold = 1`)[0].n;
  vale(siguen === 2, "y las dos gold se quedan con su dueño (" + siguen + ")");

  // Y la coleccion las cuenta como carta: tener solo la gold no deja un hueco.
  const suyo = await lia("yo");
  vale(suyo.datos.coleccion["028"] === undefined && suyo.datos.golds["028"] === 2,
    "con las dos copias en gold, la coleccion no la cuenta y el apartado si");

  sql(`DELETE FROM cartas WHERE usuario IN (${yoId}, ${otroId}) AND num IN ('028', '029')`);
  sql(`DELETE FROM trueques WHERE ofrece = '028' OR pide = '029'`);
}

// --- el tope de ofertas abiertas ---
// Esto no tenia ninguna prueba y el numero estaba suelto en mitad de la
// funcion. Lo que se comprueba es el borde exacto: con una menos del tope
// entra, y la siguiente ya no.
{
  const tope = parseInt((fuente.match(/const TOPE_OFERTAS = (\d+);/) || [])[1], 10);
  vale(tope === 20, "el tope de ofertas en pie es 20 (" + tope + ")");

  const yoId = sql(`SELECT id FROM usuarios WHERE correo = 'lia@ejemplo.test'`)[0].id;
  const otroId = sql(`SELECT id FROM usuarios WHERE correo = 'max@ejemplo.test'`)[0].id;
  sql(`DELETE FROM trueques WHERE de = ${yoId} OR para = ${yoId}`);
  sql(`DELETE FROM cartas WHERE usuario IN (${yoId}, ${otroId}) AND num IN ('028', '029')`);
  sql(`INSERT INTO cartas (usuario, num, origen, obtenida, gold) VALUES
    (${yoId}, '028', 'sobre', 1, 0), (${otroId}, '029', 'sobre', 2, 0)`);

  // Las de relleno se siembran a mano. Montarlas por la API pediria veinte
  // cartas distintas en las dos manos y no probaria nada que no pruebe esto,
  // que es si el tope esta donde se cree que esta.
  const relleno = [];
  for (let i = 0; i < tope - 1; i++) {
    relleno.push(`(${yoId}, ${otroId}, '028', '029', 'abierto', ${9000 + i}, 0)`);
  }
  sql(`INSERT INTO trueques (de, para, ofrece, pide, estado, creado, gold)
    VALUES ${relleno.join(",")}`);

  let t = await lia("trueque", { para: otroId, ofrece: "028", pide: "029" });
  vale(t.status === 200, "con " + (tope - 1) + " en pie, la que hace " + tope + " entra");
  t = await lia("trueque", { para: otroId, ofrece: "028", pide: "029" });
  vale(t.status === 400 && /demasiadas/i.test(t.datos.error || ""),
    "y la siguiente ya no, que es donde esta el tope");

  // Y una que deja de estar en pie libera su sitio: el tope es de abiertas,
  // no de cuantas has mandado en tu vida.
  sql(`UPDATE trueques SET estado = 'rechazado' WHERE de = ${yoId}
    AND estado = 'abierto' AND id = (SELECT MIN(id) FROM trueques WHERE de = ${yoId})`);
  t = await lia("trueque", { para: otroId, ofrece: "028", pide: "029" });
  vale(t.status === 200, "al cerrarse una, vuelve a caber otra");

  sql(`DELETE FROM trueques WHERE de = ${yoId} OR para = ${yoId}`);
  sql(`DELETE FROM cartas WHERE usuario IN (${yoId}, ${otroId}) AND num IN ('028', '029')`);
}

{
  const yoId = sql(`SELECT id FROM usuarios WHERE correo = 'lia@ejemplo.test'`)[0].id;
  sql(`DELETE FROM cartas WHERE usuario = ${yoId} AND num = '014'`);
  const t = Date.now();

  const diez = Array.from({ length: 10 }, () => `(${yoId}, '014', 'sobre', ${t}, 0)`).join(",");
  sql(`INSERT INTO cartas (usuario, num, origen, obtenida, gold) VALUES ${diez}`);
  let r = await lia("forja", { num: "014" });
  vale(r.status === 409, "con diez copias todavia no se forja");

  sql(`INSERT INTO cartas (usuario, num, origen, obtenida, gold)
       VALUES (${yoId}, '014', 'sobre', ${t}, 0)`);
  r = await lia("forja", { num: "014" });
  vale(r.status === 200, "con la once si");
  vale(r.datos && r.datos.coleccion["014"] === 1,
    "te queda una normal, asi que la coleccion no se encoge");
  vale(r.datos && r.datos.golds["014"] === 1, "y sale una STRICKE nueva");

  // Lo que hay en la base, que es lo unico que no puede mentir.
  const quedan = sql(`SELECT gold, COUNT(*) AS n FROM cartas
                      WHERE usuario = ${yoId} AND num = '014' GROUP BY gold`);
  const normales = (quedan.find((f) => f.gold === 0) || { n: 0 }).n;
  const doradas = (quedan.find((f) => f.gold === 1) || { n: 0 }).n;
  vale(normales === 1 && doradas === 1,
    `once copias quedaron en una normal y una dorada (${normales} + ${doradas})`);

  r = await lia("forja", { num: "014" });
  vale(r.status === 409, "y con lo que queda no se puede repetir");

  vale((await lia("forja", { num: "999" })).status === 400, "una carta que no existe, no");
  vale((await sinSesion("forja", { num: "014" })).status === 401, "y sin sesion tampoco");
}

{
  // Cuatro forjas a la vez sobre las mismas once copias. Sin la transaccion
  // esto daria dos doradas por once cartas, o peor, veinte copias borradas y
  // una sola dorada. Es la prueba que justifica el orden de ahi arriba.
  const yoId = sql(`SELECT id FROM usuarios WHERE correo = 'lia@ejemplo.test'`)[0].id;
  sql(`DELETE FROM cartas WHERE usuario = ${yoId} AND num = '021'`);
  const t = Date.now();
  const once = Array.from({ length: 11 }, () => `(${yoId}, '021', 'sobre', ${t}, 0)`).join(",");
  sql(`INSERT INTO cartas (usuario, num, origen, obtenida, gold) VALUES ${once}`);

  const golpes = await Promise.all([1, 2, 3, 4].map(() => lia("forja", { num: "021" })));
  const cuajaron = golpes.filter((x) => x.status === 200).length;
  vale(cuajaron === 1, `de cuatro forjas a la vez solo cuaja una (cuajaron ${cuajaron})`);

  const f = sql(`SELECT gold, COUNT(*) AS n FROM cartas
                 WHERE usuario = ${yoId} AND num = '021' GROUP BY gold`);
  const nn = (f.find((x) => x.gold === 0) || { n: 0 }).n;
  const nd = (f.find((x) => x.gold === 1) || { n: 0 }).n;
  vale(nn === 1 && nd === 1,
    `y la base queda igual que con una sola (${nn} normal + ${nd} dorada)`);
}

// --- las STRICKES se cambian, pero solo por otra STRICKE ---
// La trampa de este bloque es a proposito: los dos acaban teniendo la misma
// carta en las dos versiones. Ahi es donde un trueque puede llevarse la copia
// que no era, y eso no se nota mirando la pantalla, solo la base.
{
  const yoId = sql(`SELECT id FROM usuarios WHERE correo = 'lia@ejemplo.test'`)[0].id;
  const otroId = sql(`SELECT id FROM usuarios WHERE correo = 'max@ejemplo.test'`)[0].id;
  sql(`DELETE FROM cartas WHERE usuario IN (${yoId}, ${otroId}) AND num IN ('011','017','023')`);
  sql(`DELETE FROM trueques WHERE ofrece IN ('011','017','023') OR pide IN ('011','017','023')`);
  const t = Date.now();
  sql(`INSERT INTO cartas (usuario, num, origen, obtenida, gold) VALUES
       (${yoId}, '011', 'sobre', ${t}, 1),
       (${yoId}, '023', 'sobre', ${t}, 1),
       (${yoId}, '017', 'sobre', ${t}, 0),
       (${yoId}, '017', 'sobre', ${t}, 0),
       (${otroId}, '017', 'sobre', ${t}, 1),
       (${otroId}, '011', 'sobre', ${t}, 0),
       (${otroId}, '011', 'sobre', ${t}, 0),
       (${otroId}, '023', 'sobre', ${t}, 0)`);

  const cuenta = (u, num, gold) => sql(`SELECT COUNT(*) AS n FROM cartas
    WHERE usuario = ${u} AND num = '${num}' AND gold = ${gold}`)[0].n;

  // Pedirle en dorada algo que solo tiene normal.
  let r = await lia("trueque", { para: otroId, ofrece: "023", pide: "011", gold: true });
  vale(r.status === 400, "no se pide en STRICKE lo que el otro solo tiene normal");
  vale(/STRICKE/.test(r.datos.error || ""), "y el aviso lo dice");

  // Ofrecer como normal una que solo tienes dorada.
  r = await lia("trueque", { para: otroId, ofrece: "011", pide: "023", gold: false });
  vale(r.status === 400, "ni se ofrece como normal una que solo tienes dorada");

  // Y lo que si vale: dorada por dorada.
  r = await lia("trueque", { para: otroId, ofrece: "011", pide: "017", gold: true });
  vale(r.status === 200, "una STRICKE por otra STRICKE si");
  const idOro = r.status === 200 ? r.datos.id : 0;
  vale(sql(`SELECT gold FROM trueques WHERE id = ${idOro}`)[0].gold === 1,
    "y el trueque se guarda marcado como de STRICKES");

  vale((await max("responder", { id: idOro, acepta: true })).status === 200,
    "el otro lo acepta");
  vale(cuenta(yoId, "017", 1) === 1 && cuenta(otroId, "011", 1) === 1,
    "las dos doradas cambiaron de dueño");
  // Lo que NO se tenia que mover: sus normales de esos mismos numeros.
  vale(cuenta(otroId, "011", 0) === 2 && cuenta(yoId, "017", 0) === 2,
    "y las normales de esos mismos numeros se quedaron donde estaban");

  // Ahora los dos tienen la 011 y la 017 en las dos versiones. Un trueque de
  // normales entre ellos tiene que llevarse las normales y no tocar las
  // doradas. Este es el fallo que mas duele y el que no se ve en pantalla.
  r = await max("trueque", { para: yoId, ofrece: "011", pide: "017", gold: false });
  vale(r.status === 200, "y un trueque de normales de esas mismas cartas tambien vale");
  const idNor = r.status === 200 ? r.datos.id : 0;
  vale(sql(`SELECT gold FROM trueques WHERE id = ${idNor}`)[0].gold === 0,
    "guardado como de normales");
  vale((await lia("responder", { id: idNor, acepta: true })).status === 200, "se acepta");

  vale(cuenta(otroId, "011", 1) === 1 && cuenta(yoId, "017", 1) === 1,
    "las doradas siguen intactas despues del trueque de normales");
  vale(cuenta(otroId, "011", 0) === 1 && cuenta(yoId, "017", 0) === 1,
    "y lo que se movio fue una normal de cada lado");

  sql(`DELETE FROM cartas WHERE usuario IN (${yoId}, ${otroId}) AND num IN ('011','017','023')`);
  sql(`DELETE FROM trueques WHERE ofrece IN ('011','017','023') OR pide IN ('011','017','023')`);
}




console.log("\n--- el panel ---");
// Es la superficie mas peligrosa del sitio: desde aqui se borran cuentas
// enteras y no se deshace. Lo que se vigila aqui NO es que el panel funcione,
// sino que no funcione para quien no debe, que es la mitad que puede fallar
// en silencio.
//
// No se prueba el caso bueno porque no se puede: del correo del admin solo
// esta guardado su SHA-256, justamente para no escribirlo en un repositorio
// publico, asi que la suite no tiene con que entrar. Ese lado se comprueba
// abriendo /admin/.
for (const t of TABLAS) sql(`DELETE FROM ${t}`);
const dona = await entra("dona@ejemplo.test", "Doña Nadie", 0);
const nadie = cliente();
// Se apunta a un invitado que EXISTE, y con datos validos. Con un id
// inventado esta prueba pasaba en falso: sin guardia, el endpoint llegaba a
// buscar el invitado, no lo encontraba y devolvia 404 igual, asi que un panel
// abierto de par en par se veia idéntico a uno cerrado. Apuntando a alguien
// real, sin guardia la peticion saldria bien y la prueba se cae.
//
// Por eso tambien se mira el mensaje: 404 lo dan las dos cosas, y el unico que
// dice "ruta" es la guardia.
const idDona = sql("SELECT id FROM usuarios WHERE correo = 'dona@ejemplo.test'")[0].id;
const RUTAS_PANEL = [
  ["admin/gente", undefined],
  ["admin/liga", { id: idDona }],
  ["admin/sobres", { id: idDona, sobres: 20 }],
  ["admin/nombre", { id: idDona, nombre: "Pirata" }],
  ["admin/borrar", { id: idDona, confirma: "Doña Nadie" }],
];
for (const [ruta, cuerpo] of RUTAS_PANEL) {
  const a = await dona(ruta, cuerpo);
  vale(a.status === 404 && /esa ruta/.test((a.datos && a.datos.error) || ""),
    `un invitado normal no pasa de ${ruta}`);
  const b = await nadie(ruta, cuerpo);
  vale(b.status === 404 && /esa ruta/.test((b.datos && b.datos.error) || ""),
    `y sin sesion tampoco pasa de ${ruta}`);
}
// Y que el intento no haya hecho nada: sigue con su nombre y sus sobres.
const trasElIntento = (await dona("yo")).datos;
vale(trasElIntento.yo.nombre === "Doña Nadie",
  `el intento no le cambio el nombre (se llama "${trasElIntento.yo.nombre}")`);
vale((await dona("yo")).datos.listos < 20, "ni le regalo los veinte sobres que pidio");
vale(trasElIntento.dentro === true, "ni borro la cuenta desde la que se intento");

// Si mañana se añade otro endpoint del panel y se olvida la guardia, el
// agujero no se ve de ninguna otra forma: la ruta funcionaria perfectamente,
// solo que para cualquiera. Por eso se mira el fuente y no solo las
// respuestas, que solo cubren las rutas que hoy existen.
const funcionesPanel = [...fuente.matchAll(/async function (admin[A-Za-z]+)\s*\(/g)].map((m) => m[1]);
vale(funcionesPanel.length >= 5, `estan las funciones del panel (${funcionesPanel.length})`);
const sinGuardia = funcionesPanel.filter((n) => {
  const i = fuente.indexOf("async function " + n + "(");
  return !/quienAdmin\(request, env\)/.test(fuente.slice(i, fuente.indexOf("\n}", i)));
});
vale(sinGuardia.length === 0,
  `toda funcion del panel comprueba el admin${sinGuardia.length ? ": " + sinGuardia.join(", ") : ""}`);
// Y que el correo del admin no se haya colado en claro en ningun sitio.
const huellaAdmin = (fuente.match(/const ADMIN_HUELLA = '([0-9a-f]+)'/) || [])[1];
vale(huellaAdmin && huellaAdmin.length === 64, "el admin se guarda como SHA-256, no como correo");
vale(!/@gmail\.com|@hotmail\.|@outlook\./i.test(fuente), "no hay ningun correo personal escrito en el worker");

// Una clase mal escrita en el panel no da error en ningun sitio: el elemento
// se queda sin regla y hereda los 16px del documento, que al lado de una
// tipografia de 6px sale tres veces mas grande y descuadra la fila entera.
// Paso de verdad con "linea label", que parecia un selector CSS y eran dos
// clases, de las cuales solo una existia.
const panel = readFileSync(join(RAIZ, "public/admin/index.html"), "utf8");


// --- el panel suena ---
// Tres enganches cubren todo: el boton, el resultado y la cabecera de fila.
vale(/function blip\(cual\)/.test(panel) && /createOscillator/.test(panel),
  "el panel tiene sus propios blips, como el juego");
vale(/b\.addEventListener\("click", function\(\)\{ blip\("tic"\); \}\);/.test(panel),
  "suena cualquier boton, tambien los que se añadan luego");
vale(panel.includes('blip(!r.ok ? "error"') &&
     panel.includes('(ruta === "borrar" || ruta === "quitarcarta") ? "baja" : "listo");'),
  "y cada accion suena segun como acabe: quitar y borrar bajan, el resto sube");
// Borrar a alguien sale bien, pero no es para celebrarlo.
vale(/cual === "baja"/.test(panel) && /\[784, 659, 523\]/.test(panel),
  "borrar baja en vez de subir, que no es lo mismo que regalar sobres");
const estiloPanel = panel.slice(panel.indexOf("<style>"), panel.indexOf("</style>"));
const clasesPanel = new Set();
for (const m of panel.matchAll(/(?:className = |pon\([a-zA-Z0-9_]+, )"([a-z0-9 -]+)"/g))
  for (const c of m[1].split(" ").filter(Boolean)) clasesPanel.add(c);
vale(clasesPanel.size >= 8, `se leyeron las clases del panel (${clasesPanel.size})`);
const huerfanas = [...clasesPanel].filter((c) => !new RegExp("\\." + c + "[^a-z0-9-]").test(estiloPanel));
vale(huerfanas.length === 0,
  `toda clase del panel tiene su regla${huerfanas.length ? ": " + huerfanas.join(", ") : ""}`);

// Y que las llaves del <style> cierren, como en la pagina del juego.
let hondoPanel = 0, pisoPanel = 0;
for (const ch of estiloPanel) { if (ch === "{") hondoPanel++; else if (ch === "}") { hondoPanel--; if (hondoPanel < pisoPanel) pisoPanel = hondoPanel; } }
vale(hondoPanel === 0 && pisoPanel === 0, `las llaves del panel cuadran (acaba en ${hondoPanel}, baja hasta ${pisoPanel})`);

console.log("\n--- el perfil ---");
{
  // El catalogo, el esquema y la pagina se leen aqui mismo: los de la seccion
  // de abajo (cat, esq, pagina) se declaran despues de este punto del archivo,
  // y un const no existe antes de su linea aunque el archivo entero ya este
  // cargado. Da un error raro de leer, "Cannot access before initialization",
  // que no es que falten: es que todavia no les toca.
  const catP = JSON.parse(readFileSync(join(RAIZ, "datos/cartas.json"), "utf8"));
  const esqP = readFileSync(join(RAIZ, "schema.sql"), "utf8");
  const paginaP = readFileSync(join(RAIZ, "public/tcg/index.html"), "utf8");

  for (const t of TABLAS) sql(`DELETE FROM ${t}`);
  const unoP = await entra("perfa@ejemplo.test", "Perfila", 0);
  const dosP = await entra("perfb@ejemplo.test", "Perfilo", 0);
  const idA = sql("SELECT id FROM usuarios WHERE correo = 'perfa@ejemplo.test'")[0].id;
  const idB = sql("SELECT id FROM usuarios WHERE correo = 'perfb@ejemplo.test'")[0].id;
  const t0 = Date.now();
  // Dos copias de la 001 a proposito: es lo que NO se puede deducir desde fuera.
  sql(`INSERT INTO cartas (usuario, num, origen, obtenida) VALUES (${idA}, '001', 'sobre', ${t0})`);
  sql(`INSERT INTO cartas (usuario, num, origen, obtenida) VALUES (${idA}, '001', 'sobre', ${t0})`);
  sql(`INSERT INTO cartas (usuario, num, origen, obtenida) VALUES (${idA}, '002', 'trueque', ${t0})`);
  sql(`INSERT INTO cartas (usuario, num, origen, obtenida, gold) VALUES (${idA}, '004', 'forja', ${t0}, 1)`);

  const mio = (await unoP("perfil")).datos;
  vale(mio.yo === true, "mi perfil se sabe mio");
  vale(mio.nombre === "Perfila", "y trae mi nombre");
  vale(mio.cartas.distintas === 2, "cuenta 2 cartas distintas, no 3 copias");
  vale(mio.cartas.strickes === 1, "y una STRICKE aparte");

  // LO QUE RICK PIDIO, y se comprueba en la respuesta y no en la pantalla.
  //
  // La regla empezo siendo "el perfil nunca dice cuantas de cada una" y el 23
  // de diciembre Rick la abrio: la ven TU y TUS AMIGOS, nadie mas. Lo que
  // protege sigue siendo lo mismo: a un desconocido no se le dice que a alguien
  // le sobra una copia, porque eso cambia lo que esa carta vale en un trueque
  // sin que el que la da se entere. A un amigo se le dice porque para eso
  // aceptaste serlo.
  vale(Array.isArray(mio.tiene) && mio.tiene.join() === "001,002",
    "dice cuales tiene, en orden");
  vale(mio.copias && mio.copias["001"] === 2, "en el tuyo si dice cuantas de cada una");

  // Cuantos sobres ha abierto tampoco sale, ni en el propio. Lo pidio Rick. Se
  // mira en la respuesta y no en la pantalla porque esconderlo al pintar lo
  // dejaria viajando, y cualquiera que abra la respuesta lo leeria igual.
  vale(mio.sobres === undefined, "el perfil no dice cuantos sobres ha abierto");
  // Pero el logro que depende de esa cuenta sigue funcionando: la cuenta se
  // hace en el servidor y solo sale la marca, no el numero.
  vale(mio.logros.some((l) => l.id === "abridor"), "y el logro de Abridor sigue estando");

  // El perfil de otro: lo mismo, pero sin poder tocarlo.
  const suyo = (await dosP("perfil?id=" + idA)).datos;
  vale(suyo.yo === false, "el perfil de otro no se marca como mio");
  // EL QUE IMPORTA: un desconocido no recibe el numero. Ni escondido en la
  // respuesta para que lo tape la pantalla: no viaja.
  vale(suyo.copias === undefined, "pero a quien no es tu amigo no le dice cuantas de cada una");
  vale(suyo.amigo === false, "y le dice que no sois amigos");
  vale(JSON.stringify(suyo).indexOf('"001":2') < 0, "ese numero no viaja por ningun otro sitio");
  vale(suyo.tiene.join() === "001,002", "y tambien dice cuales tiene");
  vale(JSON.stringify(suyo).indexOf("@") < 0, "sin el correo de nadie");
  vale(suyo.sobres === undefined, "ni cuantos sobres ha abierto");

  // La maquina no es una persona: no colecciona ni abre sobres, asi que un
  // perfil suyo estaria vacio.
  const maq = sql("SELECT id FROM usuarios WHERE correo = 'maquina@jrhm.local'")[0];
  if (maq) vale((await unoP("perfil?id=" + maq.id)).status === 404, "la maquina no tiene perfil");

  // --- el avatar ---
  vale((await unoP("avatar", { num: "003" })).status === 403,
    "no te puedes poner de avatar una carta que no es tuya");
  vale((await unoP("avatar", { num: "999" })).status === 400, "ni una que no existe");
  // Y esta es la que importa mientras una serie siga cerrada: pedirla no solo
  // falla, contesta lo mismo que una carta inventada. Un error distinto seria
  // un si: contaria que esa carta existe pero todavia no.
  const exp = catP.cartas.find((c) => c.serie === "exp1");
  const seriesVivas = catP.series.filter((s) => Date.now() >= s.abre).map((s) => s.id);
  if (exp && seriesVivas.indexOf("exp1") < 0) {
    const r1 = await unoP("avatar", { num: exp.num });
    const r2 = await unoP("avatar", { num: "999" });
    vale(r1.status === r2.status && r1.datos.error === r2.datos.error,
      "una carta de una serie que no abrio da el mismo error que una inventada");
  }
  vale((await unoP("avatar", { num: "001" })).status === 200, "y si es tuya, se pone");
  vale((await unoP("perfil")).datos.avatar.num === "001", "y queda guardado");

  // --- el nombre, unico ---
  vale((await unoP("nombre", { nombre: "Perfilo" })).status === 409,
    "no te puedes poner el nombre de otro");
  vale((await unoP("nombre", { nombre: "  perfilo  " })).status === 409,
    "ni el mismo con mayusculas y espacios de sobra");
  vale((await unoP("nombre", { nombre: "A" })).status === 400, "ni uno de una letra");
  vale((await unoP("nombre", { nombre: "Perfila Dos" })).status === 200, "uno libre si");
  vale(sql("SELECT nombre FROM usuarios WHERE id = " + idA)[0].nombre === "Perfila Dos",
    "y se guarda");
  // Ponerse el suyo otra vez no puede fallar: el unico que lo tiene es el.
  vale((await unoP("nombre", { nombre: "Perfila Dos" })).status === 200,
    "y puede volver a ponerse el que ya tenia");

  // El indice de la base es quien manda de verdad, no la comprobacion de antes.
  vale(esqP.includes("CREATE UNIQUE INDEX IF NOT EXISTS usuarios_nombre"),
    "la base tiene el indice que impide dos nombres iguales");
  vale(/avatar\s+TEXT/.test(esqP), "y la columna del avatar");

  // Sin sesion no se ve ningun perfil.
  // --- el color del perfil ---
  // Solo valen los de la lista del worker. Un color de CSS cualquiera no entra,
  // aunque sea valido: sobre el fondo negro casi cualquiera sale ilegible, y la
  // lista ya esta probada.
  vale(Array.isArray(mio.colores) && mio.colores.length >= 4,
    "tu propio perfil trae la lista de colores");
  vale(mio.colores.every((c) => /^#[0-9a-f]{6}$/.test(c)), "y todos son colores de verdad");
  vale(mio.color === null, "de salida no tienes ninguno elegido: mandan los de siempre");
  vale((await unoP("color", { color: "#ff0000" })).status === 400, "un color de fuera de la lista no entra");
  vale((await unoP("color", { color: "rojo" })).status === 400, "ni algo que ni siquiera es un color");
  const elegido = mio.colores[1];
  vale((await unoP("color", { color: elegido })).status === 200, "uno de la lista si");
  vale((await unoP("perfil")).datos.color === elegido, "y se guarda");
  // Lo ve todo el mundo, igual que el avatar: es parte de como se presenta uno.
  vale((await dosP("perfil?id=" + idA)).datos.color === elegido, "y los demas lo ven");
  // Pero la lista NO viaja en el perfil ajeno: alli no hay nada que elegir.
  vale((await dosP("perfil?id=" + idA)).datos.colores === undefined,
    "la lista de colores no viaja en el perfil de otra persona");
  vale((await unoP("color", { color: null })).status === 200, "y se puede volver al de siempre");
  vale((await unoP("perfil")).datos.color === null, "que en la base es ninguno");
  vale(/\bcolor\s+TEXT\b/.test(esqP), "la base tiene la columna del color");

  vale((await sinSesion("perfil")).status === 401, "un desconocido no ve perfiles");
  vale((await sinSesion("nombre", { nombre: "Nadie" })).status === 401, "ni cambia nombres");
  vale((await sinSesion("color", { color: "#45f3ff" })).status === 401, "ni se pinta el perfil");

  // --- la pantalla ---
  vale(paginaP.includes('id="ver-perf"'), "hay un boton para abrir el perfil");
  vale(paginaP.includes('id="perf"') && paginaP.includes('id="perf-cuerpo"'), "y su panel");
  vale(paginaP.includes("#perf{z-index:55}"),
    "el perfil va por encima del panel de batalla, que es desde donde se abre");
  vale(paginaP.includes("window.abrePerfil"), "y se puede abrir el de otra persona");
  // Por donde se entra a un perfil ajeno lo guarda la seccion de los amigos,
  // que es de donde se entra desde que Rick quito el acceso por la tabla de
  // victorias: un perfil lo ve quien acepto que lo vieras.
  // El nombre lo escribe un invitado: nunca por innerHTML.
  vale(!/innerHTML\s*=\s*[^;]*p\.nombre/.test(paginaP), "el nombre del perfil no entra por innerHTML");
  // La rejilla pinta el "x2" SOLO si el numero llego. Quien decide si llega es
  // el servidor, que se lo manda a sus amigos y a nadie mas; la pantalla no
  // calcula nada, y por eso aqui se comprueba que lo que pinta salga de
  // p.copias y no de contar por su cuenta.
  vale(/if\(lo && p\.copias && p\.copias\[ca\.num\] > 1\)/.test(paginaP),
    "la rejilla solo pinta cuantas de cada una si el servidor las mando");
  vale(/mete\(cas, "span", "perf-x", "x" \+ p\.copias\[ca\.num\]\)/.test(paginaP),
    "y las pinta tal cual llegaron, sin recalcular");
  vale(paginaP.indexOf("perf-stats") > 0 &&
    !/"SOBRES"/.test(paginaP.slice(paginaP.indexOf("perf-stats"), paginaP.indexOf("perf-stats") + 900)),
    "y las cifras del perfil no llevan la de sobres abiertos");

  // --- el perfil es una carta, no un documento ---
  // Lo de abajo no es gusto: eran cuatro bloques del mismo peso y un avatar de
  // 74 pixeles en un juego que va de ilustraciones. Si alguien lo deshace sin
  // querer, que se entere aqui.
  vale(/\.perf-carta\{[^}]*border:2px solid var\(--acento\)/.test(paginaP),
    "el perfil se enmarca como una carta");
  vale(paginaP.includes(".perf-art{") && paginaP.includes(".perf-sobre{"),
    "con la ilustracion grande y el nombre encima de ella");
  // El alto se pone con height y NO con aspect-ratio mas un tope: con los dos
  // juntos el ancho se encoge tambien para mantener la proporcion, y en
  // escritorio la carta queda a media anchura con un hueco negro al lado.
  vale(/\.perf-art\{[^}]*height:min\(/.test(paginaP) &&
    !/\.perf-art\{[^}]*aspect-ratio/.test(paginaP),
    "y crece a lo alto sin encogerse de ancho");
  // Columnas fijas: con auto-fill y un minimo en pixeles el mismo numero daba
  // dos columnas en el telefono y ocho en escritorio, y las dos puntas estaban
  // mal. A ocho no se reconoce ningun dibujo, que es a lo que se viene aqui.
  vale(/\.perf-rej\{[^}]*grid-template-columns:repeat\(3,1fr\)/.test(paginaP),
    "la rejilla va a tres columnas en el telefono");
  vale(/@media \(min-width:620px\)\{ \.perf-rej\{grid-template-columns:repeat\(5,1fr\)\} \}/.test(paginaP),
    "y a cinco en escritorio");
  // Las medallas son botones porque en el telefono no hay raton que se pose
  // encima: sin esto, quien no tenga un logro no puede enterarse de cual es.
  vale(/mete\(med, "button", "perf-m"/.test(paginaP), "cada logro es un boton que se puede tocar");
  vale(/aria-label[\s\S]{0,160}te falta: "\) \+ l\.pista/.test(paginaP),
    "y dice en voz alta de que va");
  // La pista sale tambien en los conseguidos: un logro que no se puede explicar
  // no se puede presumir, que es para lo que esta.
  vale(/pie\.textContent[\s\S]{0,200}l\.pista\.toUpperCase\(\)/.test(paginaP),
    "el logro ya conseguido tambien dice como se saca");
  // LA ILUSTRACION ES DE QUIEN LA TIENE, y "quien" eres TU, no el perfil que
  // miras. Rick lo pidio asi el 23 dic y es la regla de todo el sitio: el
  // dibujo se gana abriendo sobres. La condicion es `mia`, NO `lo`: si fuera
  // `lo`, abrir el perfil de alguien con la coleccion llena te enseñaria las
  // treinta y una sin haber abierto un sobre.
  vale(/if\(mia\)\{[\s\S]{0,200}createElement\("img"\)/.test(paginaP) &&
    !/if\(lo\)\{[\s\S]{0,200}createElement\("img"\)/.test(paginaP),
    "la ilustracion sale si la tienes TU, no si la tiene el");
  vale(/mete\(cas, "span", "cerrada", "\?"\)/.test(paginaP),
    "y la que no tienes se queda en el signo, sin descargar nada");
  // Y `mia` cuenta las dos versiones, igual que en el intercambio: si te salio
  // la STRICKE ya has visto el dibujo y taparlo no guarda ningun secreto.
  vale(/var mias = SESION\.coleccion \|\| \{\}, miasOro = SESION\.golds \|\| \{\}/.test(paginaP) &&
    /var mia = !!\(mias\[ca\.num\] \|\| miasOro\[ca\.num\]\)/.test(paginaP),
    "y vale tenerla en normal o en STRICKE");
  // TUYA Y EL NO LA TIENE: el dibujo en blanco y negro, con el MISMO filtro
  // que la carta que pierde una ronda, que es donde ya se aprendio que eso
  // quiere decir "esta, no".
  const filPierde = (paginaP.match(/\.due-pierde\{filter:([^}]+)\}/) || [])[1];
  const filApaga = (paginaP.match(/\.perf-r\.apagada img\{filter:([^}]+)\}/) || [])[1];
  vale(!!filApaga && filApaga === filPierde,
    "la tuya que el no tiene sale apagada, con el filtro de la carta que pierde");
  vale(/\(mia && !lo \? " apagada" : ""\)/.test(paginaP),
    "y solo esa: ni las suyas ni los huecos");
  // Una medalla, no una estrella: la estrella ya significa rareza en este sitio.
  vale(paginaP.includes("function medalla()") && !paginaP.includes("palomita("),
    "el logro se dibuja con una medalla");

  // --- la coleccion vive dentro del perfil ---
  // Eran dos ventanas que enseñaban las mismas cartas. Ahora hay una puerta.
  vale(!paginaP.includes('id="ver-col"'), "ya no hay un boton aparte para la coleccion");
  vale(!/<div class="col" id="col"/.test(paginaP), "ni su ventana");
  vale(paginaP.includes('id="perf-col"'), "la coleccion cuelga del perfil");
  // Fuera de #perf-cuerpo a proposito: el perfil se repinta entero al abrirse
  // (innerHTML = "") y se la llevaria por delante.
  vale(paginaP.indexOf('id="perf-col"') > paginaP.indexOf('id="perf-cuerpo"'),
    "y fuera del cuerpo que se repinta");
  vale(paginaP.includes("window.pintaColeccion"), "el perfil es quien la pinta");
  // Y solo en el tuyo: en el de otra persona sale la rejilla que dice CUALES
  // tiene y nunca cuantas de cada una.
  vale(/if\(p\.yo\)\{[\s\S]{0,120}window\.pintaColeccion/.test(paginaP),
    "solo cuando el perfil es el tuyo");
  vale(/cajaCol\.hidden = !p\.yo/.test(paginaP) && /share\.hidden = !p\.yo/.test(paginaP),
    "y en el de otra persona ni la coleccion ni el boton de compartir");

  // --- el color ---
  vale(/\.perf-carta\{--acento:var\(--acento-crudo,var\(--oro\)\)\}/.test(paginaP),
    "el acento del perfil es una variable con el dorado por defecto");
  // En el cuerpo del perfil y NO en :root: fuera de aqui --oro significa
  // STRICKE, no "el color de fulano". La coleccion cuelga del panel pero fuera
  // de este cuerpo, asi que sus STRICKES siguen doradas pase lo que pase.
  vale(!/:root\{[^}]*--acento/.test(paginaP), "que no se escapa al resto del sitio");
  vale(/\.perf-carta\{border:2px solid var\(--acento\)/.test(paginaP), "y pinta la carta");
  vale(paginaP.includes('.perf-tono{') && /mete\(dorso, "p", "perf-d-rot", "TU COLOR"\)/.test(paginaP),
    "hay muestras para elegirlo");

  // --- la carta se da la vuelta para editar ---
  // Los colores estaban sueltos bajo la carta, a la vista todo el rato para
  // algo que se toca una vez. Rick dijo que estorbaban el 23 dic: ahora la
  // carta se voltea: es el gesto que esta pagina reserva para lo que se
  // configura una vez y no se vuelve a tocar.
  vale(/\.perf-flip\{[^}]*transform-style:preserve-3d/.test(paginaP) &&
    /\.perf-flip\.girada\{transform:rotateY\(180deg\)\}/.test(paginaP),
    "la carta del perfil se da la vuelta para editarla");
  // Apiladas en la misma celda, no absolutas: el alto lo pone la cara mas alta
  // y no hay que medir nada, que este perfil cambia de alto con las medallas.
  vale(/\.perf-flip > \*\{grid-area:1\/1;backface-visibility:hidden/.test(paginaP),
    "las dos caras se apilan, asi que el alto sale solo");
  // Y backface-visibility NO BASTA: Safari pinta igual la cara de espaldas
  // cuando dentro hay algo con su propio contexto —.perf-sobre, absoluto y
  // con z-index— y asomaban el nombre y la fecha del reves sobre las
  // ilustraciones de elegir avatar. Se reprodujo poniendo a mano
  // backface-visibility:visible, que es lo que Safari hace por su cuenta.
  vale(/\.perf-flip\.girada > \.perf-carta:not\(\.perf-dorso\)\{visibility:hidden\}/.test(paginaP) &&
       /\.perf-flip:not\(\.girada\) > \.perf-dorso\{visibility:hidden\}/.test(paginaP),
    "la cara que esta de espaldas se apaga, que girarla no basta en Safari");
  // visibility y no display: visibility deja el hueco, asi que las dos caras
  // siguen compartiendo altura y el frente sigue mandando. Con display:none
  // el dorso se quedaria sin el sitio que necesita.
  vale(!/\.perf-flip[^{]*\{display:none/.test(paginaP),
    "apagandola sin quitarle el hueco, para no romper la altura compartida");
  // El retardo es la mitad del giro (.6s): apagarla antes se veria como que
  // la cara desaparece a medio camino en vez de darse la vuelta.
  vale(/\.perf-flip > \*\{transition:visibility 0s \.3s\}/.test(paginaP) &&
       /\.perf-flip\{[^}]*transition:transform \.6s/.test(paginaP),
    "y el cambio cae a mitad de giro, no antes");
  vale(/var bn = mete\(acc, "button", "perf-edita", "EDITAR PERFIL"\)/.test(paginaP) &&
    !/"CAMBIAR NOMBRE"/.test(paginaP),
    "el boton es EDITAR PERFIL, no CAMBIAR NOMBRE");
  // inert y no solo backface: el campo de atras cogeria el foco con el
  // tabulador y escribirias a ciegas en una carta que no se ve.
  vale(/carta\.inert = si;\s*\n\s*dorso\.inert = !si;/.test(paginaP),
    "y la cara que esta de espaldas no se toca ni se tabula");
  // El dorso se arma al pintar el perfil, asi que el campo NO puede quedarse
  // el foco: en el telefono saltaria el teclado nada mas abrir el perfil.
  vale(/function nombreForm\(donde, p, enfoca\)/.test(paginaP) &&
    /if\(enfoca\) campo\.focus\(\)/.test(paginaP) &&
    /nombreForm\(dorso, p, false\)/.test(paginaP),
    "y el campo no se queda el foco al pintar, solo al pedir editar");
  // Solo en el tuyo: en el de otra persona no hay nada que editar.
  vale(/if\(p\.yo\)\{\s*\n\s*var dorso = mete\(flip, "div", "perf-carta perf-dorso"\)/.test(paginaP),
    "el dorso solo existe en tu propio perfil");

  // Las TRES cosas que se editan, en el mismo sitio. El avatar se elegia con
  // un boton encima de la ilustracion y el nombre con otro debajo de la
  // carta: lo de editar estaba repartido por tres sitios.
  vale(/mete\(dorso, "p", "perf-d-rot", "TU NOMBRE"\)/.test(paginaP) &&
    /mete\(dorso, "p", "perf-d-rot", "TU COLOR"\)/.test(paginaP) &&
    /mete\(dorso, "p", "perf-d-rot", "TU CARTA"\)/.test(paginaP) &&
    /rejillaAvatar\(dorso, p\)/.test(paginaP),
    "detras estan las tres: nombre, color y la carta del avatar");
  // Y el boton que habia encima de la ilustracion ya no existe, ni su CSS:
  // una regla que no puede casar con nada solo engaña al que la lea luego.
  // Ni la regla de CSS ni la clase al armarlo. El comentario que cuenta donde
  // vivia si puede nombrarlo: para eso esta.
  vale(!/\.perf-cambiar[{,:]/.test(paginaP) && !/"perf-cambiar"/.test(paginaP),
    "y no queda rastro del boton de encima de la ilustracion");
  // Sin avatar el hueco decia "ELIGE UNA DE TUS CARTAS" al lado de un boton
  // que lo hacia. Sin el boton, tiene que decir por donde se va.
  vale(/"ELIGELA EN EDITAR PERFIL"/.test(paginaP),
    "y quien no tiene avatar lee por donde se elige");
  // Las dos caras comparten altura, asi que una rejilla sin freno creceria
  // con cada carta nueva y estiraria tambien el frente. Comprobado con 48
  // cartas: sin freno la tarjeta se va a 786px y se lleva el frente.
  //
  // Esto lo vigilaba un max-height en PIXELES, y el numero fijo fue el
  // problema: no sabe cuanto sitio hay. Bajo de 118 a 104 al meter aqui el
  // boton de los avisos y empezo a cortar una fila en el telefono teniendo
  // 80px vacios debajo. Asi que ahora se exige lo contrario: que NO haya un
  // numero fijo, y que esten las dos piezas que hacen de freno.
  vale(!/\.perf-dorso \.perf-elige\{[^}]*max-height:\d+px/.test(paginaP),
    "la rejilla del avatar no lleva un tope en pixeles, que no sabe cuanto sitio hay");
  // flex-basis 0: con basis auto su contenido contaria para el alto de la
  // tarjeta y volveria a estirar el frente. Es LA pieza que lo impide.
  vale(/\.perf-dorso \.perf-elige\{[^}]*flex:1 1 0/.test(paginaP) &&
       /\.perf-dorso \.perf-elige\{[^}]*min-height:0/.test(paginaP),
    "sino que parte de cero, que es lo que le impide mandar en el alto de la tarjeta");
  // Y max-content impide lo contrario: que se infle por encima de lo que
  // tiene que enseñar cuando hay pocas cartas.
  vale(/\.perf-dorso \.perf-elige\{[\s\S]{0,120}?max-height:max-content/.test(paginaP),
    "y no crece mas que sus propias cartas");
  vale(/\.perf-dorso \.perf-elige\{[\s\S]{0,160}?overflow-y:auto/.test(paginaP),
    "y si aun asi no caben, se desplaza");
  // La lista la manda el servidor: escrita en la pagina, quitar un color de
  // alla dejaria aqui un boton que siempre falla.
  vale(/p\.colores && p\.colores\.length/.test(paginaP) && !/#f0bf3f',\s*'#45f3ff/.test(paginaP),
    "y la lista la manda el servidor, no esta escrita en la pantalla");
  // El tono de "guardado" se llama listo, no bien: blip() ignora el que no
  // conoce, asi que un nombre mal escrito no falla, simplemente no suena.
  vale(!/blip\("bien"\)/.test(paginaP), "no se llama a ningun sonido que no exista");
}

console.log("\n--- los amigos ---");
{
  // Por lo mismo que arriba: pagina/esq se declaran mas abajo en el archivo.
  const paginaA = readFileSync(join(RAIZ, "public/tcg/index.html"), "utf8");
  const esqA = readFileSync(join(RAIZ, "schema.sql"), "utf8");

  for (const t of TABLAS) sql("DELETE FROM " + t);
  const uno = await entra("amia@ejemplo.test", "Amiga", 0);
  const dos = await entra("amib@ejemplo.test", "Amigo", 0);
  const tres = await entra("amic@ejemplo.test", "Amigui", 0);
  const idA = sql("SELECT id FROM usuarios WHERE correo = 'amia@ejemplo.test'")[0].id;
  const idB = sql("SELECT id FROM usuarios WHERE correo = 'amib@ejemplo.test'")[0].id;
  const idC = sql("SELECT id FROM usuarios WHERE correo = 'amic@ejemplo.test'")[0].id;

  vale((await uno("amigos")).datos.amigos.length === 0, "de salida no tienes ninguno");
  vale((await uno("amigo", { id: idB })).datos.estado === "pendiente", "le pides amistad a alguien");

  const miA = (await uno("amigos")).datos;
  vale(miA.enviadas.length === 1 && miA.enviadas[0].nombre === "Amigo", "y te sale como enviada");
  vale(miA.recibidas.length === 0 && miA.amigos.length === 0, "pero todavia no es tu amigo");
  // Los nombres para el buscador viajan con los amigos y NO se piden a /gente,
  // que para sacarlos lee ademas la tabla entera de cartas: es la consulta mas
  // cara del sitio y esta ventana se abre a menudo. Esto son filas de usuarios.
  vale(Array.isArray(miA.todos) && miA.todos.length === 2, "y vienen los nombres de los demas, para buscar");
  vale(miA.todos.every((g) => g.nombre && g.correo === undefined), "sin el correo de nadie");

  const suA = (await dos("amigos")).datos;
  vale(suA.recibidas.length === 1 && suA.recibidas[0].nombre === "Amiga", "al otro le sale como recibida");
  vale((await dos("yo")).datos.amigan === 1, "y su boton tiene de que avisar");

  // Aceptar es de quien recibe. Que el que pide pueda aceptar su propia
  // peticion seria regalarse amigos.
  vale((await uno("amigo-responder", { id: idB, si: true })).status === 404,
    "quien pide no puede aceptarse a si mismo");
  vale((await dos("amigo-responder", { id: idA, si: true })).datos.estado === "si", "quien recibe si");
  vale((await uno("amigos")).datos.amigos.length === 1, "y ya son amigos por los dos lados");
  vale((await dos("amigos")).datos.amigos.length === 1, "los dos, que la amistad es mutua");
  vale((await dos("yo")).datos.amigan === 0, "y el aviso se apaga");

  vale((await uno("amigo", { id: idA })).status === 400, "no puedes pedirtelo a ti");
  vale((await uno("amigo", { id: 999999 })).status === 404, "ni a alguien que no existe");
  const maq = sql("SELECT id FROM usuarios WHERE correo = 'maquina@jrhm.local'")[0];
  if (maq) vale((await uno("amigo", { id: maq.id })).status === 404,
    "ni a la maquina, que contesta lo mismo que alguien que no esta");

  // Un no no deja a nadie encerrado: se puede volver a pedir, que es como se
  // arregla un no dado sin querer.
  await uno("amigo", { id: idC });
  vale((await tres("amigo-responder", { id: idA, si: false })).datos.estado === "no", "se puede decir que no");
  vale((await tres("amigos")).datos.recibidas.length === 0, "y la solicitud desaparece");
  vale((await uno("amigos")).datos.enviadas.length === 0, "tambien de la lista del que pidio");
  vale((await uno("amigo", { id: idC })).datos.estado === "pendiente", "y se puede volver a pedir");
  vale((await tres("amigos")).datos.recibidas.length === 1, "y llega otra vez");

  // EL CEPO DE LAS PETICIONES CRUZADAS. Si cada uno pide al otro y las dos se
  // quedan pendientes, los dos ven "ya lo pedi" y ninguno ve nada que
  // contestar. Por eso pedirselo a quien ya te lo pidio cuenta como aceptar.
  sql("DELETE FROM amigos");
  await uno("amigo", { id: idB });
  vale((await dos("amigo", { id: idA })).datos.estado === "si",
    "pedirselo a quien ya te lo pidio es decir que si");
  vale((await uno("amigos")).datos.amigos.length === 1 &&
       (await uno("amigos")).datos.recibidas.length === 0, "y no queda nada pendiente");

  // --- lo que se abre al ser amigos ---
  // Rick abrio la regla el 23 dic: las copias las ven tu y tus amigos. Lo que
  // sigue protegido es el desconocido, que es de quien venia el problema.
  sql("DELETE FROM amigos");
  sql("DELETE FROM cartas");
  const ahoraA = Date.now();
  sql("INSERT INTO cartas (usuario, num, origen, obtenida) VALUES (" + idB + ", '001', 'sobre', " + ahoraA + ")");
  sql("INSERT INTO cartas (usuario, num, origen, obtenida) VALUES (" + idB + ", '001', 'sobre', " + ahoraA + ")");
  sql("INSERT INTO cartas (usuario, num, origen, obtenida) VALUES (" + idB + ", '002', 'sobre', " + ahoraA + ")");

  const deLejos = (await uno("perfil?id=" + idB)).datos;
  vale(deLejos.amigo === false, "sin ser amigos, el perfil lo dice");
  vale(deLejos.copias === undefined, "y no manda cuantas tiene de cada una");
  vale(deLejos.tiene.join() === "001,002", "pero si cuales tiene");

  await uno("amigo", { id: idB });
  await dos("amigo-responder", { id: idA, si: true });
  const deCerca = (await uno("perfil?id=" + idB)).datos;
  vale(deCerca.amigo === true, "siendo amigos, el perfil lo dice");
  vale(deCerca.copias && deCerca.copias["001"] === 2 && deCerca.copias["002"] === 1,
    "y ahora si manda cuantas tiene de cada una");

  // --- dejar de ser amigo ---
  // BORRA la fila y no la deja en 'no': dejar de serlo no es rechazar a nadie,
  // y con la fila fuera cualquiera de los dos puede volver a pedirlo.
  vale((await dos("amigo-quitar", { id: idA })).datos.estado === "fuera",
    "cualquiera de los dos puede dejar de serlo, lo pidiera quien lo pidiera");
  vale((await uno("amigos")).datos.amigos.length === 0, "y deja de serlo por los dos lados");
  vale((await dos("amigos")).datos.amigos.length === 0, "los dos, que la amistad era mutua");
  vale(sql("SELECT COUNT(*) AS n FROM amigos")[0].n === 0, "la fila se borra, no se queda en 'no'");

  // Y en cuanto deja de serlo, el numero deja de viajar. Esto es lo que
  // convierte la regla en una regla: si se quedara, bastaria con ser amigo un
  // rato para verlo siempre.
  vale((await uno("perfil?id=" + idB)).datos.copias === undefined,
    "y el numero deja de viajar en cuanto dejais de serlo");

  vale((await uno("amigo-quitar", { id: idB })).status === 404, "no se puede dejar lo que no era");
  vale((await uno("amigo-quitar", { id: 999999 })).status === 404, "ni con alguien que no existe");
  vale((await sinSesion("amigo-quitar", { id: idB })).status === 401, "ni sin sesion");

  vale((await sinSesion("amigos")).status === 401, "un desconocido no ve amigos de nadie");
  vale((await sinSesion("amigo", { id: idB })).status === 401, "ni pide amistad");
  vale((await sinSesion("amigo-responder", { id: idA, si: true })).status === 401, "ni contesta por otro");

  vale(/CREATE TABLE IF NOT EXISTS amigos/.test(esqA), "la base tiene la tabla de amigos");
  vale(/amigos_para ON amigos \(para, estado\)/.test(esqA),
    "con indice para el aviso, que se pregunta en cada entrada");

  // --- la pantalla ---
  vale(paginaA.includes('id="ver-ami"') && paginaA.includes('id="ami-cuerpo"'),
    "hay un boton de amigos y su panel");
  vale(/if\(verAmi\) pintaAviso\(verAmi, SESION\.amigan\)/.test(paginaA),
    "el boton de amigos dice cuantas solicitudes tienes");
  // El aviso solo llega si SESION lo lleva, y SESION se copia campo a campo:
  // un campo que no este en esa lista no existe para la pagina por mucho que el
  // servidor lo mande. Ya paso una vez.
  vale(/SESION\.amigan = d\.amigan/.test(paginaA), "y el campo entra de verdad en la sesion");
  vale(/due-busca-in/.test(paginaA.slice(paginaA.indexOf('id="ver-ami"'))),
    "el panel tiene buscador para filtrar nombres");
  // plano() vive dentro de cada panel: el de batalla y el del admin tienen el
  // suyo. El de amigos tambien, y sin el el panel entero reventaba.
  vale((paginaA.match(/function plano\(s\)\{/g) || []).length >= 2,
    "y su propia funcion de aplanar nombres, que no es global");

  // Los amigos arriba en retar. Lo que se puede hacer no cambia: a cualquiera
  // se le reta igual buscandolo mas abajo.
  vale(paginaA.includes("due-ami-t") && /tAmi\.textContent = "TUS AMIGOS"/.test(paginaA),
    "en batalla tus amigos salen arriba en su propia lista");
  vale(/async function traeAmigos/.test(paginaA), "que se piden al abrir el panel");
  // NUNCA en el sondeo: ese pregunta cada dos segundos y es lo que mas toca la
  // base de todo el sitio.
  vale(/await traeGente\(\);\s*await traeAmigos\(\);/.test(paginaA),
    "una vez al abrir y no en el sondeo de cada dos segundos");

  // La carta de un amigo lleva derecho a proponerle el cambio por ella.
  vale(/var cas = mete\(rej2, lo \? "button" : "div",/.test(paginaA),
    "en el perfil de otro, las cartas que SI tiene son botones");
  vale(/aria-label", "Pedirle " \+ ca\.nombre/.test(paginaA) && /pideEsta\(num, p\.id\)/.test(paginaA),
    "y llevan a proponerle el intercambio por esa carta");
  // Y SE LA PIDEN A EL. Sin pasar el id, el formulario elegia por su cuenta al
  // que mas copias tuviera, que casi nunca es el amigo cuyo perfil mirabas:
  // con sesenta jugadores eso es mandarle la oferta a un desconocido creyendo
  // que se la mandas a el.
  vale(/pideEsta = function\(num, aQuien\)/.test(paginaA) &&
    /pedidaParaId = aQuien \|\| null/.test(paginaA),
    "y el recado lleva tambien a quien, no solo que carta");
  vale(/var quiero = vengoDeColeccion, aQuienId = vengoPara/.test(paginaA),
    "que entra en el formulario ya elegido");
  // Desde tu coleccion no va nadie: ahi no estas mirando a una persona.
  vale(/pideEsta\(a\.num\);/.test(paginaA),
    "pero desde tu coleccion no, que ahi no miras a nadie");

  // --- tus amigos, arriba en "a quien" ---
  // De sesenta nombres los que importan son tres o cuatro. No es una lista
  // aparte: los mismos salen tambien abajo, es un atajo a la misma gente.
  vale(/var deAmigos = tienen\.filter\(function\(g\)\{ return amigos\[g\.id\]; \}\);/.test(paginaA),
    "en intercambios, los amigos que tienen esa carta salen aparte");
  vale(/rotA\.textContent = "AMIGOS"/.test(paginaA) &&
    /rotQ\.textContent = deAmigos\.length \? "O CUALQUIERA" : "A QUIEN"/.test(paginaA),
    "y van ANTES que la lista entera");
  vale(/function fichaDe\(g\)/.test(paginaA),
    "el boton se arma una vez, que sale en las dos listas");
  // Una peticion al abrir, NUNCA en el sondeo: el panel de intercambios se
  // refresca solo, y una consulta de mas cada pocos segundos por sesenta
  // personas es justo lo que no cabe en el tope de lecturas de D1.
  vale(/await traeAmigos\(\);\s*\n\s*pinta\(\);/.test(paginaA) &&
    /traeAmigos\(\)\.then\(pinta\)/.test(paginaA),
    "se piden al abrir por los dos caminos");

  // --- su carta sin dibujo tambien se pide ---
  // Es un boton y NO lleva .no: .no es de las que el no tiene, que no son
  // botones. Asi que ya sale con borde solido y el signo en claro; lo unico
  // que le faltaba era que la pista lo dijera.
  vale(!/button\.perf-r\.no/.test(paginaA),
    "no hay CSS apuntando a un boton con .no, que no existe");
  vale(/\(p\.tiene \|\| \[\]\)\.length[\s\S]{0,120}TODAVIA NO TIENE NINGUNA/.test(paginaA),
    "y si no tiene ni una, la pista no manda tocar lo que no hay");
  // Entrar al intercambio cierra lo que lo tape: amigos (54) y el perfil (55)
  // van por encima de esa ventana (50), asi que si se quedan abiertos parece
  // que no ha pasado nada.
  vale(/if\(p !== capa\) p\.hidden = true;/.test(paginaA),
    "y entrar al intercambio cierra los paneles que lo taparian");

  // Y la tabla de lideres deja de abrir perfiles: a un perfil se entra por
  // AMIGOS, que es gente que acepto que la miraras.
  vale(!/button\.due-t-n/.test(paginaA), "la tabla de lideres ya no abre perfiles");
  vale(/var n = document\.createElement\("span"\);\s*n\.className = "due-t-n"/.test(paginaA),
    "y su nombre vuelve a ser texto, no un boton que no hace nada");

  // Los nombres los escriben los invitados: textContent siempre.
  const bloqueAmi = paginaA.slice(paginaA.indexOf('id="ver-ami"'));
  vale(!/innerHTML\s*=\s*[^;]*(q\.nombre|g\.nombre)/.test(bloqueAmi),
    "ningun nombre del panel de amigos entra por innerHTML");

  // --- la pregunta de dejar de ser amigo ---
  vale(paginaA.includes('id="ami-seguro"') && paginaA.includes('id="ami-seg-si"'),
    "dejar de ser amigo se pregunta antes");
  // Por encima del perfil (55), que es desde donde se abre. Un .col normal
  // (50) se quedaria debajo y no se veria: ese fallo ya nos paso dos veces el
  // mismo dia, con la imagen de compartir y con el intercambio.
  const zSeg = Number((paginaA.match(/#ami-seguro\{z-index:(\d+)\}/) || [])[1]);
  const zPer = Number((paginaA.match(/#perf\{z-index:(\d+)\}/) || [])[1]);
  vale(zSeg > zPer, "y se ve por encima del perfil (" + zSeg + " > " + zPer + ")");
  // La pregunta dice DE QUIEN: este panel se abre con mucha gente distinta y
  // un "¿seguro?" a secas no dice nada.
  vale(/txt\.textContent = "Dejas de ser amigo de " \+ p\.nombre/.test(paginaA),
    "y dice de quien, no un seguro a secas");
  // Con la pregunta delante, Escape cierra la pregunta y nada mas: el perfil
  // de debajo escucha la misma tecla.
  vale(/function porEscape\(ev\)\{[\s\S]{0,200}stopImmediatePropagation/.test(paginaA),
    "Escape sobre la pregunta no cierra el perfil de debajo");
  vale(/removeEventListener\("keydown", porEscape, true\)/.test(paginaA),
    "y ese oyente se quita al cerrar, que si no se van amontonando");
  // El boton solo sale si lo sois, y quien lo decide es el servidor.
  vale(/if\(p\.amigo\)\{[\s\S]{0,200}DEJAR DE SER AMIGOS/.test(paginaA),
    "el boton solo sale en el perfil de un amigo");
  // Al dejarlo, la lista de detras todavia lo tiene.
  vale(/window\.recargaAmigos\(\)/.test(paginaA) && /window\.recargaAmigos = function/.test(paginaA),
    "y la lista de amigos de detras se refresca");

  sql("DELETE FROM amigos");
}

console.log("\n--- la maquina juega con lo tuyo ---");
{
  // EL UNICO TEST QUE JUEGA UNA BATALLA DE VERDAD.
  //
  // Todo el modo batalla estaba cubierto solo por guardas de codigo: se
  // comprobaba que las lineas pusieran lo que tenian que poner, nunca que al
  // jugar saliera lo que tenia que salir. Por eso lo de las series cerradas lo
  // encontro la gente jugando el dia de la fiesta y no la suite.
  //
  // Aqui se le dan a una persona TRES cartas contadas, se reta a la maquina y
  // se mira que de su mano no salga ni una que no sea de esas tres. Antes
  // habria salido casi seguro: repartia de las 55 del catalogo, asi que con
  // tres cartas tuyas la probabilidad de que sus cinco cayeran dentro de las
  // tuyas era practicamente cero.
  for (const t of TABLAS) sql("DELETE FROM " + t);
  // El borrado de tablas se lleva tambien a la maquina, que la siembra
  // schema.sql. Se vuelve a poner aqui en vez de saltarse la prueba: una
  // prueba que se salta sola cuando falta algo no prueba nada el dia que ese
  // algo falte de verdad.
  sql(
    "INSERT INTO usuarios (correo, nombre, alta, creado) SELECT 'maquina@jrhm.local', 'LA MAQUINA', 0, 0 " +
      "WHERE NOT EXISTS (SELECT 1 FROM usuarios WHERE correo = 'maquina@jrhm.local')"
  );
  const yo = await entra("maqa@ejemplo.test", "Retadora", 0);
  // QUIEN ES LA MAQUINA SE LE PREGUNTA AL SERVIDOR, igual que hace la pagina:
  // viene en duelos.maquina. Leerlo de la base no vale, y costo entenderlo:
  // el worker se guarda el id en memoria para ahorrarse una lectura por
  // peticion, y esta suite vacia usuarios antes de empezar, asi que la maquina
  // renace con otro id y el worker sigue con el de antes. Preguntandoselo a el
  // los dos hablan del mismo, que es lo unico que importa aqui.
  let maqD = (await yo("duelos")).datos.maquina;
  vale(!!maqD && !!maqD.id, "el servidor dice contra quien se juega el VS CPU");

  // LO PRIMERO, LAS CARTAS. Sin ellas cualquier reto falla por no tener con
  // que jugar, y antes esto estaba despues: el reto de abajo fallaba por eso
  // y la prueba del id se disparaba sin haber nada que curar.
  const idYo = sql("SELECT id FROM usuarios WHERE correo = 'maqa@ejemplo.test'")[0].id;
  // Tres de elementos distintos, para que la partida pueda avanzar.
  const MIAS = ["001", "002", "003"];
  const ahoraM = Date.now();
  for (const n of MIAS) {
    sql("INSERT INTO cartas (usuario, num, origen, obtenida) VALUES (" + idYo + ", '" + n + "', 'sobre', " + ahoraM + ")");
  }

  // Y AQUI SE PRUEBA QUE SE CURA SOLO.
  //
  // El worker guarda el id de la maquina en memoria para ahorrar una lectura
  // por peticion, y con la base al 78% de su tope eso vale la pena. Lo que no
  // valia es que no hubiera vuelta atras: si esa fila pasa a tener otro id
  // —una base restaurada, un borrado, o esta misma suite, que vacia usuarios—
  // el worker mandaba a todo el mundo a retar a un id muerto, el VS CPU
  // contestaba "Ese invitado no existe" y no habia forma de arreglarlo desde
  // fuera: solo esperar a que el worker se reciclara por su cuenta.
  //
  // Se le mueve el id A PROPOSITO en vez de esperar a que pase: asi esto
  // prueba la cura siempre, y no solo los dias que el azar la provoque.
  if (maqD && maqD.id) {
    const viejo = maqD.id;
    sql("UPDATE usuarios SET id = id + 1000 WHERE correo = 'maquina@jrhm.local'");
    const enLaBase = sql("SELECT id FROM usuarios WHERE correo = 'maquina@jrhm.local'")[0].id;
    vale(enLaBase !== viejo, "se le puede mover el id a la maquina, para probar esto");
    const falla = await yo("duelo", { contra: viejo });
    vale(!!(falla.datos && falla.datos.error),
      "retar al id que ya no existe falla" +
      (falla.datos && falla.datos.error ? " (" + falla.datos.error + ")" : ""));
    const despues = (await yo("duelos")).datos.maquina;
    vale(!!despues && despues.id === enLaBase,
      "y a la siguiente el worker ya dice el bueno: suelta el id muerto en vez de quedarse clavado");
    maqD = despues;
  }

  if (maqD && maqD.id) {
    const reto = await yo("duelo", { contra: maqD.id });
    vale(reto.datos && reto.datos.empezo === true,
      "retar a la maquina empieza la partida sin esperar a nadie" +
      (reto.datos && reto.datos.error ? " (" + reto.datos.error + ")" : ""));
    if (!reto.datos || !reto.datos.id) throw new Error("sin duelo que mirar: " + JSON.stringify(reto.datos));
    const fila = sql("SELECT mano_reta, mano_contra FROM duelos WHERE id = " + reto.datos.id)[0];
    const suya = JSON.parse(fila.mano_contra || "[]");
    const mia = JSON.parse(fila.mano_reta || "[]");
    vale(suya.length === 5 && mia.length === 5, "las dos manos salen llenas (" + mia.length + " y " + suya.length + ")");
    const fuera = suya.filter((n) => MIAS.indexOf(n) < 0);
    vale(fuera.length === 0,
      "y en la mano de la maquina no hay NI UNA carta que tu no tengas (" +
      (fuera.length ? fuera.join() : "ninguna") + ")");
    vale(mia.every((n) => MIAS.indexOf(n) >= 0), "la tuya tampoco, que sale de donde siempre");

    // Y la carta que entra al acabarse una ronda sale del mismo sitio: si el
    // relleno se olvidara del espejo, la maquina volveria al catalogo a mitad
    // de partida y eso no se nota mirando una mano, solo jugando.
    const puso = await yo("duelo-pone", { id: reto.datos.id, carta: mia[0] });
    vale(puso.status === 200, "se puede poner una carta");
    const tras = sql("SELECT mano_reta, mano_contra FROM duelos WHERE id = " + reto.datos.id)[0];
    const suya2 = JSON.parse(tras.mano_contra || "[]");
    vale(suya2.filter((n) => MIAS.indexOf(n) < 0).length === 0,
      "y despues de una ronda su mano sigue sin ninguna que tu no tengas");

    // Con tres cartas distintas y cinco huecos, la mano REPITE. Eso ya pasaba
    // con las personas y es lo correcto: una coleccion corta se nota en la
    // mano, que es justo para lo que se quito el "una de cada" el 18 dic.
    vale(new Set(suya).size <= MIAS.length,
      "con tres cartas, su mano de cinco repite, igual que la tuya");
  }
}

console.log("\n--- el catálogo ---");
// --- las cartas de cada invitado, en el panel ---
// El renglon se armaba entero y no se colgaba de ningun sitio: la lista salia
// vacia sin decir nada. Es la clase de fallo que no deja rastro, asi que se
// vigila la linea que lo arregla.
vale(panel.includes("lista.appendChild(f)"), "cada carta se cuelga de la lista");
// Dos toques para quitar. No se pide escribir nada, como si fuera borrar a
// alguien, pero un solo clic en una lista larga se falla.
vale(/bQ.textContent = "\u00bfSEGURO\?"/.test(panel) || panel.includes('bQ.textContent = "¿SEGURO?"'),
  "quitar una carta pide dos toques");
{
  const i = panel.indexOf("armado = setTimeout(");
  const dentro = i >= 0 ? panel.slice(i, i + 200) : "";
  vale(dentro.includes("}, 4000);") && dentro.includes('bQ.textContent = "QUITAR"'),
    "y se desarma solo si no confirmas");
}
// Quitar recarga la lista entera, asi que sin recordarlo la lista de cartas
// se cerraba justo despues de quitar la primera de tres.
vale(panel.includes("var cartasDe = null;") && panel.includes("if(cartasDe === u.id) abreCartas(true);"),
  "la lista de cartas se queda abierta despues de quitar una");
// Y suena a baja, no a celebracion.
vale(/\(ruta === "borrar" \|\| ruta === "quitarcarta"\) \? "baja"/.test(panel),
  "quitar una carta suena a baja");

const cat = JSON.parse(readFileSync(join(RAIZ, "datos/cartas.json"), "utf8")).cartas;
vale(cat.length === 55, "son 55 cartas, 31 de la Serie 31 y 24 de la Expansion 1");
vale(cat.filter((c) => c.serie === "base").length === 31, "31 en la Serie 31");
vale(cat.filter((c) => c.serie === "exp1").length === 24, "24 en la Expansion 1");
vale(cat.every((c) => c.serie === "base" || c.serie === "exp1"), "y ninguna sin serie");

// La forma de las dos series por rareza, clavada. No es capricho: la guarda de
// mas abajo pide que las cinco rarezas salgan casi igual en los dos sobres, y
// con veinticuatro cartas contra treinta y una eso deja muy poco sitio. Mover
// UNA sola carta de rareza desvia el sobre entero y hace saltar aquella sin
// que se vea por que; aqui se ve. El margen de verdad son 3.47 puntos contra
// un tope de 3.5, asi que cualquier rareza que se toque en la Expansion hay
// que recalcularla antes, no despues.
{
  const forma = (id) => [1, 2, 3, 4, 5].map((r) =>
    cat.filter((c) => c.serie === id && c.rareza === r).length);
  vale(forma("base").join("/") === "5/9/6/6/5",
    "la Serie 31 reparte 5/9/6/6/5 por rareza (" + forma("base").join("/") + ")");
  vale(forma("exp1").join("/") === "4/6/4/5/5",
    "y la Expansion 1 reparte 4/6/4/5/5 (" + forma("exp1").join("/") + ")");
}

// Las siete del 29 de diciembre, con lo que Rick decidio de cada una. Van aqui
// y no en un comentario porque el nombre y la rareza los puede cambiar el solo
// desde GitHub, y si cambia una rareza tiene que enterarse de que el reparto
// de arriba deja de cuadrar.
{
  const ultimas = {
    "049": ["Resfriado Comun", 1, "AGUA", "resfriado"],
    "050": ["Bola Ocho", 2, "PLANTA", "billar"],
    "051": ["Safari", 3, "PLANTA", "safari"],
    "052": ["Trotamundos", 5, "AGUA", "motociclista"],
    "053": ["Fugitivo", 5, "FUEGO", "fugitivo"],
    "054": ["Dios del Nuevo Mundo", 5, "FUEGO", "justiciero"],
    "055": ["Milenario", 5, "AGUA", "piloto"],
  };
  for (const [num, [nombre, rareza, elemento, archivo]] of Object.entries(ultimas)) {
    const c = cat.find((x) => x.num === num);
    vale(!!c && c.serie === "exp1" && c.rareza === rareza && c.elemento === elemento &&
      c.img.split("?")[0] === "img/" + archivo + ".webp" && c.alt.length > 20,
      "la " + num + " es " + nombre + ", " + rareza + " estrellas de " + elemento);
  }
}
// El peso de cada carta es 6 - rareza. Antes sumaban justo 100 y la prueba lo
// afirmaba, pero eso era casualidad del reparto de entonces: al mover una
// rareza dejaba de cumplirse sin que nada estuviera roto. Lo que de verdad
// importa es que toda carta tenga peso y que el total cuadre con la suma, que
// es de lo que sortea() reparte.
vale(cat.every((c) => c.rareza >= 1 && c.rareza <= 5), "toda rareza esta entre 1 y 5");

// Los titulos se pintan en mayusculas, y Press Start 2P dibuja las mayusculas
// acentuadas como minusculas: una ENE con tilde saldria como una ene suelta.
// Asi que ningun nombre puede llevar acento, ni siquiera en minuscula.
const conAcento = cat.filter((c) => /[\u00C0-\u024F]/.test(c.nombre));
vale(conAcento.length === 0,
  "ningun nombre lleva acento" + (conAcento.length ? ": " + conAcento.map((c) => c.nombre).join(", ") : ""));

// Un nombre que pasa de 29 caracteres se parte en dos renglones. Medido en la
// carta real con la fuente cargada: en la fila del titulo caben 21 caracteres
// al cuerpo de 4.3, 26 al de 3.5 y 31 al de 2.9, y la cuenta no cambia con el
// ancho de la pantalla porque --u es un porcentaje de la propia carta. Un
// nombre mas largo no esta roto, solo se lee en dos lineas; se vigila aqui
// porque partirlo es una decision de diseńo y no deberia colarse sin querer.
const muyLargos = cat.filter((c) => c.nombre.length > 29);
vale(muyLargos.length === 0,
  `ningun nombre se parte en dos renglones${muyLargos.length ? ": " + muyLargos.map((c) => c.nombre).join(", ") : ""}`);

// La misma trampa de la fuente, pero en toda la pagina y no solo en las
// cartas: Press Start 2P dibuja las MAYUSCULAS acentuadas como minusculas, asi
// que RAZON con tilde salia RAZoN. Las minusculas acentuadas se pintan bien,
// por eso una minuscula acentuada dentro de la carta nunca ha dado problema: lo
// que se vigila es solo la mayuscula.
//
// La enE queda fuera a proposito. Rick la quiere asi: en mayuscula sale
// pequeña y hundida, y ese desajuste le da el aire retro que busca (se veia
// en MI CUMPLEAÑOS, que se fue con la fiesta; hoy no queda ninguna, pero la
// decision sigue en pie). Es diseño y no un descuido, asi que la prueba no
// la toca. Las
// vocales acentuadas si se siguen vigilando, porque ahi el efecto solo parece
// un error: nadie escribe RAZoN a proposito.
//
// Se miran los textos y no el HTML crudo: se quitan script, style y
// comentarios, y luego las etiquetas, para quedarse con lo que se pinta. Los
// atributos quedan fuera a proposito, porque un alt o un aria-label no se
// dibujan con esta fuente.
//
// Se comprueba aqui y no en el navegador porque es una regla sobre el texto,
// no sobre como se maqueta. El CSS no pasa nada a mayusculas por su cuenta
// (no hay text-transform en ningun sitio) y los nombres de carta los sube
// enMayusculas() en el JS, que ya tienen su propia prueba.
// ===== la forja =====
// Once copias normales de la misma carta se funden en una STRICKE: te quedas
// con la tuya y las otras diez se doran.
{
  const m = fuente.match(/const FORJA = (\d+);/);
  vale(m !== null && Number(m[1]) === 11, "la forja pide once copias");
  vale(fuente.includes("if (ruta === 'forja' && post) return forja(request, env);"),
    "y tiene su ruta, solo por POST");

  // Lo que de verdad sostiene esto es el orden de las dos sentencias del
  // batch, y no se ve leyendolo por encima. El INSERT va PRIMERO porque mete
  // una fila con gold = 1, que no cuenta como normal, asi que el DELETE de
  // despues sigue viendo las once. Al reves quedaria una sola normal y el
  // insert ya no las encontraria. Si alguien las cambia de sitio por parecer
  // mas logico, que se entere aqui y no en produccion.
  const cuerpoForja = fuente.slice(
    fuente.indexOf("async function forja("),
    fuente.indexOf("async function abreSobre(")
  );
  const posIns = cuerpoForja.indexOf("INSERT INTO cartas");
  const posDel = cuerpoForja.indexOf("DELETE FROM cartas");
  vale(posIns > 0 && posDel > posIns, "el insert va antes que el borrado, no al reves");

  // Y el borrado no puede contar dentro de su WHERE: SQLite puede volver a
  // evaluar esa cuenta mientras borra y dejarlo a medias, con las copias
  // perdidas y sin dorada. Va por ids leidos antes.
  const soloDel = cuerpoForja.slice(posDel, cuerpoForja.indexOf("]", posDel));
  vale(!/COUNT\(/.test(soloDel), "y el borrado va por ids, sin contar mientras borra");
}



const pagina = readFileSync(join(RAIZ, "public/tcg/index.html"), "utf8");
vale(/modoGold \? g\.strickes : g\.cartas/.test(pagina) && /ya la tiene/.test(pagina) &&
  /le falta/.test(pagina),
  "al elegir que ofrecer, el juego mira lo que el otro ya tiene");
vale(!/g\.tiene\b/.test(pagina), "y no espera recibir la coleccion entera");

// El borde del historial: verde si el trueque se hizo, rojo si no. Se mira que
// las dos clases tengan su regla, porque una clase sin regla no falla en
// ningun lado: la fila se queda con el borde de siempre y nadie se entera.
vale(/\.tru-ok \.tru-icono svg\{fill:var\(--bien\)\}/.test(pagina),
  "el trueque hecho lleva palomita verde");
vale(/\.tru-no \.tru-icono svg\{fill:var\(--mal\)\}/.test(pagina),
  "y el que no se hizo, equis roja");
// El color se fue del borde al icono: la caja entera de color hacia que cuatro
// filas seguidas parecieran cuatro avisos, y el historial es consulta.
vale(!/\.tru-hist\.tru-(ok|no)\{border-color/.test(pagina),
  "y el borde vuelve a ser el gris de todo lo demas");
vale(/<g id="si">/.test(pagina) && /<g id="no">/.test(pagina),
  "los dos dibujos estan definidos una sola vez, como la estrella");
// Dibujados, no escritos: esta fuente no trae ni palomita ni equis.
vale(!/\u2713|\u2714|\u2717|\u2718|\u274c|\u2716/.test(pagina),
  "sin caracteres de check o cruz, que la fuente no tiene");
// Y delante del texto, que es donde Rick lo quiere y donde sirve.
const iIco = pagina.indexOf('ico.className = "tru-icono"');
const iTxt = pagina.indexOf('p.append.apply(p, cuentaTrueque(t))');
vale(iIco > 0 && iTxt > iIco, "el icono va antes de la descripcion");
vale(/--bien:#[0-9a-f]{6}/.test(pagina) && /--mal:#[0-9a-f]{6}/.test(pagina),
  "con los dos colores definidos");
vale(/"tru-ok" : "tru-no"/.test(pagina),
  "y solo 'hecho' cuenta como bueno: lo cancelado, lo rechazado y lo caducado van en rojo");

// El salto de nivel 30 a 31 pasa una sola vez, a medianoche del 24, y si para
// entonces estuviera mal ya no habria arreglo que valiera: es el unico momento
// del sitio que no admite segunda toma. Asi que se recorta el bloque de la
// barra tal cual esta en la pagina y se corre con el reloj movido a mano.
// Reescribir aqui la cuenta no probaria nada, porque probaria mi copia.
const dXp = pagina.indexOf("/* ===== barra de XP y cuenta atrás ===== */");
const hXp = pagina.indexOf("})();", dXp) + 5;
vale(dXp >= 0 && hXp > 5, "se pudo recortar la barra de experiencia de la pagina");
const bloqueXp = pagina.slice(dXp, hXp);
const dDatos = pagina.indexOf("var DATOS = {");
const DATOS = new Function(
  pagina.slice(dDatos, pagina.indexOf("};", dDatos) + 2) + "\nreturn DATOS;")();

function cacho(){
  return { className: "", textContent: "", _hijos: [],
    appendChild(x){ this._hijos.push(x); }, setAttribute(k, v){ this[k] = v; } };
}
function enElInstante(ahora){
  const Real = Date;
  const caja = cacho(), num = cacho(), falta = cacho(), lv = cacho();
  const doc = {
    getElementById: (id) => ({ xp: caja, xpn: num, falta, lv }[id]),
    createElement: () => cacho(),
  };
  class Falso extends Real {
    constructor(...x){ super(...(x.length ? x : [ahora])); }
    static now(){ return ahora; }
  }
  global.Date = Falso;
  try { new Function("document", "DATOS", "setInterval", bloqueXp)(doc, DATOS, () => {}); }
  finally { global.Date = Real; }
  return { nivel: lv.textContent, exp: num.textContent,
           llenos: caja._hijos.filter((x) => /\bon\b/.test(x.className)).length,
           trozos: caja._hijos.length };
}

const elDia = new Date(DATOS.cumple).getTime();
const antes = enElInstante(elDia - 1);
const justo = enElInstante(elDia);
const luego = enElInstante(elDia + 86400000);
vale(antes.nivel === DATOS.edad - 1 && antes.llenos < antes.trozos,
  `un milisegundo antes del cumple sigue en el ${antes.nivel} y la barra sin llenar`);
vale(justo.nivel === DATOS.edad && justo.llenos === justo.trozos,
  `en el instante exacto pasa al ${justo.nivel} con la barra al tope`);
vale(luego.nivel === DATOS.edad, "y al dia siguiente ahi se queda");
// Que no se quede a medias: barra llena con el nivel viejo, o al reves.
vale(justo.exp === "MAX" && antes.exp !== "MAX",
  "la barra y el nivel cambian a la vez, no uno antes que el otro");
vale(enElInstante(Date.parse(DATOS.fiesta)).nivel === DATOS.edad - 1,
  `durante la fiesta todavia es el ${DATOS.edad - 1}: sube a medianoche, en plena fiesta`);

// El historial va detras de PROPONER, que es donde Rick lo quiere. El detalle
// que no se ve: PROPONER tiene dos salidas tempranas, y mientras esos return
// salian de pinta() entera obligaban a pintar el historial por delante. Si
// alguien quita la funcion que los encierra, el historial desaparece para
// quien no tenga repetidas, y no falla nada en ningun sitio: simplemente no
// esta.
const iProp = pagina.indexOf('sec("PROPONER", 0,');
const iHist = pagina.indexOf('sec("HISTORIAL", cerrados.length,');
vale(iProp > 0 && iHist > iProp, "el historial se pinta despues de proponer");
const entreDos = pagina.slice(iProp, iHist);
vale(/\breturn;/.test(entreDos), "proponer sigue teniendo salidas tempranas");
vale(/\}\)\(\);/.test(entreDos),
  "y van encerradas en su propia funcion, para que no se lleven el historial por delante");

// Las estrellas junto al nombre, solo en las propuestas que te llegan: es el
// unico sitio donde hay algo que decidir. En las tuyas ya decidiste y en el
// historial se acabo.
// Esta es la buena, y vale por todas: si en algun sitio del panel vuelve a
// escribirse el nombre de una carta a secas, salta. Cubre las secciones que
// hay hoy y las que se añadan, que es lo que Rick pidio ("en todas").
// El unico que puede quedar es el de dentro del propio ayudante.
{
  const sueltos = pagina.match(/fuerte\(nombreDe\(/g) || [];
  const donde = pagina.indexOf("fuerte(nombreDe(");
  const ini = pagina.indexOf("function cartaConEstrellas(num, oro){");
  const fin = pagina.indexOf("function ventana(num, oro, alTocar){");
  vale(sueltos.length === 1 && ini > 0 && donde > ini && donde < fin,
    "ningun nombre de carta se escribe ya sin sus estrellas");
}
vale((pagina.match(/cartaConEstrellas\(/g) || []).length >= 6,
  "las llevan el historial y las dos preguntas de aceptar y rechazar");
// Donde la carta se dibuja no hay frase: el nombre y las estrellas van en la
// ficha, una debajo del otro. Los asteriscos entre corchetes se fueron con
// los desplegables, que eran lo unico donde no cabia un dibujo.
vale(pagina.includes("function pieCarta(num, oro, marcas){") &&
  pagina.includes('f.className = "tru-ce";'),
  "y las fichas dibujadas llevan las suyas bajo el nombre");
vale(/\.tru-carta\{white-space:nowrap\}/.test(pagina),
  "el nombre no se separa de sus estrellas al partirse la linea en el telefono");

// --- como se llama el juego ---
// Lo que se rompe al renombrar no es el titulo, que se ve; son los dos de
// compartir, que solo se ven cuando alguien pega el enlace en un chat.
{
  const titulos = [...pagina.matchAll(
    /<title>([^<]+)<\/title>|og:title" content="([^"]+)"|twitter:title" content="([^"]+)"/g
  )].map((m) => m[1] || m[2] || m[3]);
  vale(titulos.length === 3 && new Set(titulos).size === 1,
    "el titulo y los dos de compartir dicen lo mismo: " + (titulos[0] || "nada"));
  vale(titulos[0] === "RICKSTAR TRADING CARD GAME",
    "y el juego se llama RICKSTAR TRADING CARD GAME");
}
// En los dos rotulos apilados el corte va tras el nombre, nunca dentro de
// "trading card game", que es un termino de tres palabras que se lee entero.
vale(/>RICKSTAR<br>TRADING CARD GAME</.test(pagina),
  "la portada lo parte en dos tras el nombre");
vale(/>RICKSTAR<br>TRADING<br>CARD GAME</.test(pagina),
  "y el sobre en tres, que ahi solo hay 198px en un telefono de 320");
vale(!/RICK'S|Rick's/.test(pagina), "no queda el nombre viejo en ningun sitio");

// --- que no se coma el pie de la carta ---
// Paso de verdad: en cualquier telefono, el borde de abajo partia por la
// mitad "RICKSTAR TRADING CARD GAME" y "JRHM.STUDIO". La carta tiene
// proporcion fija, asi que al estrecharse encoge de alto en la misma medida,
// pero dentro habia 67px de huecos y paddings en pixeles que no encogian con
// ella. A 460 de ancho cabian justos y por eso en escritorio no se veia; a
// 320 la carta baja a 398 de alto y el pie se salia 24px.
{
  // .datos y .dato .v estaban aqui: eran la invitacion —razon, cuando y
  // donde— y se fueron con la fiesta. En su hueco esta ahora .casa, con el
  // logo, y entra en la lista porque lleva su propio relleno. La ilustracion
  // no entra: no lleva huecos propios, solo el borde.
  const dentroDeLaCarta = [".jefe{", ".jefe-fila{", ".franja{", ".casa{",
                           ".pie{", ".pie .fila{"];
  for (const sel of dentroDeLaCarta) {
    const i = pagina.indexOf(sel);
    const cuerpo = i >= 0 ? pagina.slice(i, pagina.indexOf("}", i)) : "";
    const fijos = cuerpo.match(/(?:gap|column-gap|row-gap|padding|margin-top):[^;}]*\d+px/g) || [];
    vale(i > 0 && fijos.length === 0,
      "en " + sel.replace("{", "") + " los huecos escalan con la carta" +
      (fijos.length ? ", y no: " + fijos.join(" / ") : ""));
  }
}
// En el hueco que dejo la invitacion esta el logo de la casa. Lo que se
// vigila no es que se vea bonito, es el reparto del alto: la cara es una
// columna flexible con proporcion fija y .casa es su UNICO hijo flexible,
// como lo era la invitacion. Sin ninguno, el pie —lo unico que no se
// recupera— se sube a pegarse a la franja y el sobrante cuelga debajo.
vale(/\.casa\{[^}]*flex:1 1 auto/.test(pagina),
  "la caja del logo es la que cede el alto, que si no el pie no se queda abajo");
vale(/\.casa\{[^}]*min-height:0/.test(pagina),
  "y puede encoger por debajo de su contenido");
vale(/\.ventana\{[^}]*flex:0 0 auto/.test(pagina) && /\.ventana\{[^}]*height:41%/.test(pagina),
  "y la ilustracion mide lo de siempre: ni crece ni encoge");
vale(!pagina.includes('class="datos"') && !/\.dato \.v\{/.test(pagina),
  "la invitacion ya no esta en la carta");

// El logo va de mascara sobre un bloque de --hot, no de <img>, para que se
// vuelva dorado solo en una STRICKE. Si alguna vez se cambia a <img>, estas
// guardas caen y hay que volver a mirar como se pone en oro.
//
// Lo de -webkit- no sobra: sin esas lineas el logo NO SE VE en el iPhone, y
// un hueco vacio no avisa de nada.
//
// Y van en propiedades SUELTAS, y sin pedir nada que pueda salir a medias.
// Esto se subio DOS veces roto, y las dos veces se veia bien en Chrome:
// primero con la forma corta -webkit-mask:url(...) center/contain, que
// Safari acepta comiendose el tamaño tras la barra; y luego con
// aspect-ratio + mask-size:contain, con el logo al doble de alto y cortado.
// Por eso el alto sale de padding-bottom y el recorte va al 100% 100%: son
// las dos formas que no dependen de que el navegador calcule nada.
// Se comprueba aqui y no mirando una pantalla porque la pantalla que hay
// a mano es Chrome, y Chrome dio por buenas las dos versiones rotas.
{
  const i = pagina.indexOf(".casa-logo{");
  const cuerpo = i >= 0 ? pagina.slice(i, pagina.indexOf("}", i)) : "";
  vale(cuerpo.includes('-webkit-mask-image:url(/logo.gif)') &&
       /[^-]mask-image:url\(\/logo\.gif\)/.test(cuerpo),
    "el logo se recorta con mascara, con la linea de -webkit- y sin ella");
  vale(cuerpo.includes('-webkit-mask-size:100% 100%') &&
       /[^-]mask-size:100% 100%/.test(cuerpo),
    "y se estira al bloque entero, que no hay que calcular ningun encaje");
  vale(!/mask:url\(/.test(cuerpo),
    "y no en la forma corta, que en el iPhone sale el logo gigante y cortado");
  vale(!/aspect-ratio/.test(cuerpo) && !/mask-size:contain/.test(cuerpo),
    "y ni aspect-ratio ni contain, que son las dos que fallaron en el iPhone");
  // El alto es un porcentaje del ANCHO del padre, el mismo contra el que se
  // mide el ancho del logo, asi que la proporcion del GIF sale de dividir uno
  // entre otro. Si alguien toca el ancho y se olvida del alto, el logo sale
  // estirado y esto lo canta: la cuenta es 1308 de ancho por 249 de alto.
  {
    const an = cuerpo.match(/width:([\d.]+)%/);
    const al = cuerpo.match(/padding-bottom:([\d.]+)%/);
    const debe = an ? Number(an[1]) * 249 / 1308 : null;
    vale(!!an && !!al && Math.abs(Number(al[1]) - debe) < 0.02,
      "y el alto es el que le toca al ancho: " + (an ? an[1] : "?") + "% de ancho pide " +
        (debe === null ? "?" : debe.toFixed(2)) + "% de alto, y hay " + (al ? al[1] : "ninguno"));
  }
  vale(/\.casa\{[^}]*overflow:hidden/.test(pagina),
    "y la caja recorta lo que se salga, pase lo que pase con la mascara");
  vale(/background:var\(--hot\)/.test(cuerpo),
    "y lo que recorta es --hot, que es lo que .frente.es-gold pone en oro");
  vale(/\.frente\.es-gold\{--hot:var\(--oro\)/.test(pagina),
    "y una STRICKE sigue poniendo --hot en oro, que es de lo que vive");
}
// .marca ya era el rotulo del sobre cuando se metio la caja del logo, y las
// dos reglas se pisaron: el rotulo se volvio flexible y la caja se encogio a
// su contenido. Por eso se llama .casa. Si vuelve a haber una sola clase
// para las dos cosas, esto lo canta antes de que se vea en pantalla.
vale((pagina.match(/\.casa\{/g) || []).length === 1,
  "la caja del logo tiene una sola regla y nadie mas la escribe");
vale((pagina.match(/class="casa"/g) || []).length === 1 &&
     (pagina.match(/class="casa-logo"/g) || []).length === 1,
  "y sale una sola vez en la carta");

// --- el dorso de la carta ---
// La carta se voltea al tocarla y enseña el dorso. Lo que se vigila aqui no
// es como queda, es lo que lo rompe sin avisar.
{
  const i = pagina.indexOf('<div class="cara dorso"');
  // Se busca dorso-logo A PARTIR DEL MARCADO: la clase sale antes en el CSS,
  // y buscando desde el principio el trozo salia vacio y las guardas pasaban
  // solas sin mirar nada.
  const fin = pagina.indexOf("</div>", pagina.indexOf("dorso-logo", i));
  const marca = i >= 0 ? pagina.slice(i, fin > i ? fin : i) : "";
  vale(marca.length > 0, "la carta tiene cara de atras");

  // LO MAS IMPORTANTE DE TODO ESTO: el dorso es IGUAL en las 55 cartas.
  // Un dorso distinto por carta no es un dorso, es un segundo frente, y lo
  // que hace que un monton de cartas se lea como una baraja es justo que por
  // detras no se distingan. Asi que nada de lo que identifica una carta
  // puede acabar aqui.
  vale(!/id="(num|quien|arte|estrellas|cual|el-sello)"/.test(marca),
    "y no dice QUE carta es: ni numero, ni nombre, ni ilustracion, ni rareza");
  vale(!/pintaCarta[\s\S]{0,1200}dorso-(nom|est|logo)/.test(pagina),
    "y nadie le escribe nada al pintar una carta");

  // El giro. .flip ya traia preserve-3d y su transicion de cuando el dorso
  // era el formulario; lo que se añadio es la cara y la clase que la gira.
  vale(/\.flip\.girada\{transform:rotateY\(180deg\)\}/.test(pagina),
    "la carta se voltea con una clase");
  vale(/\.dorso\{[^}]*transform:rotateY\(180deg\)/.test(pagina),
    "y el dorso esta puesto del reves, que si no se veria en espejo");
  vale(/\.cara\{[^}]*backface-visibility:hidden/.test(pagina),
    "y la cara de espaldas no se transparenta");
  vale(/prefers-reduced-motion:reduce\)\{ \.flip\{transition:none\} \}/.test(pagina),
    "y a quien prefiere no ver animaciones se le cambia la cara sin voltearla");

  // El filtro del toque. La carta se ladea siguiendo el dedo, asi que CADA
  // gesto encima acaba en un pointerup sobre ella: sin filtro, no se podria
  // ladear la carta sin que diera media vuelta.
  vale(/flip\.addEventListener\("pointerup"/.test(pagina),
    "el giro escucha pointerup");
  vale(!/flip\.addEventListener\("click"/.test(pagina),
    "y no click, que en tactil llega igual despues de arrastrar y no filtra nada");
  vale(/Math\.abs\(ev\.clientX - x0\) > 10 \|\| Math\.abs\(ev\.clientY - y0\) > 10/.test(pagina),
    "y un arrastre no la gira");
  vale(/Date\.now\(\) - t0 > 500/.test(pagina),
    "ni dejar el dedo apoyado");

  // La cara que esta de espaldas no se toca, no se tabula y no se lee.
  vale(/frente\.inert = si/.test(pagina) && /dorso\.inert = !si/.test(pagina),
    "la cara de atras no coge el tabulador ni la lee un lector de pantalla");
  // Y la carta cerrada tampoco: sigue en la pagina aunque no se vea.
  vale(/cierraSobre\(\)\{[\s\S]{0,400}?cartaALaVista\(false\)/.test(pagina),
    "y al cerrarla deja de cogerlo del todo");
  vale(/pintaCarta[\s\S]{0,2000}?cartaALaVista\(true\)/.test(pagina),
    "al abrir una carta se endereza: ninguna se abre de espaldas");

  // El oro. Todo el dorso se dibuja con --hot, asi que la STRICKE sale casi
  // sola; a mano quedan la trama y los dos halos, que son blancos escritos a
  // pelo, igual que los que el frente repasa por su cuenta.
  vale(/\.dorso\.es-gold\{--hot:var\(--oro\)/.test(pagina),
    "el dorso de una STRICKE es dorado");
  // Las rayas del fondo son NEGRAS, asi que no hay nada que repasar en la
  // STRICKE: lo que se vuelve dorado es la tinta. Con la cuadricula, que
  // era blanca, si habia que repasarla; si alguien vuelve a poner un fondo
  // claro, esto se lo recuerda.
  vale(!/--trama/.test(pagina),
    "el fondo del dorso no lleva tinta que repasar en una STRICKE");
  vale(/\.dorso\.es-gold \.dorso-est\{filter:drop-shadow\(0 0 7px rgba\(240,191,63/.test(pagina) &&
       /\.dorso\.es-gold \.dorso-nom,\.dorso\.es-gold \.dorso-nom-g\{[\s\S]{0,60}?rgba\(240,191,63/.test(pagina),
    "y los dos halos, que no siguen a la variable, en las dos lineas");
  vale(/detras\.classList\.toggle\("es-gold", !!gold\)/.test(pagina),
    "y se pone dorado con el frente, que es la misma carta por detras");

  // El logo va en SVG y no con la mascara del frente. Son nueve rectangulos
  // solidos y un <rect> no sale a medias en ningun navegador, que es
  // exactamente lo que costo dos despliegues con la mascara.
  // Ver [[jrhmweb-safari-solo-lo-ve-rick]]: la pantalla que hay a mano es
  // Chromium y dio por buenas dos versiones rotas.
  {
    const lg = marca.slice(marca.indexOf("dorso-logo"));
    vale((lg.match(/<rect /g) || []).length === 9,
      "el logo del dorso son los nueve rectangulos del GIF, dibujados");
    vale(!/mask/.test(lg), "y no una mascara, que es lo que fallo en el iPhone");
    vale(/width:27%/.test(pagina) && /\.dorso-logo\{[^}]*position:absolute/.test(pagina),
      "y va anclado al pie, no apilado bajo el rotulo");
  }
  // El rotulo es el de la pantalla de entrada, el mismo dibujo del mismo
  // sitio: cinco estrellas, el nombre en dos lineas y cinco estrellas.
  vale((marca.match(/href="#e5"/g) || []).length === 10,
    "el rotulo lleva las cinco estrellas arriba y las cinco abajo");
  // Las dos lineas van en elementos distintos, no partidas con un <br>,
  // porque cada una tiene su tamaño. El corte sigue siendo el de la
  // entrada y por la misma razon: "RICKSTAR TRADING" junto se lee como un
  // nombre.
  vale(marca.includes('<p class="dorso-nom-g">RICKSTAR</p>') &&
       marca.includes('<p class="dorso-nom">TRADING CARD GAME</p>'),
    "el nombre se corta donde en la entrada, con una linea por tamaño");
  vale(pagina.includes('<p class="entra-marca">RICKSTAR<br>TRADING CARD GAME</p>'),
    "y la entrada sigue cortandolo igual");
  // RICKSTAR mide lo mismo de ancho que la linea de abajo. La fuente es
  // monoespaciada, asi que eso es 17 caracteres contra 8: la cuenta va
  // escrita como 17/8 y no como 2.125 para que las dos queden atadas si
  // alguien toca --nom. Medido en el navegador: 2.125 clavado.
  vale(/\.dorso-nom\{font-size:var\(--nom\)\}/.test(pagina) &&
       /\.dorso-nom-g\{font-size:calc\(var\(--nom\) \* 17 \/ 8\)\}/.test(pagina),
    "y RICKSTAR abarca el mismo ancho que TRADING CARD GAME, 17 letras contra 8");
  // Centrado en la carta entera: el rotulo es el unico hijo en flujo.
  vale(/\.dorso\{[^}]*place-items:center/.test(pagina),
    "el rotulo va en el centro de la carta");
  vale(/\.dorso-rayas\{[^}]*position:absolute/.test(pagina) &&
       /\.dorso-logo\{[^}]*position:absolute/.test(pagina),
    "y ni las rayas ni el logo lo descentran: el rotulo es el unico hijo en flujo");
  // El fondo son las rayas de tubo, que en este juego SI son material de
  // carta: las llevan todas las ilustraciones. Antes habia la cuadricula
  // del cuerpo de la pagina y se leia como fondo de pantalla, no como
  // carta; por eso se cambio. Si alguien la devuelve, que sea a sabiendas.
  vale(/\.dorso-rayas\{[\s\S]{0,160}?repeating-linear-gradient\(0deg,var\(--raya\) 0 1px,transparent 1px 3px\)/.test(pagina),
    "el fondo del dorso son las rayas de tubo, las mismas de las ilustraciones");
  vale(!/dorso-cuad/.test(pagina),
    "y no queda la cuadricula, que se leia como fondo de pagina");
  // El dorso no pinta fondo propio: hereda el degradado de .cara, que es
  // el material del frente. Con un negro plano la carta parecia dos cosas.
  vale(!/\.dorso\{[^}]*background:/.test(pagina),
    "y el dorso es del mismo material que el frente, no un negro aparte");

  vale((pagina.match(/class="cara dorso"/g) || []).length === 1 &&
       (pagina.match(/\.dorso\{/g) || []).length === 1,
    "el dorso tiene una sola regla y sale una sola vez");
  // .perf-dorso es otra clase y otro sitio: el que gira para editar el
  // perfil. Si algun dia se cruzan, esto lo canta.
  vale(!/\.perf-dorso[^{]*\{[^}]*place-items:center/.test(pagina),
    "y no se ha cruzado con el dorso del perfil, que es otra cosa");
}

// --- la cuenta atras, encima de los botones ---
// Estaba debajo, en una fila que el grid le inventaba al no tener area.
{
  const m = pagina.indexOf('<div class="mandos">');
  const p = pagina.indexOf('id="proximo"');
  const b = pagina.indexOf('id="botonera"');
  vale(m > 0 && p > m && p < b, "la cuenta atras va dentro de .mandos y encima de los botones");
  vale((pagina.match(/id="proximo"/g) || []).length === 1, "y solo esta escrita una vez");
}

// --- la cuenta de sobres y los botones ---
// La cuenta vivia dentro del boton del sobre, asi que al abrir una carta
// desaparecia justo cuando quieres saber si te queda otro.
{
  const sobre = pagina.indexOf('id="sobre"');
  const cierra = pagina.indexOf("</button>", sobre);
  vale(sobre > 0 && !pagina.slice(sobre, cierra).includes('id="cuantos"'),
    "la cuenta de sobres ya no cuelga del sobre");
  const c = pagina.indexOf('id="cuantos"');
  const b = pagina.indexOf('id="botonera"');
  vale(c > 0 && b > 0 && c < b, "va justo encima de los botones");
}
// Todos del mismo ancho. Rejilla de columnas iguales, no flex: con flex el
// ancho lo decidia el texto de cada boton.
vale(/\.botonera\{[^}]*grid-template-columns:repeat\(auto-fit,minmax\(\d+px,1fr\)\)/.test(pagina),
  "los botones van en columnas iguales");
vale(!/\.botonera\{[^}]*flex-wrap/.test(pagina), "y no en una fila flexible, que los hacia desiguales");

// --- los ajustes arriba, lo de jugar abajo ---
// CERRAR SESION lleva tres vidas. Nacio arriba en la barra; el 23 de diciembre
// de 2026 Rick lo quiso abajo, junto a MUSICA; y el 30 volvio arriba, con
// MUSICA y ACTUALIZAR detras. Lo que cambio en medio es cuantos botones habia:
// cuando bajo eran pocos, y para diciembre eran nueve identicos en los que
// cerrar sesion parecia una seccion del juego mas. Arriba son ajustes, que es
// lo que son, y abajo quedan seis sitios a los que vas a jugar.
{
  const barra = pagina.indexOf('<div class="barra"');
  const finBarra = pagina.indexOf("</div>", barra);
  const enBarra = pagina.slice(barra, finBarra);
  for(const id of ["son", "refresca", "salir"]){
    vale(barra > 0 && enBarra.includes('id="' + id + '"'),
      "el boton " + id + " vive arriba en la barra");
    vale((pagina.match(new RegExp('id="' + id + '"', "g")) || []).length === 1,
      "y solo hay uno");
  }
  const iBot = pagina.indexOf('id="botonera"');
  const enBotonera = pagina.slice(iBot, pagina.indexOf("</div>", iBot));
  vale(!/id="(son|refresca|salir)"/.test(enBotonera),
    "y ninguno de los tres se quedo abajo entre los de jugar");
  // Que sean seis y no siete: un septimo haria cuatro filas en un telefono y
  // se comeria justo lo que gano sacar los ajustes de aqui.
  const suyos = enBotonera.match(/id="(ver-[a-z]+|compartir)"/g) || [];
  vale(suyos.length === 7, "abajo quedan los seis de jugar, y DESCARGAR CARTA");
  vale(enBotonera.includes('id="compartir" type="button" hidden'),
    "que sigue oculto, como lo quiso Rick");
}
// La barra entera es pointer-events:none para no tapar el sobre que hay
// debajo, y son sus hijos los que lo recuperan. Si esa regla desapareciera,
// los tres iconos dejarian de dejarse tocar sin dar ningun error: no pasaria
// nada al darles. Ahora cuelgan de ella tres botones, no solo texto.
vale(pagina.includes(".barra > *{pointer-events:auto}"),
  "los iconos de la barra se dejan tocar");
// Y pegados al canto derecho, no detras del nombre. Sin el margin-left:auto
// los tres se iban con la cuenta de cartas, y quien tiene un nombre corto
// acababa con CERRAR SESION a dos dedos de su propio nombre.
vale(/\.barra-utiles\{[^}]*margin-left:auto/.test(pagina),
  "y van pegados al canto derecho, no al nombre");
// El dibujo de actualizar puede cambiar; lo que no puede es volver a ser dos
// barras de lado a lado con un tope encima de cada una. Eso no son flechas,
// son dos faders, que es el icono de ajustes de toda la vida, y asi lo leyo
// Rick nada mas verlo. Las dos de ancho 9 son justo las que lo delataban.
{
  const i = pagina.indexOf('<g id="ico-act">');
  const dib = i > 0 ? pagina.slice(i, pagina.indexOf("</g>", i)) : "";
  const cajas = [...dib.matchAll(/width="(\d+)" height="(\d+)"/g)].map((m) => [+m[1], +m[2]]);
  vale(cajas.length > 0, "el icono de actualizar esta dibujado");
  vale(cajas.filter(([w, h]) => w >= 9 && h === 1).length < 2,
    "y no son dos barras de lado a lado, que serian dos faders");
  // A once pixeles, que es como se ve de verdad, lo unico que se lee son
  // manchas: una linea de un pixel con un travesaño es un fader de pie.
  vale(cajas.some(([w, h]) => w >= 3 && h >= 3),
    "sino una mancha maciza, que es lo unico que aguanta once pixeles");
}
// Dibujados y no escritos con un caracter: esta fuente no trae ni la nota ni el
// simbolo de encendido, y saldrian con otra tipografia.
for(const ico of ["ico-son", "ico-act", "ico-sal"]){
  vale(pagina.includes('<g id="' + ico + '">') && pagina.includes('href="#' + ico + '"'),
    "el icono " + ico + " esta dibujado y puesto");
}
// MUSICA es un interruptor y hay que poder ver como esta sin darle. Escribirle
// el texto encima, que es como lo decia antes, le borraria el dibujo.
vale(!/boton\.textContent = sonando/.test(pagina) &&
  /classList\.toggle\("son-on", sonando\)/.test(pagina),
  "el boton de musica dice como esta sin borrarse el dibujo");
vale(/boton\.setAttribute\("aria-label", sonando \?/.test(pagina),
  "y lo dice tambien para quien no ve el icono");
// 44px es el minimo que piden Apple y Google para algo que se toca con el
// dedo. Solo los del inicio: los de dentro de los paneles se leen antes.
vale(/\.botonera \.btn\{[^}]*min-height:44px/.test(pagina),
  "los botones del inicio llegan al minimo que se toca con el dedo");
// --- el nombre mas largo cabe en la columna mas estrecha ---
//
// LOTERIA (BETA) se partia en dos lineas, y no en cualquier sitio: solo donde
// la rejilla caia justo en su suelo. Primero con los 14px de aire del .btn de
// siempre, y despues, ya mas estrecho, en una franja de tablet (contenedor de
// 426 a 447). Las dos veces se arreglo a ojo y la segunda se quedo a medias.
//
// Asi que esto no comprueba un numero escrito: hace la cuenta. La fuente es
// monoespaciada, asi que cada letra ocupa el tamaño de letra mas el espaciado
// y el nombre entero mide letras x (8 + 0.8) = 8.8 cada una. La rejilla no da
// nunca columnas por debajo de su suelo, y lo que le queda al texto es ese
// suelo menos los dos costados. Si no cabe, se parte: no hay mas.
//
// Hecho asi, salta solo si alguien alarga el nombre de un boton, sube el aire
// de los costados, agranda la letra o baja el suelo de la rejilla, que son
// las cuatro maneras de volver a romperlo.
{
  const suelo = Number((pagina.match(/\.botonera\{[^}]*minmax\((\d+)px,1fr\)/) || [])[1]);
  const lado = Number((pagina.match(/\.botonera \.btn\{[^}]*padding-left:(\d+)px/) || [])[1]);
  const tam = Number((pagina.match(/\.btn\{font-family:var\(--pix\);font-size:(\d+)px/) || [])[1]);
  const esp = Number((pagina.match(/\.btn\{[^}]*letter-spacing:\.(\d+)em/) || [])[1]) / 10;
  vale(suelo > 0 && lado >= 0 && tam > 0 && esp > 0,
    "se leen el suelo de la rejilla, el aire, la letra y el espaciado");
  const caben = suelo - 2 * lado;
  // Los nombres de verdad, sacados del html, no una lista escrita a mano que
  // se quede vieja en cuanto se añada un boton.
  const nombres = [...pagina.matchAll(/<button class="btn" id="ver-[a-z]+" type="button">([^<]*?)(?:<span|<\/button>)/g)]
    .map((m) => m[1].trim());
  vale(nombres.length === 6, "y los seis nombres de los botones del inicio (" + nombres.length + ")");
  const largo = nombres.reduce((a, b) => (b.length > a.length ? b : a), "");
  const mide = largo.length * (tam + tam * esp);
  vale(mide <= caben,
    "y el mas largo, " + largo + ", cabe de una linea en la columna mas estrecha (" +
    mide.toFixed(1) + " en " + caben + ")");
}
// La loteria se abrio a todos sin haberla jugado nunca ocho personas a la vez:
// el (BETA) lo dice en el unico sitio donde se ve antes de entrar.
vale(pagina.includes('id="ver-lot" type="button">LOTERIA (BETA)<') &&
  pagina.includes('<p class="col-tit">LOTERIA (BETA)</p>'),
  "la loteria se presenta como BETA en el boton y en su ventana");
// Pero el grito de cuando ganas sigue siendo LOTERIA a secas: ahi no es el
// nombre del modo, es lo que cantas.
vale(/t\.textContent = mia \? "LOTERIA"/.test(pagina),
  "y al ganar se sigue cantando LOTERIA a secas");

// --- el aviso dice CUANTOS ---
// Parpadeaba el boton entero. Con un aviso valia; con los tres que hay ahora
// (ofertas, retos y solicitudes) podias tener tres botones de 168px saltando a
// la vez, media pantalla moviendose, y ninguno decia cuantas cosas habia.
{
  for(const id of ["ver-tru", "ver-due", "ver-ami"]){
    const i = pagina.indexOf('id="' + id + '"');
    vale(i > 0 && pagina.slice(i, pagina.indexOf("</button>", i))
      .includes('<span class="chapa" hidden>'),
      "el boton " + id + " lleva insignia, vacia y oculta de salida");
  }
  vale(!/\.btn\.avisa\{animation/.test(pagina), "el boton entero ya no parpadea");
  vale(/\.btn\.avisa\{border-color:var\(--hot\);color:var\(--hot\)\}/.test(pagina),
    "sino que se queda encendido fijo");
  // En la esquina y no en linea con el texto: en linea le robaba ancho, y en
  // escritorio MODO BATALLA, que es el nombre mas largo, se partia en dos
  // lineas mientras los otros cinco se quedaban en una.
  vale(/\.chapa\{position:absolute/.test(pagina),
    "la insignia va en la esquina, sin quitarle ancho al nombre");
  vale(/\.chapa\.recien\{animation:recien/.test(pagina),
    "y lo unico que parpadea son sus 15px");
  // Quien pide menos movimiento pierde el parpadeo, pero no el aviso: el boton
  // encendido y el numero no dependen de la animacion.
  vale(/\.chapa\.recien\{opacity:1!important\}/.test(pagina),
    "y a quien pide menos movimiento se le deja entera, no a medio parpadeo");
}
// Los cinco sitios que pintan un aviso pasan por el mismo ayudante. Si alguno
// se quedara con el toggle de antes, ese boton se encenderia sin numero dentro.
// La clase se enciende en un solo sitio, y ese sitio es pintaAviso.
{
  const i = pagina.indexOf("function pintaAviso(");
  // pagina se lee en crudo: el salto es \r\n o esto no encuentra nada.
  const dentro = i > 0 ? pagina.slice(i, pagina.indexOf("\r\n}", i)) : "";
  vale((pagina.match(/classList\.toggle\("avisa"/g) || []).length === 1 &&
    dentro.includes('boton.classList.toggle("avisa", !!txt);'),
    "el aviso se enciende en un solo sitio, y es pintaAviso");
}
vale((pagina.match(/pintaAviso\(/g) || []).length === 6,
  "los cinco avisos y el ayudante pasan por pintaAviso");
// visto=true solo lo pasan los dos paneles al abrirse: es lo que apaga el
// parpadeo de algo que ya miraste aunque dentro siga habiendo cosas.
vale(/pintaAviso\(boton, datos\.recibidas\.length, false, true\)/.test(pagina) &&
  /pintaAviso\(boton, mios\.recibidos\.length, !!mios\.duelo, true\)/.test(pagina),
  "abrir el panel apaga el parpadeo sin borrar el numero");
// Los botones tampoco se esconden hasta que sale una carta. Eso entro cuando
// cerrar sesion vivia aqui abajo y esconderlos dejaba encerrado a quien no
// tuviera sobre; ahora cerrar sesion esta arriba, pero se queda igual: con la
// botonera en blanco, quien entra sin sobre listo no ve a donde ir. El
// desvanecido se queda solo para el medio segundo del rasgado.
vale(pagina.includes(".abriendo:not(.abierto) .botonera{opacity:0}"),
  "los botones solo se esconden mientras se rasga el sobre");
{
  const i = pagina.indexOf(".botonera{");
  const regla = i >= 0 ? pagina.slice(i, pagina.indexOf("}", i)) : "";
  vale(i > 0 && !regla.includes("opacity:0"),
    "y el resto del tiempo se ven, tambien mirando el sobre sin abrir");
}

// --- el aire entre la cuenta atras y los botones ---
// Lo de arriba (cuantos y reloj) son dos lineas de lo mismo; los botones son
// otra cosa, y pegados al reloj parecian la cuarta linea del mismo parrafo.
{
  const i = pagina.indexOf(".botonera{");
  const regla = pagina.slice(i, pagina.indexOf("}", i));
  vale(regla.includes("margin-top:"), "los botones llevan su propio aire por arriba");
}

// --- que no quede un boton suelto abajo ---
// Son seis: en cinco columnas reparten 5+1, y uno suelto abajo es la unica
// reparticion fea. La caja se para en 715, que da cuatro como mucho (cinco de
// 136 con sus huecos piden 716). De 940 para arriba el problema no existe: los
// mandos se van al lado del sobre y los seis van uno por fila.
vale(pagina.includes("width:min(100%,715px)"),
  "por debajo de 940 la caja se para en cuatro columnas, sin pasar por cinco");

// --- escritorio: el sobre y los mandos, al lado ---
// Uno debajo del otro dejaban 250px de negro a cada costado del sobre y, aun
// asi, los botones caian por debajo del canto y habia que bajar. Es el unico
// sitio del juego donde sobra ancho y falta alto a la vez.
{
  const i = pagina.indexOf("@media (min-width:940px){");
  // pagina se lee en crudo: el salto es \r\n.
  const bloque = i > 0 ? pagina.slice(i, pagina.indexOf("\r\n}", i)) : "";
  vale(/grid-template-columns:auto 300px/.test(bloque),
    "en escritorio la escena se parte en dos columnas");
  vale(/\.mandos\{grid-area:1\/2;width:300px\}/.test(bloque),
    "y los mandos se van a la derecha, a la altura del sobre");
  vale(/\.botonera\{grid-template-columns:1fr\}/.test(bloque),
    "donde los seis botones van uno por fila");
}
// Y por debajo de 940 no cambia nada: el sobre arriba, los mandos debajo.
vale(/\.mandos\{grid-area:2\/1;/.test(pagina),
  "en telefono y tablet siguen siendo una sola columna");
vale(!pagina.includes("@media (min-width:940px){ .mandos{width:920px} }"),
  "y ya no hay un ancho de 920 que estirar");
// --- aire por debajo de los botones ---
// En el telefono el ultimo boton quedaba pegado al canto de la pantalla y
// parecia que la pagina se cortaba ahi.
{
  const i = pagina.indexOf(".escena{");
  const regla = i >= 0 ? pagina.slice(i, pagina.indexOf("}", i)) : "";
  vale(i > 0 && regla.includes("padding-bottom:28px"),
    "la escena deja aire por debajo del ultimo boton");
}

// --- el selector de que sobre abrir ---
// No es un adorno: elige QUE sobre abres, cambia el color de toda la pantalla
// y lo que te va a tocar. Estuvo en 6px de letra y 27 de alto, mas chico que
// cualquier otra cosa que se toque en el inicio, y se quedo asi cuando los
// botones de abajo subieron a 44.
{
  const i = pagina.indexOf(".serie-b{");
  const regla = i > 0 ? pagina.slice(i, pagina.indexOf("}", i)) : "";
  vale(/font-size:8px/.test(regla), "el selector de serie se lee del tamaño de los botones");
  vale(/min-height:44px/.test(regla), "y llega al minimo que se toca con el dedo");
  // Los dos del mismo ancho aunque Expansion 1 sea mas largo que Serie 31: son
  // las dos caras de una misma eleccion, y con anchos distintos el nombre mas
  // largo parecia el importante.
  vale(/min-width:136px/.test(regla), "y los dos miden lo mismo aunque los nombres no");
}
// El color sale del catalogo y no de la pagina: una serie nueva lo trae puesto
// sin tocar nada aqui, y la que no trae se queda con el blanco de siempre.
vale(/b\.style\.setProperty\("--c", s\.color\);/.test(pagina) &&
      /b\.style\.setProperty\("--c-claro", paraClaro\(s\.color\)\);/.test(pagina),
  "cada serie pinta su boton de su color");
vale(pagina.includes('.serie-b[aria-pressed="true"]{border-color:var(--c,var(--hot));color:var(--c,var(--hot))}'),
  "y el elegido lo usa, con el blanco de reserva");
vale(CATALOGO_ENTERO.series.some((s) => s.id === "exp1" && s.color === "#45f3ff"),
  "y la Expansion 1 trae el suyo en el catalogo");

// --- lo que cuentan las reglas ---
// El panel se quedo contando el juego de la fiesta: un set, "31 cartas"
// escrito a mano, y una de cinco estrellas "cada diecinueve sobres", que era
// de un reparto cambiado dos veces desde entonces. Un texto asi no falla, solo
// miente, y nadie lo mira. Por eso lo que se comprueba aqui son los numeros, y
// contra el catalogo de verdad, no contra otra copia escrita a mano.
{
  const i = pagina.indexOf('<dl class="faq-lista">');
  const lista = i > 0 ? pagina.slice(i, pagina.indexOf("</dl>", i)) : "";
  vale(i > 0, "el panel de preguntas sigue en su sitio");
  // Y QUE SEA UN FAQ, no la lista de antes con otro nombre. Lo que lo hace FAQ
  // es poder saltar de pregunta en pregunta sin leer las respuestas, y eso solo
  // pasa si las preguntas son preguntas.
  {
    const preg = lista.match(/<dt>[^<]*<\/dt>/g) || [];
    vale(preg.length >= 12, "y cuenta el juego en preguntas (" + preg.length + ")");
    vale(preg.every((p) => p.indexOf("<dt>\u00bf") === 0 && /\?<\/dt>$/.test(p)),
      "y todas abren y cierran interrogacion, que la fuente las dibuja");
    vale((lista.match(/<dd>/g) || []).length === preg.length,
      "y cada una tiene su respuesta, ni una suelta");
  }
  vale(!/diecinueve sobres/.test(lista), "ya no dice el 19 de un reparto viejo");
  vale(!/dia del evento|ultimo, a las 23:00/.test(lista),
    "ni acaba el 23, que paso hace rato");
  vale(!/31 cartas<\/p>/.test(pagina),
    "ni lleva el total escrito a mano: lo pone el servidor, que sabe que series hay");
  // Los temas, por su nombre tal como sale en pantalla. Antes se buscaba el
  // rotulo en negrita de cada punto; ahora no hay rotulos, asi que se busca lo
  // que el jugador leeria.
  for(const trozo of ["Serie 31 y la Expansion 1", "INTERCAMBIOS", "AMIGOS",
    "MODO BATALLA", "LOTERIA (BETA)", "STRICKE", "la forja"]){
    vale(lista.includes(trozo), "el FAQ cuenta " + trozo);
  }
  // Los tres numeros que de verdad envejecen, cada uno contra su fuente.
  const peso = (c) => (c.rareza === 5 ? 1 : 2 * (6 - c.rareza));
  const cadaCinco = (serie) => {
    const cs = CATALOGO_ENTERO.cartas.filter((c) => c.serie === serie);
    const todo = cs.reduce((a, c) => a + peso(c), 0);
    const cinco = cs.filter((c) => c.rareza === 5).reduce((a, c) => a + peso(c), 0);
    return Math.round(todo / cinco);
  };
  vale(cadaCinco("base") === 37 && /cada treinta y siete sobres/.test(lista),
    "una de cinco estrellas cuesta 37 sobres en la Serie 31, y eso es lo que dice");
  vale(cadaCinco("exp1") === 27 && /cada veintisiete en la Expansion/.test(lista),
    "y 27 en la Expansion");
  // El de las STRICKES sale de dos sitios: la tabla del worker y el catalogo.
  const tabla = fuente.match(/const GOLD = \{ 1: (\d+), 2: (\d+), 3: (\d+), 4: (\d+), 5: (\d+) \};/);
  vale(!!tabla, "la tabla de lo que cuesta una STRICKE sigue donde se la busca");
  if(tabla){
    const cada = { 1: +tabla[1], 2: +tabla[2], 3: +tabla[3], 4: +tabla[4], 5: +tabla[5] };
    const todo = CATALOGO_ENTERO.cartas.reduce((a, c) => a + peso(c), 0);
    const oro = CATALOGO_ENTERO.cartas.reduce((a, c) => a + (peso(c) / todo) / cada[c.rareza], 0);
    vale(Math.round(1 / oro) === 147 && /ciento cuarenta y siete/.test(lista),
      "y una de cada 147 cartas sale dorada, que es lo que dice");
  }
}

// --- el rotulo del juego a la izquierda, el jugador a la derecha ---
{
  const ju = pagina.indexOf('class="barra-juego"');
  const yo = pagina.indexOf('id="barra-yo"');
  const n = pagina.indexOf('id="barra-n"');
  vale(ju > 0 && ju < yo && yo < n,
    "en la barra va primero el nombre del juego y despues el jugador");
  const fin = pagina.indexOf("</span>", ju);
  vale(ju > 0 && pagina.slice(ju, fin).includes("RICKSTAR TRADING CARD GAME"),
    "y el rotulo dice RICKSTAR TRADING CARD GAME");
}
{
  const i = pagina.indexOf(".barra-juego{");
  const regla = i >= 0 ? pagina.slice(i, pagina.indexOf("}", i)) : "";
  vale(i > 0 && regla.includes("margin-right:auto"),
    "el rotulo empuja al jugador al otro extremo");
  vale(regla.includes("flex:0 0 auto"), "y no encoge");
}
{
  const i = pagina.indexOf(".barra-yo{");
  const regla = i >= 0 ? pagina.slice(i, pagina.indexOf("}", i)) : "";
  // Lo que cede cuando los tres no caben es el nombre, nunca la cuenta de
  // cartas: son cinco caracteres y se leen de un vistazo. De 47 invitados,
  // 16 pasan de trece caracteres, asi que esto se usa de verdad.
  vale(i > 0 && regla.includes("text-overflow:ellipsis") && regla.includes("min-width:0"),
    "el nombre del jugador es lo unico que se corta si no cabe");
  const j = pagina.indexOf(".barra-n{");
  const reglaN = j >= 0 ? pagina.slice(j, pagina.indexOf("}", j)) : "";
  vale(j > 0 && reglaN.includes("flex:0 0 auto"), "y la cuenta de cartas no se corta nunca");
}
{
  const enciende = ".frente.es-gold .gold-luz i{animation:reflejo-gold";
  vale(pagina.includes(enciende), "el barrido solo corre en la carta que es gold");
}
// El reflejo se cortaba al reiniciar el bucle. Se arreglo cambiando el
// degradado de fondo que movia background-position por una banda que se
// desplaza y sale entera por los dos lados. Si alguien vuelve a lo de antes,
// vuelve el corte.
{
  const i = pagina.indexOf("@keyframes reflejo-gold");
  // Ventana fija y no "hasta el primer }\n": el fichero esta en CRLF, asi
  // que ahi no hay ningun "}\n" y la rebanada salia vacia. Una rebanada
  // vacia no incluye nada, con lo que la guarda fallaba... y si alguien la
  // hubiera escrito al reves (comprobando que NO incluye algo) habria dado
  // verde para siempre sin mirar nada.
  const marco = i >= 0 ? pagina.slice(i, i + 400) : "";
  vale(marco.includes("translateX(-170%)") && marco.includes("translateX(400%)"),
    "la banda del reflejo empieza y acaba fuera de la carta, asi el bucle no se ve");
  // La cuenta esta en el comentario del CSS: con el skew la banda ocupa el
  // 117% del ancho, hacen falta 217% de recorrido y hay 256%. Si alguien
  // estrecha el recorrido por debajo de eso, vuelve el corte.
  {
    const pasos = [...marco.matchAll(/translateX\((-?[\d.]+)%\)/g)].map((m) => Number(m[1]));
    const recorre = pasos.length === 2 ? (Math.max(...pasos) - Math.min(...pasos)) * 0.45 : 0;
    vale(recorre > 217,
      "y el recorrido (" + Math.round(recorre) + "% del ancho) pasa del 217% que hace falta");
  }
  vale(!/background-position/.test(marco),
    "y no vuelve a moverse con background-position, que es lo que lo cortaba");
}
// En la rejilla el brillo va quieto: treinta y una miniaturas animadas a la
// vez en un movil es justo lo que no queremos.
{
  const i = pagina.indexOf(".mini-c.es-gold .mini-v::before");
  const bloque = i >= 0 ? pagina.slice(i, pagina.indexOf("}", i)) : "";
  vale(i >= 0 && !bloque.includes("animation"),
    "el brillo de las miniaturas es un degradado fijo, sin animacion");
}
// El .gold de antes era el brillo del sobre y no tenia nada que ver con las
// cartas gold. Con las dos cosas a la vez el nombre era una trampa.
vale(!pagina.includes('class="gold"') && !pagina.includes("@keyframes gold{"),
  "no queda nada llamandose gold que no sea una carta gold");
vale(pagina.includes('class="reflejo"') && pagina.includes("@keyframes reflejo{"),
  "el brillo del sobre se llama reflejo, y las cartas gold reusan ese mismo");

// --- el atributo hidden contra el display de autor ---
// Mordio tres veces (.campo, .escena, .cartas-lista) y cada vez se tapaba esa
// clase y la siguiente volvia a caer, asi que ahora hay una regla global. Lo
// que se vigila es que siga ahi, en las dos paginas, y que nadie vuelva a
// encender el display de algo escondido.
for (const [donde, texto] of [["el juego", pagina], ["el panel", panel]]) {
  vale(texto.includes("[hidden]{display:none !important}"),
    "en " + donde + ", el hidden se apaga de una vez para toda la pagina");
  // Sin los comentarios: dentro de uno hay un [hidden] de ejemplo, y el
  // barrido se colaba de ahi hasta la regla de al lado.
  // Y sin los :not([hidden]), que son justo lo contrario: le dan display a
  // lo que NO esta escondido, que es legitimo.
  const limpio = texto.replace(/\/\*[\s\S]*?\*\//g, "").split(":not([hidden])").join("");
  const reenciende = (limpio.match(/\[hidden\][^{}]*\{[^}]*display\s*:\s*(?!none)/g) || []);
  vale(reenciende.length === 0,
    reenciende.length
      ? "en " + donde + " hay una regla que vuelve a encender el display de algo escondido: " +
        reenciende.join(" / ")
      : "y en " + donde + " nada lo vuelve a encender");
}

// Alambre: si alguien añade una animacion nueva, que se pare aqui y la mire.
// Son las cinco de siempre: el brillo y el guiño del sobre, la punta de la
// barra, el aviso del boton y el barrido de las gold.
{
  // Las apagadas no cuentan: "animation:none" es precisamente el arreglo.
  const declaradas = (pagina.match(/animation:[a-z]/g) || []).length;
  const apagadas = (pagina.match(/animation:none/g) || []).length;
  const cuantas = declaradas - apagadas;
  vale(cuantas === 5,
    "hay " + cuantas + " animaciones en la pagina; si cambia el numero, mira " +
    "si hace falta apagarla en algun sitio");
}


// --- las columnas siguen ahi: son el registro de la fiesta ---
{
  const esquema = readFileSync(join(RAIZ, "schema.sql"), "utf8");
  vale(esquema.includes("platillo  TEXT") && esquema.includes("platillo2 TEXT"),
    "una base nueva ya nace con las columnas del menu");
  // La base que ya existe necesita la migracion, y tiene que estar escrita.
  const mig = readdirSync(join(RAIZ, "migraciones"));
  const suya = mig.filter((f) => f.includes("platillo"));
  vale(suya.length === 1, "y la que ya existia tiene su migracion");
  const texto = readFileSync(join(RAIZ, "migraciones", suya[0]), "utf8");
  vale(texto.includes("ALTER TABLE usuarios ADD COLUMN platillo  TEXT") &&
       texto.includes("ALTER TABLE usuarios ADD COLUMN platillo2 TEXT"),
    "que añade las dos columnas");
  // El orden importaba: el worker escribia esas columnas en cada confirmacion,
  // asi que desplegarlo antes de aplicarla las rompia todas. Ya no se escriben,
  // pero la migracion se queda escrita: hay bases que todavia no la aplicaron.
  vale(texto.includes("antes de desplegar el worker nuevo"),
    "y dice que se aplica antes de desplegar, que es el orden que no se puede equivocar");
}


// --- el pedido y la asistencia ya no salen del worker ---
// La fiesta fue el 23 de diciembre de 2026 y el panel enseñaba hasta el 29
// quien venia, con quien y que iba a comer. Rick pidio quitarlo. Lo que se
// vigila aqui es que no viaje: mientras el worker lo mandara, daria igual que
// el panel no lo pinte, porque sigue yendo en la respuesta y cualquiera con la
// sesion del admin lo ve en la red.
vale(!fuente.includes("PLATILLOS"), "el menu de la fiesta ya no existe en el worker");
// El "14/55 cartas" de cada fila. El 31 estuvo escrito a mano en el panel y
// se quedo viejo el dia que salio la Expansion, diciendo 31 habiendo 48. Ahora
// lo manda el worker, y cuenta solo las series abiertas: el panel no adelanta
// cuantas cartas trae una serie que no ha salido.
vale(/total: cuantasHay\(ahora\),/.test(fuente),
  "el worker le dice al panel cuantas cartas se pueden tener");
vale(!/\/31 cartas/.test(panel) && panel.includes('"/" + TOTAL + " cartas'),
  "y el panel usa esa cuenta en vez de un numero escrito a mano");
vale(/TOTAL = d\.total \|\| 0;/.test(panel), "que recoge al pintar la lista");

vale(!/plato2?: u\.platillo/.test(fuente) && !/asiste: u\.asiste/.test(fuente) &&
     !/acomp: u\.acomp/.test(fuente),
  "y el panel no recibe ni la respuesta ni el platillo de nadie");
// Ni se piden a la base, que es una columna menos por invitado en la consulta
// mas gorda del panel.
vale(!/u\.asiste|u\.acomp|u\.platillo/.test(fuente),
  "ni se leen de la base para armar la lista");
// Pero las COLUMNAS siguen ahi: son el registro de quien vino y que comio, y
// eso no se borra por dejar de enseñarlo. Si alguien las quita, salta aqui.
{
  const esqRsvp = readFileSync(join(RAIZ, "schema.sql"), "utf8");
  vale(["asiste  INTEGER", "acomp   INTEGER", "platillo  TEXT", "platillo2 TEXT"]
    .every((c) => esqRsvp.includes(c)),
    "pero la base conserva lo que contesto cada quien");
}
// --- el tope de sobres acumulados ---
// Se prueba con la funcion de verdad recortada del worker, no buscando
// numeros en el texto: lo que importa es lo que calcula.
{
  const T = reloj.TOPE_SOBRES;
  vale(T === 25, "el tope son 25 sobres (es " + T + ")");

  const ahora = Date.now();
  const actual = reloj.ranuraDe(ahora);   // ya no hay tope que recorte
  const kit = KIT_HOY;

  // Alguien que no entra desde el primer dia: le tocarian muchisimos.
  const pila = reloj.estadoSobres(0, 0, ahora);
  const bruto = actual + kit + 1;
  vale(bruto > T, "sin tope tendria " + bruto + ", que pasa de 25");
  vale(pila.listos === T, "con tope se queda en " + pila.listos);
  vale(pila.lleno === true, "y se sabe que esta al tope, para poder decirselo");
  vale(pila.perdidos === bruto - T,
    "y dice cuantos sobran, que es lo que el worker tiene que asentar");

  // Quien va al dia no nota nada.
  const pocos = reloj.estadoSobres(actual - 2, 0, ahora, 0);
  vale(pocos.listos === 3 + kit, "quien va al dia sigue igual (" + pocos.listos + ")");
  vale(pocos.perdidos === 0 && pocos.lleno === false, "y no pierde nada");

  // Justo en el filo: 15 clavados no es pasarse.
  const filo = reloj.estadoSobres(actual - (T - 1) + kit, 0, ahora, 0);
  vale(filo.listos === T && filo.perdidos === 0,
    "con 15 justos no se pierde ninguno (listos " + filo.listos + ", perdidos " + filo.perdidos + ")");

  // Y el que no tiene ninguno sigue sin tener ninguno.
  const seco = reloj.estadoSobres(actual + 50, 0, ahora, 0);
  vale(seco.listos === 0 && seco.perdidos === 0, "y a quien no le toca no se le inventa nada");
}
// Asentar el tope sube el alta, y eso es lo unico que puede hacer. Bajarla
// mete el siguiente sobre en una ranura ya gastada y deja al invitado sin
// poder abrir nada; ya paso una vez en produccion.
{
  const i = fuente.indexOf("async function asientaTope");
  const cuerpo = i >= 0 ? fuente.slice(i, fuente.indexOf("\n}", i)) : "";
  vale(i > 0, "existe el asiento del tope");
  vale(cuerpo.includes("usuario.alta + perdidos"), "y solo suma al alta");
  vale(!/alta\s*-\s*/.test(cuerpo), "nunca resta");
  vale(cuerpo.includes("WHERE id = ? AND alta = ?"),
    "y comprueba el alta que leyo, para que dos peticiones a la vez no descuenten dos veces");
  vale(cuerpo.includes("if (!perdidos) return;"), "sin sobrante no escribe nada");
}
vale(fuente.includes("await asientaTope(db, usuario, estado.perdidos);"),
  "el tope se asienta en cuanto el sitio mira al invitado, no solo al abrir");
vale(pagina.includes('" SOBRES, EL TOPE"'),
  "y la pagina le dice que esta al tope, que si no parece que la cuenta atras se averio");

{
  vale(fuente.includes("const TOPE_CORREOS = 100;"), "y el tope de Resend, 100");
  vale(fuente.includes("tope: TOPE_CORREOS"),
    "y el panel enseña ese mismo numero, que es lo unico que se hace con el");
}


// --- recortar la lista del panel ---
// Queda una sola cosa: lo que este escrito en el buscador. Eran tres, y las
// otras dos —la respuesta a la invitacion y el platillo— se fueron con la
// fiesta.
{
  const i = panel.indexOf("function filtra(){");
  const cuerpo = i >= 0 ? panel.slice(i, panel.indexOf("\n  }", i)) : "";
  vale(i > 0, "el panel recorta la lista");
  vale(cuerpo.includes("var cabe = !q || li.dataset.busca.indexOf(q) >= 0;"),
    "por lo escrito en el buscador, y ya");
  vale(!/fRsvp|fPlato|dataset\.(asiste|platos|falta)/.test(cuerpo),
    "sin rastro de los recortes por respuesta ni por platillo");
}
{
  const i = panel.indexOf("li.dataset.busca = ");
  const cuerpo = i >= 0 ? panel.slice(i, i + 700) : "";
  vale(i > 0 && cuerpo.includes('plano(u.nombre + " " + u.correo)'),
    "cada fila lleva por que se la puede buscar: nombre y correo");
  vale(!/dataset\.(asiste|platos|falta)/.test(cuerpo),
    "y ya no lleva encima lo que contesto a la invitacion");
}
// Y que no quede el hueco: ni las pestañas de respuesta, ni la caja del
// pedido, ni la marca de VIENE en cada fila, ni el contador de arriba. Esto
// es una lista: lo que no este aqui es lo que se volvio a colar.
for (const rastro of ['data-rsvp="', 'class="pestanas"', 'id="pedido"', "pintaPedido",
  "pintaPestanas", "nombrePlato", "pedido-f", "m-vienen", '"rsvp '
]) {
  vale(!panel.includes(rastro), "en el panel ya no queda " + rastro);
}
{
  // Eran cinco y son cuatro. El numero importa por como se parten en el
  // telefono: con cinco iban 3 y 2, con cuatro irian 3 y 1 y el ultimo se
  // queda solo en medio del renglon, asi que de 460px para abajo van de dos
  // en dos. Si alguien mete o quita un dato, aqui se entera.
  const i = panel.indexOf('<div class="marcador"');
  const trozo = i >= 0 ? panel.slice(i, panel.indexOf("</div>\r\n\r\n", i)) : "";
  const datos = (trozo.match(/class="dato"|class="dato" id=/g) || []).length;
  vale(datos === 4, "el marcador del panel tiene cuatro datos (son " + datos + ")");
  vale(/@media \(max-width:460px\)\{\s*\.marcador\{display:grid;grid-template-columns:1fr 1fr\}/
    .test(panel), "y en el telefono se parten de dos en dos, no 3 y 1");
}




// A 320 los botones salen de 143 y el mas largo pide mas de 100 de texto: con
// 14 de relleno a cada lado partia en dos lineas y su fila crecia sola. El que
// mandaba era VER COLECCION, que ya no existe desde que la coleccion vive
// dentro del perfil; el tope sigue haciendo falta para los que quedan.
vale(/\.btn\{[^}]*padding:12px clamp\(/.test(pagina),
  "y el relleno cede en pantallas estrechas, para que ninguno parta en dos lineas");
// El boton de ASISTENCIA abria el dorso de la carta, que era el formulario de
// la invitacion, y los dos se fueron con la fiesta.
//
// El dorso VOLVIO el 25 dic 2026, pero como dorso de verdad: la marca del
// juego, igual en las 55 cartas. Lo que esta guarda vigilaba sigue valiendo,
// solo que al reves: antes era que no hubiera dorso, porque un giro sin cara
// detras enseña un fondo vacio; ahora es que la cara que hay NO sea otra vez
// un formulario, que es lo que no debe volver.
vale(!/ASISTENCIA/.test(pagina), "no queda ningun rastro de la asistencia en la pagina");
vale((pagina.match(/class="cara/g) || []).length === 2,
  "la carta de la escena tiene dos caras, el frente y el dorso, y ni una mas");
{
  const i = pagina.indexOf('<div class="cara dorso"');
  const f = pagina.indexOf("</div>", pagina.indexOf("dorso-logo", i));
  const atras = i >= 0 && f > i ? pagina.slice(i, f) : "";
  vale(atras.length > 0 && !/<input|<label|<form|<select|<textarea/.test(atras),
    "y el dorso es la marca del juego, no un formulario como el de antes");
}

// --- la portada ---
// Las cinco estrellas arriba y las cinco abajo, con el dibujo de las cartas.
{
  const filas = pagina.match(/<svg class="entra-est"[\s\S]*?<\/svg>/g) || [];
  vale(filas.length === 2, "el rotulo lleva dos filas de estrellas");
  vale(filas.every((f) => (f.match(/href="#e5"/g) || []).length === 5),
    "de cinco cada una, y con la misma estrella que las cartas");
}
vale(/entra-est[\s\S]{0,400}entra-marca[\s\S]{0,400}entra-est/.test(pagina),
  "una encima del nombre y la otra debajo");

// --- cuantas tienes de cada una ---
// En la esquina de abajo a la derecha de cada carta de la coleccion.
vale(/\.mini-x\{margin-left:auto/.test(pagina),
  "la cuenta de copias se va al extremo derecho de su fila");
vale(/cu\.textContent = "x" \+ copias/.test(pagina),
  "y dice cuantas tienes, el x1 incluido");
vale(/\.mini-c\.repe \.mini-x\{color:var\(--hot\)\}/.test(pagina),
  "las que repites cantan mas, que son las que puedes cambiar");

// Las miniaturas llevan las mismas lineas que la carta grande. Alli no estan
// escritas: se las echa .ruido por encima. La coleccion y el intercambio van
// en un z-index mas alto que esa capa, asi que ahi hacen falta a mano, y
// tienen que ser el mismo patron y no uno parecido.
{
  // El color paso a variable (--sombra) con el tema claro; el patron, que
  // es lo que esta guarda vigila, no se toco.
  const rayas = "repeating-linear-gradient(0deg,var(--sombra) 0 1px,transparent 1px 3px)";
  vale((pagina.split(rayas).length - 1) === 4,
    "el patron de lineas esta escrito en cuatro sitios: la capa, la miniatura, la ventana del trato y la carta tapada del duelo");
  // Y cada uno en su regla. Se busca el selector y se mira si el patron cae
  // dentro de sus llaves, que sale mas claro que armar una expresion regular
  // con un gradiente entero dentro.
  const enLaRegla = (sel) => {
    const i = pagina.indexOf(sel);
    return i >= 0 && pagina.slice(i, pagina.indexOf("}", i)).includes(rayas);
  };
  vale(enLaRegla(".ruido{"), "uno es la capa que cubre la pagina entera");
  vale(enLaRegla("\n.mini-v::after{"),
    "y el otro la ventana de la miniatura, con el mismo patron exacto");
    // La de una gold es aparte y NO lleva el mismo patron: ahi las lineas van
    // doradas. Si alguna vez vuelven a ser negras, lo dice la guarda de arriba.
}
vale(/\.mini-v::after\{[^}]*pointer-events:none/.test(pagina),
  "y esa capa no se come el clic que abre la carta");
// El motivo de que haga falta duplicarlo. Si alguien baja la coleccion por
// debajo de la capa, las miniaturas saldrian con las lineas dos veces.
vale(/\.col\{[^}]*z-index:50/.test(pagina) && /\.ruido\{[^}]*z-index:40/.test(pagina),
  "la coleccion sigue por encima de la capa, que es justo por lo que hacen falta");
// El nombre la soltó: en dos sitios a la vez sobraba.
vale(!/\(copias > 1 \? "  x" \+ copias : ""\)/.test(pagina),
  "y el nombre de la carta ya no la repite");

vale(/\.tru-est svg\{/.test(pagina), "y las estrellas del panel tienen su regla de tamaño");
// Son las mismas de la carta grande, no un caracter: esta fuente no trae el
// simbolo de estrella y saldria con otra tipografia.
vale(/s\.innerHTML = dibujaEstrellas\(n\)/.test(pagina),
  "se dibujan con el mismo SVG que la carta, no con un caracter que la fuente no tiene");
vale(!/\u2605/.test(pagina), "no se cuela ninguna estrella de texto");
const MAYUSCULA_ACENTUADA = /[\u00C0-\u00D0\u00D2-\u00DE]/; // sin \u00D1, que es la enE
const soloTexto = (s) =>
  s.replace(/<script[\s\S]*?<\/script>/g, " ")
   .replace(/<style[\s\S]*?<\/style>/g, " ")
   .replace(/<!--[\s\S]*?-->/g, " ")
   .replace(/<[^>]*>/g, " ");
const texto = soloTexto(pagina);
// El centinela: si soloTexto() se rompiera y devolviera vacio, las dos
// guardas de abajo darian verde sin haber mirado nada. Antes se apoyaba en
// "MI CUMPLEAÑOS", que se fue con la fiesta; ahora, en el boton de la
// portada, que es lo primero que ve cualquiera que entre.
vale(texto.includes("PEDIR ACCESO"), "se pudo leer el texto de la pagina");
const conMayusculaAcentuada = texto
  .split("\n")
  .map((linea, i) => [i + 1, linea.trim()])
  .filter(([, linea]) => MAYUSCULA_ACENTUADA.test(linea));
vale(conMayusculaAcentuada.length === 0,
  `ninguna vocal acentuada en mayuscula en la pagina${
    conMayusculaAcentuada.length
      ? ": " + conMayusculaAcentuada.map(([n, l]) => "linea " + n + " -> " + l.slice(0, 60)).join(" | ")
      : ""}`);

// Una etiqueta a medio escribir, como el <div cla que quedo de una edicion a
// mano, el navegador se la traga junto a la siguiente y la carta sigue
// pintandose: por eso paso inadvertida. Aqui no.
// La firma de una etiqueta a medio escribir es que se abre y llega otro '<'
// antes que su '>'. Comprobado contra el archivo que tenia el fallo: ahi
// encuentra uno y aqui ninguno.
// Los cuadros se esconden poniendoles el atributo hidden desde el JS, y quien
// los apaga es la regla .col[hidden]{display:none}. Esa regla pesa una clase
// mas un atributo: exactamente lo mismo que un .col.loquesea. Cualquier regla
// posterior que vuelva a declarar display para un .col le gana por ir despues
// y el cuadro se queda pintado encima del juego sin que nadie lo abra. Paso:
// .col.pregunta{display:grid} tapaba la pagina entera. Por eso toda regla de
// .col que toque display tiene que llevar :not([hidden]) o ser la del propio
// atributo.
// El (?![\w-]) es para que .col cuente como clase entera: sin el tambien
// entraban .col-in, .col-cab y .col-rej, que son otras clases y no se apagan
// con ese atributo. Los comentarios se quitan antes o se cuelan en el selector.
const estilos = (pagina.match(/<style[^>]*>([\s\S]*?)<\/style>/g) || [])
  .join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
const malas = [...estilos.matchAll(/([^{}]*)\{([^{}]*)\}/g)]
  .filter(([, sel, cuerpo]) => /\.col(?![\w-])/.test(sel) && /(^|[;{\s])display\s*:/.test(cuerpo))
  .map(([, sel]) => sel.replace(/\s+/g, " ").trim())
  .filter((sel) => !/\[hidden\]/.test(sel));
vale(malas.length === 0,
  `toda regla .col que toca display respeta [hidden]${malas.length ? ": " + malas.join(" | ") : ""}`);

const rotas = pagina.match(/<[a-zA-Z][^<>]*</g) || [];
vale(rotas.length === 0,
  `ninguna etiqueta quedo a medio escribir${rotas.length ? ": " + rotas.map((s) => s.replace(/\s+/g, " ")).join(", ") : ""}`);

// El sobre se abre con una bandera que impide pedir dos a la vez. Esa bandera
// se ponia en true al empezar y se soltaba a mano en cada salida: en los dos
// caminos de error si, y en el bueno no. Resultado: con varios sobres
// acumulados el primero abria y los demas no, porque todo clic posterior
// moria en la primera linea del handler. Habia que recargar la pagina, que es
// lo unico que volvia a ponerla en false. Reproducido con tres sobres antes de
// tocar nada, y con los tres abriendo seguidos despues.
//
// Se vigila que se suelte en un finally, que es lo que quita la clase entera
// de fallo: ninguna salida puede olvidarla, ni las que alguien añada manana.
const sueltaEnFinally = /finally\s*\{[^{}]*abriendoSobre\s*=\s*false/.test(pagina);
vale(sueltaEnFinally, "la bandera del sobre se suelta en un finally");
const ponenTrue = (pagina.match(/abriendoSobre\s*=\s*true/g) || []).length;
vale(ponenTrue === 1, `solo un sitio pone la bandera del sobre en true (hay ${ponenTrue})`);

// Y como la bandera ya no se queda puesta, lo que impide abrir dos de un doble
// toque pasa a ser el CSS: durante los 430ms del rasgado el sobre sigue en
// pantalla y .abierto todavia no ha entrado. Sin esta regla, dos toques
// seguidos abririan dos sobres y la primera carta se perderia sin verse.
const tapaAlRasgar = /\.abriendo\s+\.sobre\s*\{[^}]*pointer-events\s*:\s*none/.test(estilos);
vale(tapaAlRasgar, "el sobre no se deja pulsar mientras se rasga");

// Cada ilustracion lleva en su URL una marca sacada de su contenido, para que
// reemplazarla cambie la URL y los navegadores que ya la tenian pidan la
// nueva. Si alguien cambia el archivo y se olvida de recalcular la marca, la
// URL se queda igual y la imagen vieja sigue viendose hasta un dia entero, o
// hasta una semana por el stale-while-revalidate. Eso ya paso.
//
// Se importa marcaEsperada del propio script en vez de repetir el calculo
// aqui: si la regla cambia, cambia en un solo sitio.
//
//   node scripts/versiona-imagenes.mjs
const { marcaEsperada } = await import("./versiona-imagenes.mjs");
const sinMarcar = cat.filter((c) => !/\?v=[0-9a-f]{8}$/.test(c.img));
vale(sinMarcar.length === 0,
  `toda ilustracion lleva marca de version${sinMarcar.length ? ": " + sinMarcar.map((c) => c.num).join(", ") : ""}`);
const desfasadas = cat.filter((c) => c.img !== marcaEsperada(c.img));
vale(desfasadas.length === 0,
  `ninguna marca se quedo vieja${desfasadas.length ? ": " + desfasadas.map((c) => c.num + " (" + c.nombre + ")").join(", ") + " -- corre: node scripts/versiona-imagenes.mjs" : ""}`);

// Las dos pistas de musica, por lo mismo y con mas motivo: el audio se sirve
// con "max-age=31536000, immutable", asi que quien ya tenga theme.mp3 no lo
// vuelve a pedir en un año. Cambiar los bytes sin cambiar la marca no le llega
// a nadie que haya entrado una sola vez.
const htmlCumple = readFileSync(join(RAIZ, "public/tcg/index.html"), "utf8");
const pistas = [...htmlCumple.matchAll(/src="(audio\/[^"?]+\.mp3)(\?v=[0-9a-f]{8})?"/g)];
vale(pistas.length === 2, "las dos pistas de musica estan declaradas (hay " + pistas.length + ")");
const pistasSinMarca = pistas.filter((m) => !m[2]);
vale(pistasSinMarca.length === 0,
  "toda pista lleva marca de version" +
    (pistasSinMarca.length ? ": " + pistasSinMarca.map((m) => m[1]).join(", ") : ""));
const pistasViejas = pistas.filter((m) => m[1] + (m[2] || "") !== marcaEsperada(m[1]));
vale(pistasViejas.length === 0,
  "ninguna marca de audio se quedo vieja" +
    (pistasViejas.length
      ? ": " + pistasViejas.map((m) => m[1]).join(", ") + " -- corre: node scripts/versiona-imagenes.mjs"
      : ""));

// El kit de bienvenida tiene fecha, asi que no se puede comprobar con el reloj
// de hoy: se recorta el calculo de sobres del propio worker y se le pregunta
// con dos relojes, uno antes del dia y otro despues. Se recorta en vez de
// importar porque src/cumple.js es un modulo de Worker y traerlo entero aqui
// arrastraria el fetch y los bindings.
//
// Lo que se vigila es que antes no de nada y que despues de exactamente cinco
// sobres mas. Ni cuatro ni seis: un kit que da de mas se come el calendario.

vale(reloj.KIT === 5, `el kit son cinco sobres (son ${reloj.KIT})`);
const antesDelKit = reloj.KIT_DESDE - 3600e3;
const yaConKit = reloj.KIT_DESDE + 3600e3;
vale(reloj.estadoSobres(0, 0, antesDelKit).kit === 0, "antes de su dia el kit no reparte nada");
vale(reloj.estadoSobres(0, 0, yaConKit).kit === reloj.KIT, "desde su dia el kit reparte");

// Cinco exactos: se compara contra la cuenta de siempre al MISMO reloj, para
// que la diferencia no se mezcle con las ranuras que pasan entre dos relojes.
const abiertos = 10;
const actualKit = reloj.ranuraDe(yaConKit);   // ya no hay tope que recorte
// El alta se elige para que la pila quede pequeña. Antes se comparaban dos
// pilas enormes partiendo de alta 0, y desde que hay tope eso no dice nada:
// las dos se recortarian a 15 y la diferencia saldria cero.
const altaKit = actualKit - abiertos - 2;
const sinKit = Math.max(0, actualKit - (altaKit + abiertos) + 1);
const conKit = reloj.estadoSobres(altaKit, abiertos, yaConKit).listos;
vale(conKit === sinKit + reloj.KIT,
  `desde su dia hay exactamente cinco sobres mas (${sinKit} -> ${conKit})`);

// Y el reverso, que conviene tenerlo escrito porque no es obvio: a quien ya
// esta al tope, el kit y los sobres de regalo no le suman nada. Es lo que
// significa que el maximo sea 15 de verdad y no un numero pintado. Si algun
// dia se quiere que los regalos entren por encima del tope, hay que cambiar
// esto a proposito.
vale(reloj.estadoSobres(0, 0, yaConKit, 20).listos === reloj.TOPE_SOBRES,
  "ni con veinte sobres de regalo se pasa de 25");

// Aqui se contaba el total de sobres que quedaban hasta el cierre, y se
// comprobaba que el kit lo subiera cinco y ni uno mas. Ese total ya no es un
// numero: el juego no acaba. Lo que queda por vigilar es que siempre haya otro
// en camino, por lejos que se mire.
const dentroDeUnAno = yaConKit + 365 * 24 * 60 * 60 * 1000;
// El alta va diez ranuras por delante y no tres: el kit adelanta cinco, asi que
// con tres aun le tocarian sobres y proxima saldria null por tenerlos listos.
const muyLejos = reloj.estadoSobres(reloj.ranuraDe(dentroDeUnAno) + 10, 0, dentroDeUnAno);
vale(muyLejos.listos === 0 && typeof muyLejos.proxima === "number" &&
     muyLejos.proxima > dentroDeUnAno,
  "dentro de un año sigue habiendo un sobre en camino, con su hora");
vale(muyLejos.cerrado === false, "y el juego sigue sin cerrar");


// El CSS vive dentro de un <style> en la propia pagina, asi que una llave mal
// cerrada no la caza nadie: el navegador se la traga y se lleva por delante lo
// que venga detras. Ya paso hoy. Una sustitucion mal hecha duplico el bloque de
// prefers-reduced-motion y dejo su *{animation-duration:.001s!important} FUERA
// del @media, lo que apagaba todas las animaciones del sitio para todo el
// mundo, no solo para quien pide menos movimiento. No daba error en ningun
// sitio: habia que medirlo en el navegador para verlo.
const css = pagina.slice(pagina.indexOf("<style>") + 7, pagina.indexOf("</style>"));
let hondo = 0, nuncaBajo = 0;
for (const c of css) {
  if (c === "{") hondo++;
  else if (c === "}") { hondo--; if (hondo < nuncaBajo) nuncaBajo = hondo; }
}
vale(hondo === 0 && nuncaBajo === 0,
  `las llaves del <style> cierran (acaba en ${hondo}, baja hasta ${nuncaBajo})`);

// Y que lo que apaga animaciones siga dentro de su media query. Se quitan los
// bloques @media enteros y se mira lo que queda, que es lo que aplica siempre.
const sinMedias = (s) => {
  let fuera = "", i = 0;
  for (;;) {
    const j = s.indexOf("@media", i);
    if (j < 0) { fuera += s.slice(i); break; }
    fuera += s.slice(i, j);
    let k = s.indexOf("{", j);
    if (k < 0) break;
    for (let d = 0; k < s.length; k++) {
      if (s[k] === "{") d++;
      else if (s[k] === "}" && --d === 0) { k++; break; }
    }
    i = k;
  }
  return fuera;
};
vale(!/animation-duration\s*:\s*[.0]\S*s\s*!important/.test(sinMedias(css)),
  "ninguna regla apaga las animaciones de toda la pagina");


// El correo de la liga. Decia "vence en media hora", y el dia que la liga paso
// a durar lo que la sesion ese texto se quedo mintiendo: el invitado tiraba un
// correo que le servia para siempre y volvia a pedir otro, que es justo lo que
// se intentaba evitar. No lo caza nadie mirando la pagina, porque esto solo se
// ve al recibirlo, y para verlo hay que gastar uno de los 100 del dia.
//
// Se renderiza de verdad: se recorta mandaLiga del worker y se le da un fetch
// falso que captura lo que se mandaria. Buscar frases en el codigo fuente no
// valdria, porque el texto se arma con plantillas.
const sacaFn = (n) => {
  const i = fuente.indexOf("function " + n + "(");
  const ini = fuente.lastIndexOf("async", i) === i - 6 ? i - 6 : i;
  return fuente.slice(ini, fuente.indexOf("\n}", i) + 2);
};
const correoLiga = await new Promise((listo) => {
  const armado = new Function("fetch",
    `const KIT = ${reloj.KIT};\nconst KIT_DESDE = ${reloj.KIT_DESDE};\n` +
    sacaFn("escapaHtml") + "\n" + sacaFn("correoSobre") + "\n" +
    sacaFn("mandaLiga") + "\nreturn { mandaLiga };"
  )(async (_u, o) => { listo(JSON.parse(o.body)); return { ok: true }; });
  armado.mandaLiga({ RESEND_API_KEY: "x", FROM_EMAIL: "a@b" }, "x@y.test", "Rick",
    "https://jrhm.studio/tcg/?e=TOKENDEPRUEBA");
});
const correoTodo = correoLiga.text + correoLiga.html;
vale(!/media hora|vence/i.test(correoTodo), "el correo no promete que la liga venza");
vale(/las veces que quieras/.test(correoLiga.text) && /las veces que quieras/.test(correoLiga.html),
  "el correo dice que la liga sirve siempre, en texto y en html");
vale(!correoTodo.includes("${"), "no quedo ninguna plantilla sin resolver en el correo");
vale(correoTodo.includes("?e=TOKENDEPRUEBA"), "la liga va dentro del correo");


// El peso de cada carta. La formula se escribe aqui igual que en el worker, y
// justo debajo se comprueba que el worker la lleva tal cual: si no, esta
// prueba estaria midiendo una copia suya y no el sorteo de verdad.
const pesoDe = (c) => (c.rareza === 5 ? 1 : 2 * (6 - c.rareza));
const pesos = cat.map(pesoDe);
vale(fuente.includes("CARTAS.map((c) => (c.rareza === 5 ? 1 : 2 * (6 - c.rareza)))"),
  "el worker reparte con los pesos que esta prueba da por buenos");

// --- el panel no se abre a quien no es ---
// Cada endpoint de admin se guarda solo. Esta prueba no da por bueno que el
// de al lado lo haga: recorre todos los que hay y exige las dos lineas a cada
// uno, para que el que se añada mañana no se cuele sin ellas.
{
  const nombres = [];
  let i = -1;
  while ((i = fuente.indexOf("async function admin", i + 1)) >= 0) {
    nombres.push(fuente.slice(i + "async function ".length, fuente.indexOf("(", i)));
  }
  vale(nombres.length >= 7, "hay " + nombres.length + " endpoints de admin");
  for (const n of nombres) {
    const abre = fuente.indexOf("async function " + n + "(");
    const cuerpo = fuente.slice(abre, abre + 420);
    vale(cuerpo.includes("const jefe = await quienAdmin(request, env);") &&
         cuerpo.includes("if (!jefe) return mal('No existe esa ruta.', 404);"),
      n + " comprueba que eres tu, y contesta 404 y no 403");
  }
  // Y que esten enchufados al ruteo, que si no la funcion es adorno.
  for (const ruta of ["admin/cartas", "admin/quitarcarta"]) {
    vale(fuente.includes("ruta === '" + ruta + "' && post"), ruta + " esta en el ruteo");
  }
}

// --- quitar una carta ---
// Se quita una copia, la mas vieja, que es la misma que elegiria un trueque.
vale(fuente.includes("'SELECT id FROM cartas WHERE usuario = ? AND num = ? ORDER BY id LIMIT 1'"),
  "quitar una carta se lleva una sola copia, la mas vieja");
vale(fuente.includes("if (!POR_NUM.has(num)) return mal('Esa carta no existe.', 404);"),
  "y solo de una carta que exista en el catalogo");
// Si era la ultima, las ofertas que la daban por suya se caen. Es lo mismo
// que hace un trueque al llevarse una copia, y por el mismo motivo.
{
  const i = fuente.indexOf("if (quedan === 0) {");
  const dentro = i >= 0 ? fuente.slice(i, i + 420) : "";
  vale(dentro.includes("UPDATE trueques SET estado = 'caducado'"),
    "si era la ultima copia, las ofertas que dependian de ella se caen");
  vale(dentro.includes("(de = ? AND ofrece = ?) OR (para = ? AND pide = ?)"),
    "las de los dos lados: la que el ofrece y la que le piden");
}

vale(pesos.every((p) => p > 0), "ninguna carta tiene peso cero");

// Las probabilidades se miden POR SERIE y no sobre el catalogo entero: sortea()
// reparte dentro de la serie del sobre que se abrio, asi que la suma de las 55
// juntas no es un numero que el juego use para nada.
const pesoSerie = (id) =>
  cat.filter((c) => c.serie === id).reduce((a, c) => a + pesoDe(c), 0);
const saleEn = (id, rz) =>
  cat.filter((c) => c.serie === id && c.rareza === rz)
     .reduce((a, c) => a + pesoDe(c), 0) / pesoSerie(id);

vale(pesoSerie("base") === 187,
  "los pesos de la Serie 31 suman 187 (cambia este numero si mueves una rareza)");
vale(pesoSerie("exp1") === 137, "y los de la Expansion 1 suman 137");

// Lo que Rick pidio: que las de cinco cuesten. Se comprueba el numero que
// importa y no la formula, que es cuantas veces sale una de cinco estrellas.
vale(Math.abs(saleEn("base", 5) * 100 - 2.67) < 0.05,
  "una de cinco estrellas sale el " + (saleEn("base", 5) * 100).toFixed(2) + "% de las veces");
// Antes era el 5.21%, asi que se quedo en la mitad justa.
vale(Math.abs(saleEn("base", 5) * 2 - 0.0521) < 0.002,
  "la mitad de lo que salia antes, ni mas ni menos");
// Y las otras cuatro casi no se movieron: el cambio era solo para la de arriba.
vale([26.04, 37.50, 18.75, 12.50].every((antes, i) =>
  Math.abs(saleEn("base", i + 1) * 100 - antes) < 1.3),
  "y las demas rarezas se quedaron donde estaban");

// Y la Expansion tiene que costar lo mismo pese a tener veinticuatro cartas y
// no treinta y una. Lo que iguala a las dos no es cuantas cartas hay dentro, es
// el peso por rareza: si alguien añade cartas sin cuidar ese reparto, el sobre
// nuevo se vuelve una via facil para las de arriba y salta aqui.
//
// Esta guarda se perdio durante unas horas el 29 de diciembre de 2026 y vale la
// pena contarlo. Rick quiso de cinco estrellas a cuatro de las siete
// ilustraciones nuevas; con SIETE cartas de cinco dentro, la Expansion repartia
// al doble que la Serie 31 y no habia forma de compensarlo desde abajo (para
// bajar siete cartas de peso 1 al 2.67% harian falta 255 puntos de peso en las
// otras diecisiete, y diecisiete de UNA estrella solo dan 170). La salida fue
// la unica que habia: QUITAR cartas de cinco. Bajaron la 047 y la 048 a cuatro
// y la escalera entera volvio a su sitio, asi que esto vuelve a mirar las cinco
// rarezas y no cuatro.
for (let r = 1; r <= 5; r++) {
  vale(Math.abs(saleEn("exp1", r) - saleEn("base", r)) * 100 < 3.5,
    "una de " + r + " estrellas sale casi igual en las dos series (" +
    (saleEn("exp1", r) * 100).toFixed(2) + "% y " + (saleEn("base", r) * 100).toFixed(2) + "%)");
}
// --- el gold, por dentro ---
{
  // Se saca la funcion del worker y se tira muchas veces, que es la unica
  // forma de saber si los porcentajes son los que dicen ser. El margen es
  // ancho a proposito: esto no es un test de estadistica, es una alarma por
  // si alguien escribe 10 donde iba 100.
  const i = fuente.indexOf("const GOLD =");
  const trozo = fuente.slice(i, fuente.indexOf("\n}", fuente.indexOf("function esGold")) + 2);
  const { GOLD, esGold } = new Function(
    "crypto", trozo + "\nreturn { GOLD, esGold };")(globalThis.crypto);

  // Lo que pidio Rick, rareza por rareza.
  const pedido = { 1: 100, 2: 150, 3: 200, 4: 250, 5: 300 };
  for (const rz of [1, 2, 3, 4, 5]) {
    vale(GOLD[rz] === pedido[rz],
      "la gold de " + rz + " estrellas sale 1 de cada " + GOLD[rz]);
  }
  // Cuanto mas rara la carta, mas cuesta su gold: si esto deja de cumplirse
  // es que alguien cambio un numero sin mirar los de al lado.
  vale([1, 2, 3, 4].every((rz) => GOLD[rz] < GOLD[rz + 1]),
    "y cada rareza cuesta mas que la anterior");
  // Una rareza que no exista no puede repartir gold gratis.
  vale(esGold(9) === 0 && esGold(undefined) === 0,
    "una rareza que no esta en la tabla no da gold");

  // La tirada de verdad, en la rareza mas comun y en la mas rara.
  for (const [rz, tiradas] of [[1, 120000], [5, 300000]]) {
    let salieron = 0;
    for (let n = 0; n < tiradas; n++) salieron += esGold(rz);
    const unaCada = salieron ? tiradas / salieron : Infinity;
    const quiere = GOLD[rz];
    vale(unaCada > quiere * 0.72 && unaCada < quiere * 1.4,
      "tirando " + tiradas + " veces la de " + rz + " estrellas salio 1 de cada " +
      Math.round(unaCada) + " (pide 1 de cada " + quiere + ")");
  }

  // Y lo que de verdad cuesta una gold de cinco estrellas, que es lo que
  // nadie calcula de cabeza: hay que sacar primero la carta de cinco (2.67%)
  // y encima acertar el 1/300. Si este numero se desploma algun dia, es que
  // la carta de la que se presume dejo de serlo.
  const golDeCinco = saleEn("base", 5) / GOLD[5];
  vale(Math.round(1 / golDeCinco) > 9000,
    "una gold de cinco estrellas sale 1 de cada " + Math.round(1 / golDeCinco) +
    " sobres, contando que primero hay que sacar la de cinco");

}
// Las cuatro puertas por las que una carta podria colarse a un trueque en la
// version que no es. Las dos primeras al proponer y las dos ultimas al
// aceptar; las de aceptar son las que mas importan, porque ahi ya se mueve
// de dueño.
//
// Antes estas cuatro decian gold = 0 y las doradas no se cambiaban. Ahora
// llevan la version como parametro y esa version sale del propio trueque,
// que guarda una sola bandera para las dos cartas: un trueque es entero de
// normales o entero de STRICKES, y uno mezclado no se puede ni escribir.
{
  const puertas = [
    ["SELECT COUNT(*) AS n FROM cartas WHERE usuario = ? AND num = ? AND gold = ?", 2],
    ["AND num = ? AND gold = ? ORDER BY id LIMIT 1", 2],
  ];
  for (const [texto, cuantas] of puertas) {
    const n = fuente.split(texto).length - 1;
    vale(n === cuantas, "hay " + n + " de " + cuantas + " consultas de trueque que miran la version: " +
      texto.slice(0, 40) + "...");
  }
  // Y que ninguna se quede con el literal de antes: seria una puerta abierta
  // a mover una dorada dentro de un trueque de normales.
  vale(!fuente.includes("AND num = ? AND gold = 0 ORDER BY id LIMIT 1"),
    "y ninguna se quedo con el gold = 0 de antes");
  // La version la pone el trueque guardado, no quien contesta.
  vale(fuente.includes(".bind(t.de, t.ofrece, t.gold)") &&
    fuente.includes(".bind(t.para, t.pide, t.gold)"),
    "al aceptar, la version sale del trueque y no de la peticion");
  // Y la barrida de las que se caen va acotada a la misma version: mover una
  // normal no tiene por que tumbar una oferta por la dorada de ese numero.
  vale(fuente.includes("WHERE estado = 'abierto' AND id <> ? AND gold = ?"),
    "y la barrida no tumba ofertas de la otra version");
  vale(fuente.includes("WHERE usuario = ? AND gold = 1 GROUP BY num"),
    "y las gold se cuentan aparte para el apartado de la coleccion");
    // La coleccion son solo las normales. Es lo que decidio Rick: una carta
    // que solo tengas dorada sale bloqueada en CARTAS y no suma al 31/31.
    vale(fuente.includes("WHERE usuario = ? AND gold = 0 GROUP BY num"),
      "la coleccion cuenta solo las normales");
    // Y la misma consulta del panel de admin NO lleva el filtro, que desde ahi
    // se borran cartas y tambien hay que poder borrar las doradas. Si algun dia
    // alguien "arregla" esto poniendole el filtro, que se entere aqui.
    vale(fuente.includes("'SELECT num, COUNT(*) AS copias FROM cartas WHERE usuario = ? GROUP BY num'"),
      "pero la del panel de admin las sigue viendo todas");
  // Sus normales y sus doradas van por separado y no sumadas: se cambian las
  // dos, pero cada una solo con las de su clase, asi que no pueden salir en
  // la misma lista.
  vale(fuente.includes("const normales = f.copias - golds;") &&
    fuente.includes("if (golds > 0) (suGold[f.usuario] ||= {})[f.num] = golds;"),
    "lo que otro puede darte lleva las dos cuentas por separado");
}
vale(fuente.includes("INSERT INTO cartas (usuario, num, origen, obtenida, gold) VALUES (?, ?, ?, ?, ?)"),
  "el sobre guarda si la carta salio gold");
{
  const mig = readdirSync(join(RAIZ, "migraciones")).filter((f) => f.includes("gold"));
  // Dos: la que metio la columna en las cartas, y la que la metio en los
  // trueques cuando las STRICKES empezaron a cambiarse.
  vale(mig.length === 2, "las dos columnas gold tienen su migracion (" + mig.join(", ") + ")");
  const texto = readFileSync(join(RAIZ, "migraciones", mig[0]), "utf8");
  vale(texto.includes("ALTER TABLE cartas ADD COLUMN gold INTEGER NOT NULL DEFAULT 0"),
    "que la añade con DEFAULT 0, que es lo que son las que ya existen");
  vale(texto.includes("ANTES de desplegar el worker nuevo"),
    "y dice que va antes del despliegue, que es el orden que no se puede equivocar");
  const esquema = readFileSync(join(RAIZ, "schema.sql"), "utf8");
  vale(esquema.includes("gold     INTEGER NOT NULL DEFAULT 0"),
    "y una base nueva ya nace con ella");
}
// --- la pagina ---
// Las gold en su propia pestaña: no le quitan sitio a la rejilla de las 31.
vale(pagina.includes('id="pane-gold"') && pagina.includes('id="gold-rej"'),
  "la coleccion tiene su pestaña de gold");
vale(pagina.includes('id="col-tab-gold"') && pagina.includes('data-pane="pane-gold"'),
  "con su pulsador para entrar");
{
  // Los dos paneles y sus dos pestañas, y que ninguno se quede suelto.
  const paneles = (pagina.match(/class="col-pane"/g) || []).length;
  const pulsa = (pagina.match(/class="col-tab[ "]/g) || []).length;
  vale(paneles === 2 && pulsa === 2,
    "son dos paneles y dos pestañas (" + paneles + " y " + pulsa + ")");
  vale(pagina.includes('abrePestana("pane-cartas");'),
    "y al abrir la coleccion se empieza por las cartas");
}
{
  /* --- el orden de las rejillas: la serie manda antes que la rareza ---
     Rick: "las cartas de la Expansion en el Perfil se mezclan con la de Serie
     31, deberian ir despues (por la numeracion)". Ordenando solo por rareza la
     032 —que es de una estrella— cae entre la 001 y la 031, y la numeracion
     deja de poderse seguir. Con la serie delante la coleccion se lee como esta
     numerada, y dentro de cada bloque las estrellas siguen separando los
     grupos. */
  const firma = "function porSerieYRareza(x, y){";
  vale(pagina.includes(firma),
    "las rejillas de la coleccion ordenan con porSerieYRareza");
  const desde = pagina.slice(pagina.indexOf(firma));
  const laSerie = desde.indexOf("SERIEN[x.serie]");
  const laRareza = desde.indexOf("x.rareza");
  vale(laSerie > -1 && laRareza > -1 && laSerie < laRareza,
    "y la serie pesa ANTES que la rareza, que es lo que saca la Expansion del medio");
  vale(/if\(!\(lista\[i\]\.serie in SERIEN\)\) SERIEN\[lista\[i\]\.serie\] = Object\.keys\(SERIEN\)\.length;/.test(pagina),
    "el orden de las series sale de como vienen las cartas, sin una segunda lista");
  // Tres: las dos rejillas de la coleccion y el elegidor de la loteria, que
  // tiene que ofrecer las cartas en el MISMO orden en que las acabas de ver
  // en tu coleccion; si ordenara por su cuenta, armar la tabla seria buscar.
  vale((pagina.match(/\.sort\(porSerieYRareza\)/g) || []).length === 3,
    "y lo usan las tres rejillas: las cartas, las STRICKES y el elegidor de la loteria");
  vale((pagina.match(/x\.rareza - y\.rareza/g) || []).length === 1,
    "la rareza se compara en un solo sitio, asi que nadie vuelve a ordenar por su cuenta");
}
// El top 5 se quito entero: ruta, pestaña, pintor y estilos. Se comprueba
// que no quede un cabo suelto, que es lo facil de olvidar al borrar algo que
// tocaba cinco sitios.
vale(!pagina.includes("pane-tabla") && !pagina.includes("tabla-lista") &&
  !pagina.includes("/api/cumple/tabla") && !pagina.includes("tabla-f"),
  "del top 5 no queda nada en la pagina");
vale(!/\btabla\(/.test(fuente) && !fuente.includes("ruta === 'tabla'"),
  "ni en el worker");
vale(pagina.includes("var puedoDar = Object.keys(mias);"),
  "se puede ofrecer cualquier carta que tengas, este repetida o no");
vale(pagina.includes('cual.classList.toggle("es-gold", !!gold);'),
  "y al abrir el sobre se canta que salio gold");
// --- que no quede nada blanco dentro de una carta gold ---
// La barra de experiencia llevaba la mitad de abajo en un gris fijo y al
// lado del dorado se leia como un filo blanco. Lo demas (las rayas de
// dentro y el brillo que sigue al dedo) salia de --line y de un blanco a
// pelo, y se arregla redefiniendo la variable dentro de la cara.
vale(pagina.includes(".frente.es-gold .xp i.on{background:linear-gradient(var(--oro) 0 55%,#9c7c22 55%)}"),
  "la barra de la gold es dorada tambien por abajo, sin el gris");
vale(pagina.includes("--line:var(--linea-oro);"),
  "y las rayas de dentro siguen al dorado");
// Sobre crema ese dorado palido es casi el fondo, asi que en claro se
// oscurece. Las dos versiones tienen que existir: si alguien borra la clara,
// el filo de una STRICKE desaparece y nadie lo ve hasta abrirla con el tema.
vale(/--linea-oro:rgba\(240,191,63,\.32\);/.test(pagina) &&
  /--linea-oro:rgba\(138,96,0,\.42\);/.test(pagina),
  "y ese filo tiene version oscura y clara");
vale(/--brillo-oro:rgba\(240,191,63,\.24\);/.test(pagina) &&
  /--brillo-oro:rgba\(0,0,0,\.14\);/.test(pagina),
  "y el halo de la STRICKE, que en claro pasa a ser sombra");
// El cerco de 4px es el hueco contra lo que hay detras: del color de la
// pagina, no negro, o en claro sale una raya donde no habia nada.
vale(!/box-shadow:0 0 0 4px #000/.test(pagina),
  "y ningun cerco de carta se queda negro a mano");
{
  // Dentro de las reglas de la cara gold no puede quedar un blanco a pelo.
  const reglas = pagina.match(/\.frente\.es-gold[^{]*\{[^}]*\}/g) || [];
  const conBlanco = reglas.filter((x) => /255,\s*255,\s*255|#fff|#a3a3a3/i.test(x));
  vale(reglas.length >= 4 && conBlanco.length === 0,
    "ninguna de las " + reglas.length + " reglas de la cara gold deja un blanco suelto");
}
// --- las gold suben cinco escalones de estrellas ---
vale(pagina.includes("var cuantas = gold ? a.rareza + 5 : a.rareza;"),
  "la carta gold se enseña con cinco estrellas mas: la de 1 con 6, la de 5 con 10");
// Las dos rejillas comparten el mismo pintor de miniaturas, asi que las
// gold se ven con su ilustracion igual que las demas y no como una etiqueta
// de texto. Lo unico que las distingue es el cuarto argumento, que decide si
// las estrellas van subidas.
vale(pagina.includes("est.innerHTML = dibujaEstrellas(oro ? a.rareza + 5 : a.rareza);"),
  "el pintor de miniaturas sube las estrellas solo cuando se le pide");
vale(pagina.includes("caja.appendChild(miniatura(a, mis[a.num], true));"),
  "la pestaña gold pinta cartas con ilustracion, y con las estrellas subidas");
vale(pagina.includes("miniatura(a, tengo[a.num] || 0, false));"),
  "CARTAS usa el mismo pintor, sin marca dorada y sin subir estrellas");
  // CARTAS no puede llevar nada dorado: ese era el encargo.
  vale(!pagina.includes("miniatura(a, tengo[a.num] || 0, true"),
    "y no hay forma de que CARTAS pinte una dorada");
  // Y abrir una carta tiene que mirar de que rejilla vienes, no lo que tengas:
  // con la normal y la dorada de la misma, desde CARTAS se abre la normal.
  vale(pagina.includes("pintaCarta(a, copias, true, !!oro);"),
    "abrir una carta mira la rejilla de la que vienes");
  // Lo que no puede volver es la resta a mano: la coleccion ya llega sin
  // doradas, y restarlas otra vez las quitaria dos veces. misGolds si existe,
  // pero como la lista de lo que puedes cambiar en STRICKES, no como resta.
  vale(!/mias\[n\]\s*-\s*\(?misGolds/.test(pagina) && !pagina.includes("- (misGolds[n] || 0)"),
    "la pagina no resta las gold a mano");
  vale(pagina.includes("var misGolds = SESION.golds || {};"),
    "y usa las doradas como lo que son, la lista de lo que puedes cambiar");
// Y que no vuelvan las cajitas de texto que habia antes.
vale(!pagina.includes("gold-c{") && !pagina.includes('className = "gold-c"'),
  "no quedan las etiquetas de texto de antes");
vale(pagina.includes('<div class="col-rej" id="gold-rej">'),
  "la pestaña gold usa la misma reticula que la de las cartas");

// --- como se llaman de cara al jugador ---
// Dentro son "gold" en todas partes y eso se queda asi a proposito; hay una
// nota en src/cumple.js diciendo por que. Lo que el jugador lee es STRICKE,
// y eso si se vigila: un renombrado a medias deja la pestaña diciendo una
// cosa y el rotulo de la carta otra, y las dos se leen en la misma pantalla.
{
  vale(pagina.includes('data-pane="pane-gold">STRICKES</button>'),
    "la pestaña se llama STRICKES");
  vale(pagina.includes('"STRICKES " + cuantas : "STRICKES"'),
    "y sigue llamandose asi con la cuenta al lado");
  vale(pagina.includes('("STRICKE" + (copias > 1 ? " x" + copias : ""))'),
    "el rotulo de la carta abierta dice STRICKE, en singular");
  vale(/<dt>\u00bfQue es una STRICKE\?<\/dt>/.test(pagina),
    "y el FAQ explica que son, que antes no las mencionaba");
  vale(fuente.includes("'No tienes esa STRICKE.'") &&
    fuente.includes("'Esa persona no tiene esa STRICKE.'"),
    "y el worker las llama igual cuando te niega el trueque");

  // Que no quede ni un GOLD donde lo pueda leer alguien. Los comentarios no
  // cuentan: ahi el nombre interno es el correcto.
  const sueltos = pagina.split("\n")
    .filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l))
    .filter((l) => /"GOLD|>GOLD<|'GOLD/.test(l));
  vale(sueltos.length === 0,
    "y no queda ningun GOLD a la vista" + (sueltos.length ? ": " + sueltos[0].trim() : ""));
}

// --- la forja, en la pagina ---
{
  vale(pagina.includes('<div class="forja" id="forja" hidden>'),
    "el aviso de la forja esta, y arranca escondido");
  vale(pagina.includes('<button class="btn lleno" id="forja-btn" type="button">FORJAR STRICKE</button>'),
    "con su boton");
  vale(pagina.includes('var puedeForjar = !!deColeccion && !gold && copias >= FORJA;'),
    "que solo sale desde CARTAS, sobre la normal y con las copias justas");
  vale(pagina.includes('<p class="pregunta-txt" id="forja-aviso"></p>') &&
    pagina.includes('id="forja-si"') && pagina.includes('id="forja-no"'),
    "y antes de fundir nada se pregunta, que no se deshace");
  vale(pagina.includes('fetch("/api/cumple/forja"'), "la pagina se lo pide al servidor");
  vale(/<dt>\u00bfPuedo conseguir una STRICKE sin esperar a la suerte\?<\/dt>/.test(pagina),
    "y el FAQ lo explica");

  // El numero de la pagina y el del worker tienen que ser el mismo. Si se
  // separan, el boton sale cuando el servidor todavia dice que no (y el
  // jugador se come un error), o no sale cuando ya se podria.
  const enPagina = pagina.match(/var FORJA = (\d+);/);
  const enWorker = fuente.match(/const FORJA = (\d+);/);
  vale(enPagina !== null && enWorker !== null && enPagina[1] === enWorker[1],
    "y la pagina pide las mismas copias que el servidor (" +
      (enPagina ? enPagina[1] : "?") + " / " + (enWorker ? enWorker[1] : "?") + ")");
}

// --- el trueque de STRICKES, en la pagina ---
{
  vale(/\[\["", "CARTAS NORMALES"\], \["g", "STRICKES"\]\]/.test(pagina),
    "se elige primero que version cambias");
  vale(pagina.includes("pide: quiero, gold: modoGold }"),
    "y eso es lo que se le manda al servidor");
  // Las listas de las dos versiones nunca estan vivas a la vez: el cuerpo se
  // redibuja entero al cambiar. Si se mantuvieran las dos, lo facil seria
  // acabar ofreciendo una dorada de una lista por una normal de la otra.
  vale(pagina.includes("var suyasDe = function(g){ return (modoGold ? g.strickes : g.cartas) || {}; };"),
    "y cada version mira su propia lista");
  // Las tres decisiones del historial preguntan antes de hacerse. Lo que
  // guarda esto no es el texto, es que ningun boton llame a responde() de
  // forma directa: los tres estan pegados y una pulsacion de mas cerraba una
  // oferta sin vuelta atras.
  vale(pagina.includes('id="tru-seguro"') && pagina.includes('id="tru-si"') &&
    pagina.includes('id="tru-no"'), "existe el dialogo de confirmacion del trueque");
  for (const q of ["ACEPTAR EL CAMBIO", "RECHAZAR", "CANCELAR LA OFERTA"]) {
    vale(pagina.includes('pregunta("' + q + '"'), "y se pregunta antes de: " + q);
  }
  vale(!/boton2\("(ACEPTAR|NO|CANCELAR)", function\(\)\{ responde\(/.test(pagina),
    "ningun boton del historial llama a responde() sin preguntar");

  // ---- el trato, dibujado ----
  // Una oferta era una frase de doce palabras en letra de 6.5px, y los dos
  // datos que de verdad deciden —si la que te dan te falta, y que te queda de
  // la que te piden— habia que ponerlos de memoria. Aceptar mueve dos cartas
  // y no se deshace, asi que ahora van pegados al boton.
  vale(pagina.includes("function trato(recibes, das, oro, sinMarcas){"),
    "una oferta se dibuja como las dos cartas que cambian de sitio");
  vale(pagina.includes('tengo ? "YA LA TIENES x" + tengo : "TE FALTA"'),
    "y dice si la que te dan te falta");
  vale(pagina.includes('quedan === 1 ? "ES TU UNICA" : loQueTeQueda(quedan - 1)'),
    "y lo que te queda de la que te piden, que es la cuenta que importa ahi");
  vale(pagina.includes(".tru-cm.es-bien{color:var(--bien)}") &&
    pagina.includes(".tru-cm.es-mal{color:var(--mal)}"),
    "con el verde y el rojo de siempre");
  // Cada lado desde quien mira: de una que te llega te llevas lo que ofrece,
  // y de una tuya lo que pediste. Invertirlo contaria el trato al reves.
  vale(pagina.includes("trato(t.ofrece, t.pide, !!t.gold)") &&
    pagina.includes("trato(t.pide, t.ofrece, !!t.gold)"),
    "y cada una lo dibuja por el lado que le toca");
  // La ilustracion, solo de las que ya son tuyas, en cualquiera de las dos
  // versiones. Es la misma regla de la rejilla y lo unico que impide que el
  // panel se baje las 31 (veintiun megas) y que el arte salga del servidor
  // antes de tocarte.
  vale(pagina.includes("var tengoLaCarta = (SESION.coleccion || {})[num] || (SESION.golds || {})[num];"),
    "la ventana solo pinta arte de una carta que ya sea tuya");
  vale(pagina.includes('<g id="cambio">') && pagina.includes('<use href="#cambio"/>'),
    "y la flecha del cambio va dibujada, que esta fuente no trae ninguna");

  // ---- elegir tocando, en dos pasos ----
  // Cuatro listas desplegables eran un formulario: esconden lo que tienen
  // hasta que las tocas. Solo sobrevive la de normales contra STRICKES, que
  // no elige una carta sino en que juego estas.
  vale((pagina.match(/document\.createElement\("select"\)/g) || []).length === 1,
    "solo queda una lista desplegable, la de normales contra STRICKES");
  // La ilustracion es el control: tocarla abre la ventana de elegir. No hay
  // rejilla arriba ni boton de cambiar abajo, que para llegar a ese boton
  // habia que pasar de largo la lista de nombres, justo donde la mano no va.
  vale(pagina.includes('var vi = quiero ? ventana(quiero, modoGold, eligeLaQueBuscas)') &&
    pagina.includes('var vd = leDoy ? ventana(leDoy, modoGold, eligeLaQueDas)'),
    "se elige tocando la ilustracion de cada lado");
  vale(pagina.includes('abreElector("QUE BUSCAS"') && pagina.includes('abreElector("LE DAS"'),
    "y cada lado abre su ventana de elegir");
  vale(pagina.includes('function ranura(texto, alTocar){') &&
    pagina.includes(".tru-vent.vacia{border-style:dashed}"),
    "y lo que falta por llenar se ve como una ranura, no como una carta que no tienes");
  vale(pagina.includes('c.textContent = "tiene x" + (suyasDe(g)[quiero] || 0);'),
    "A QUIEN dice cuantas tiene cada uno de esa misma carta");
  // Y los ordena por ese numero, que si no el x3 podia salir debajo del x1 y
  // el dato no servia para decidir. El desempate por nombre evita que la
  // lista parezca moverse sola entre cargas.
  vale(pagina.includes("return (suyasDe(b)[quiero] || 0) - (suyasDe(a)[quiero] || 0) ||"),
    "y los pone de mas copias a menos");
  vale(pagina.includes("(quienTiene[quiero] || []).slice().sort("),
    "sin revolver la lista que comparten todas las cartas");
  // La que le das sale propuesta sola: de lo que te queda, lo que a el le
  // falta, y de eso lo que mas repetido tengas. Si la eliges tu se respeta;
  // si la puso la pantalla se recalcula al cambiar de persona, que entonces
  // cambia cual es la mejor.
  vale(pagina.includes("if(quiero && (!leDoyEsMio || dables.indexOf(leDoy) < 0)){"),
    "la carta que le das sale elegida sola, salvo que la cambies tu");
  // Las dos marcas van debajo de su propia ilustracion, no al final de la
  // pantalla: lo que le vale a el (que decide si te dice que si) y lo que te
  // cuesta a ti. Hablan de personas distintas, asi que ninguna sobra.
  vale(pagina.includes('[suyas[leDoy] ? "YA LA TIENE" : "LE FALTA", suyas[leDoy] ? "es-mal" : "es-bien"],'),
    "y dice bajo su ilustracion si al otro le sirve");
  vale(pagina.includes('[sola2 ? "ES TU UNICA" : loQueTeQueda(mias[leDoy] - 1), sola2 ? "es-mal" : ""]'),
    "y ahi mismo lo que te cuesta a ti");
  // En condicional: "TE QUEDAN 1" se leia como cuantas tienes ahora, que es la
  // cuenta contraria a la que importa con el dedo sobre el boton. Y en una sola
  // funcion, que la regla de singular y plural se usa en tres sitios.
  vale(pagina.includes('return n === 1 ? "TE QUEDARIA 1" : "TE QUEDARIAN " + n;'),
    "lo que te quedaria se dice en condicional y cuadra en singular");
  vale((pagina.match(/loQueTeQueda\(/g) || []).length === 4 &&
    !pagina.includes('"TE QUEDAN "'),
    "y la frase vive en un solo sitio, no repetida en tres");
  // La fuente no trae vocales acentuadas en mayuscula: QUEDARIA sin tilde.
  vale(!/QUEDAR[ÍÁÉÓÚ]/.test(pagina),
    "sin vocales acentuadas en mayuscula, que la fuente no las trae");

  // ---- las secciones se pliegan ----
  // Con dos ofertas, una propuesta tuya y dos en el historial esto ya medía
  // mas que la pantalla de un telefono, con las cuatro abiertas a la vez.
  vale(pagina.includes("var sec = function(titulo, cuantas, abre){"),
    "cada seccion se pliega y dice cuantas cosas guarda");
  vale(pagina.includes("var hayOfertas = mios.recibidos.length > 0 && !vengoDeColeccion;") &&
    pagina.includes('sec("PROPONER", 0, !hayOfertas)'),
    "y se abre sola la unica que tiene algo que hacer");

  // ---- entrar desde la coleccion ----
  // Ves que te falta la 19 estando en la coleccion: ese es el momento en que
  // nace la gana de cambiar, y hasta ahora el hueco no hacia nada.
  vale(pagina.includes("pideEsta = function(num, aQuien){"),
    "tocar un hueco de la coleccion lleva al intercambio");
  vale(pagina.includes("var quiero = vengoDeColeccion,"),
    "y esa carta llega ya elegida, sin buscarla otra vez entre treinta y una");
  vale(pagina.includes("if(quiero && buscables.indexOf(quiero) < 0) quiero = null;"),
    "y si resulta que nadie la tiene, se cae a elegir normal");
}

// --- el sobre de regalo ---
{
  // El color sale de sustituir --hot dentro del sobre, igual que las STRICKE
  // hacen con --oro. Por eso no hay que repetir ni una regla del dibujo: lo
  // que ya pintaba de blanco pasa a pintar de rosa.
  vale(pagina.includes(".sobre.es-regalo{--hot:#f9ccff}"),
    "el sobre de regalo cambia --hot por el rosa");
  // EL SOBRE CON COLOR, DEL REVES, Y SOLO EN CLARO. En oscuro se queda tal
  // cual esta publicado: papel negro y letra del color. En claro el color
  // pasa a ser EL SOBRE y la letra va blanca encima, que es lo que pidio
  // Rick el 30 dic 2026. El tinte es el color OSCURECIDO: sobre el cian
  // crudo #45f3ff el blanco da 1.35 y no se lee nada; sobre el oscurecido,
  // 5.32.
  vale(pagina.includes("html.claro .sobre.es-color{--tinte:var(--c-claro)}") &&
    pagina.includes("html.claro .sobre.es-duelo{--tinte:var(--batalla)}"),
    "cada sobre que se invierte sabe cual es el suyo ya oscurecido");
  {
    const vuelta = /html\.claro \.sobre\.es-color, html\.claro \.sobre\.es-duelo\{([\s\S]*?)\}/.exec(pagina);
    vale(!!vuelta, "y hay un bloque que les da la vuelta");
    if (vuelta) {
      for (const v of ["--bg:var(--tinte)", "--panel:var(--tinte)", "--casilla:var(--tinte)",
        "--hot:#ffffff", "--ink:#ffffff", "--pluma:255,255,255"]) {
        vale(vuelta[1].indexOf(v) >= 0, "con " + v);
      }
      // --bg es el que mas facil se olvida: la chapa de "Incluye 1 Carta" es
      // un rectangulo de --hot con letra de --bg, y sin esto sale blanca
      // sobre blanca. Se vio asi antes de arreglarlo.
    }
    // La vuelta SOLO existe en claro. Si alguien quita el html.claro, el
    // sobre de oscuro —que es lo que esta publicado— cambia sin querer.
    vale(!/[^ ]\.sobre\.es-color, \.sobre/.test(pagina),
      "y solo en claro: en oscuro el sobre se queda como esta publicado");
  }
  // EL AVISO DE ABRIR SE QUEDA FUERA DE LA VUELTA. Cuelga del sobre pero se
  // pinta FUERA de el, sobre la pagina: con la vuelta puesta heredaba el
  // blanco y quedaba blanco sobre crema. Se vio asi antes de arreglarlo.
  vale(/html\.claro \.sobre\.es-color \.pide,\r?\n/.test(pagina) &&
    /html\.claro \.sobre\.es-duelo \.pide\{color:var\(--tinte\)\}/.test(pagina),
    "y el aviso de abrir va del color del sobre, no del blanco de dentro");

  // EL DE REGALO NO SE DA LA VUELTA (Rick, 30 dic 2026). Invertido quedaba
  // magenta electrico: #f9ccff es magenta al 100% pero aguado a L90, asi que
  // al bajarle la luz aparecia el color entero y se perdia lo que lo hacia de
  // regalo. Aqui el rosa se queda de CUERPO, tal como se eligio, y lo que
  // cambia es la tinta. Rompe la regla de los otros dos a proposito: un sobre
  // de regalo tiene que parecerse a un regalo, no a sus hermanos.
  {
    const rega = /html\.claro \.sobre\.es-regalo\{([\s\S]*?)\}/.exec(pagina);
    vale(!!rega, "el sobre de regalo tiene regla propia en claro");
    if (rega) {
      vale(rega[1].indexOf("--tinte:#f9ccff") >= 0,
        "y conserva de CUERPO el rosa que se eligio, no uno calculado");
      vale(rega[1].indexOf("--hot:#45104c") >= 0 && rega[1].indexOf("--ink:#45104c") >= 0,
        "y lo que cambia es la tinta, que pasa a ciruela (10.55 de contraste)");
      vale(rega[1].indexOf("--pluma:69,16,76") >= 0,
        "y los medios tonos van de ciruela, que ahi el claro es el papel");
      vale(rega[1].indexOf("#ffffff") < 0,
        "y no se le cuela el blanco de los sobres que si se invierten");
    }
    // El aviso de abrir no necesita regla propia: cae en html.claro .pide,
    // que sin color de serie usa --ink, y aqui --ink ya es el ciruela.
    vale(!/html\.claro \.sobre\.es-regalo \.pide/.test(pagina),
      "y su aviso de abrir sale solo, sin regla aparte");
  }

  // El sobre no se invierte si no tiene color. La Serie 31 no lleva ninguno,
  // y la clase es justo lo que lo decide.
  vale(pagina.includes('var conColor = !esRegalo && !esDuelo && !!(suya && suya.color);') &&
    pagina.includes('sobre.classList.toggle("es-color", conColor);'),
    "y la clase dice cuales tienen color, que son los que se invierten");
  // Al volver a la Serie 31 hay que borrar lo escrito en linea: el elemento
  // es el mismo, y lo de en linea manda sobre cualquier regla. Sin esto el
  // sobre de la Serie 31 se quedaba con el cian de la Expansion.
  vale(pagina.includes('sobre.style.removeProperty("--serie-cruda");') &&
    pagina.includes('sobre.style.removeProperty("--c-claro");'),
    "y el color viejo se borra al cambiar de serie");
  vale(pagina.includes('var esRegalo = (SESION.regalo || 0) > 0;') &&
    pagina.includes('sobre.classList.toggle("es-regalo", esRegalo);'),
    "y se pone solo mientras le queden de regalo por abrir");
  vale(pagina.includes('if(d && typeof d.regalo === "number") SESION.regalo = d.regalo;'),
    "esa cuenta llega del servidor, que es quien manda");

  // La columna y su migracion. Sin ella el worker nuevo falla al abrir un
  // sobre, asi que se aplica ANTES de desplegar.
  vale(/regalo_abierto INTEGER NOT NULL DEFAULT 0/.test(readFileSync(join(RAIZ, "schema.sql"), "utf8")),
    "la columna esta en el esquema");
  let mig = "";
  try { mig = readFileSync(join(RAIZ, "migraciones/2026-12-17-sobre-regalo.sql"), "utf8"); } catch {}
  vale(/ALTER TABLE usuarios ADD COLUMN regalo_abierto/.test(mig),
    "y su migracion existe");
  // El relleno importa tanto como la columna: sin el, los 17 invitados que ya
  // recibieron sobres verian el suyo de color por un regalo de la semana
  // pasada. Se dan por gastados y solo cuenta lo que se regale desde ahora.
  vale(/UPDATE usuarios SET regalo_abierto = regalo/.test(mig),
    "y da por gastados los que ya estaban regalados");

  // Y que lo diga con letras, no solo con el color: el rosa solo lo entiende
  // quien ya vio un sobre normal, y a muchos el primero que les llega es el
  // regalado.
  vale(/queEs\.textContent = esRegalo \? "Sobre de regalo"/.test(pagina) &&
    pagina.includes('"Incluye 1 Carta"'),
    "el sobre de regalo lo dice ademas de verse distinto");
}

// --- los sobres sueltos reparten de todas las series ---
// Rick: "en los sobres de regalo y de batalla no debe existir el boton para
// seleccionar entre serie 31 o expansion... que esten las 48 cartas en esos
// sobres". Un sobre que llega solo no se pide de ningun escaparate, asi que no
// es de ninguna serie: reparte del monton entero.
{
  vale(fuente.includes("const suelto = eraRegalo || eraDuelo;"),
    "el servidor sabe cuando el sobre que toca no es de ninguna serie");
  vale(fuente.includes("const carta = suelto ? sorteaDe(montonAbierto(ahora)) : sortea(serie);"),
    "y entonces sortea del monton de todas las abiertas, no de la elegida");
  vale(fuente.includes("function montonAbierto(ahora)") &&
    fuente.includes("const vivas = SERIES.filter((s) => ahora >= s.abre).map((s) => s.id);"),
    "ese monton son SOLO las series ya abiertas, no el catalogo entero");
  vale(fuente.includes("const serieFila = suelto ? carta.serie : serie;") &&
    fuente.includes(".bind(usuario.id, ranura, carta.num, ahora, serieFila)"),
    "y la fila apunta la serie de la carta, que es lo unico cierto en un suelto");

  // El orden no se puede tocar: decidir de que monton sale solo MIRA lo que le
  // queda, pero gastarlo tiene que seguir despues del INSERT, que es lo que de
  // verdad decide si el sobre se abrio. Juntarlos gastaria un regalo en una
  // peticion repetida que luego choca y no reparte carta.
  const decide = fuente.indexOf("const suelto = eraRegalo || eraDuelo;");
  const mete = fuente.indexOf("INSERT INTO sobres (usuario, ranura, carta, abierto, serie)");
  const gasta = fuente.indexOf("UPDATE usuarios SET regalo_abierto = regalo_abierto + 1");
  vale(decide > -1 && mete > decide && gasta > mete,
    "se decide antes de repartir, pero no se gasta hasta despues del INSERT");

  // Y la pantalla: sin botones en esos sobres. Y tampoco cuando no hay sobre
  // que abrir —Rick: "cuando no hay sobre para abrir no deben salir los botones
  // de seleccionar el tipo de sobre"—, que ahi no eligen nada: solo ensenan uno
  // que todavia no existe.
  vale(pagina.includes("pintaSeries(esRegalo || esDuelo || (SESION.listos || 0) < 1);") &&
    !/pintaSeries\(\)/.test(pagina),
    "la pagina le dice a pintaSeries si hay algo que elegir, siempre");
  vale(/function pintaSeries\(sinElegir\)\{[\s\S]{0,1200}?if\(sinElegir\)\{[\s\S]{0,120}?caja\.hidden = true;/.test(pagina),
    "y esconde los botones antes de mirar cuantas series hay");
  vale(pagina.includes('nom.textContent = "Todas las series"'),
    "la cara del sobre no miente: dice que van todas, no una");

  // --- y se acuerda de cual abriste la ultima vez ---
  // Rick: "que la aplicacion recuerde de cual fue el ultimo tipo de sobre que
  // abriste, para que el siguiente en abrir este seleccionado por default".
  // Empezaba en la base SIEMPRE, asi que quien solo abria Expansion tenia que
  // tocar el boton cada cuatro horas, y el dia que se le olvidara abria de la
  // serie que no queria y eso no se deshace.
  vale(/serieElegida = s\.id;\s*guardaSerie\(s\.id\);/.test(pagina),
    "al elegir serie se guarda la elegida");
  vale(pagina.includes("var serieLeida = false;") &&
    /if\(!serieLeida\)\{\s*serieLeida = true;/.test(pagina),
    "y lo guardado se lee una sola vez, que si no cada repintado desharia el cambio");
  // El orden importa: sembrar DESPUES de la comprobacion dejaria elegida una
  // serie que ya no esta en la lista, y el sobre saldria con el color de una
  // serie que el servidor no va a repartir.
  vale(pagina.indexOf("if(!serieLeida){") > -1 &&
    pagina.indexOf("if(!serieLeida){") <
      pagina.indexOf("if(!lista.some(function(s){ return s.id === serieElegida; }))"),
    "se siembra antes de comprobar que esa serie sigue abierta, no despues");
  // Lo que hay en el almacen del navegador se escribe a mano en dos clics, asi
  // que la unica red de verdad es el servidor: sin esto, un valor puesto a mano
  // abriria sobres de una serie que todavia no ha salido.
  vale(fuente.includes("if (!serieAbierta(serie, ahora)) return mal("),
    "y el servidor no reparte de una serie cerrada, venga el nombre de donde venga");
  // localStorage no devuelve nulo cuando no se puede usar: REVIENTA. En el
  // Safari de incognito peta al leer y al escribir, y aqui eso tiraria el
  // repintado entero del sobre. Cada uso va dentro de su try.
  const almacen = (pagina.match(/localStorage\./g) || []).length;
  // Vale cualquier forma de meterlo en el try, no solo pegado a la llave: el
  // de la cabecera, el que pone el tema antes de pintar, va dentro de un if.
  // Lo que se vigila es que ninguno quede a la intemperie.
  const almacenGuardado =
    (pagina.match(/try\{ (?:return |if\()?localStorage\./g) || []).length;
  vale(almacen > 0 && almacen === almacenGuardado,
    "y cada uso del almacen del navegador va dentro de un try (" +
    almacenGuardado + " de " + almacen + ")");
  // La llave lleva el id dentro. Sin eso, dos cuentas en el mismo telefono se
  // pisarian la eleccion; y sin id —antes de entrar— no se guarda nada.
  vale(pagina.includes('return id ? "rickstar.serie." + id : "";') &&
    /function llaveSerie\(\)\{\s*var id = \(SESION\.yo && SESION\.yo\.id\) \|\| 0;/.test(pagina),
    "la llave del recuerdo lleva el id, para que no se mezclen dos cuentas");
  vale(/function serieGuardada\(\)\{\s*var k = llaveSerie\(\);\s*if\(!k\) return "";/.test(pagina) &&
    /function guardaSerie\(id\)\{\s*var k = llaveSerie\(\);\s*if\(!k\) return;/.test(pagina),
    "y sin id no se guarda ni se lee nada");

  // El monton pegado no puede ser un atajo a las de cinco estrellas: si alguien
  // mueve una rareza y lo vuelve mas barato que un sobre normal, salta aqui.
  const pesoTodo = cat.reduce((a, c) => a + pesoDe(c), 0);
  const cincoTodo = cat.filter((c) => c.rareza === 5).reduce((a, c) => a + pesoDe(c), 0) / pesoTodo;
  vale(Math.abs(cincoTodo - saleEn("base", 5)) * 100 < 0.6 &&
    Math.abs(cincoTodo - saleEn("exp1", 5)) * 100 < 0.6,
    "una de cinco cuesta casi igual en un suelto que en cualquier sobre (" +
    (cincoTodo * 100).toFixed(2) + "%)");
}

// --- las ventanas solo se cierran con su boton ---
{
  // Tocar fuera cerraba las cuatro (coleccion, reglas, intercambiar y la capa
  // de compartir), y en el telefono eso es un accidente constante: el panel
  // ocupa casi toda la pantalla, el dedo roza el borde y pierdes donde
  // estabas. Lo que se guarda aqui es que no vuelva a colarse un listener de
  // click sobre la capa.
  vale(!/capa\.addEventListener\("click"/.test(pagina),
    "ninguna ventana se cierra tocando fuera");
  // Y se salen con VOLVER, no con CERRAR. Decia CERRAR, y en un telefono eso
  // se entiende como cerrar la aplicacion: no cierra nada, te devuelve al
  // inicio. Lo conto Rick el 30 dic 2026.
  //
  // Lo que NO cambia es lo que si cierra algo: CERRAR SESION, que te saca, y
  // CERRAR LA SALA de la loteria, que la cierra para todos los que estan
  // dentro. Si algun dia esos dos acaban diciendo VOLVER, esto salta.
  const vuelven = (pagina.match(/-cerrar" type="button">VOLVER<\/button>/g) || []).length;
  vale(vuelven === 8, "y se salen con VOLVER, que es lo que hacen (" + vuelven + ")");
  vale(!/-cerrar" type="button">CERRAR</.test(pagina),
    "ninguna dice ya CERRAR, que sonaba a cerrar la aplicacion");
  vale(pagina.includes('id="salir-si" type="button">CERRAR SESION<'),
    "pero cerrar la sesion si cierra algo, y lo sigue diciendo");
  vale(pagina.includes('"CERRAR LA SALA"'),
    "y cerrar la sala de la loteria tambien");
  // Ocho: reglas, compartir, intercambiar, elegir carta, duelo, perfil, amigos
  // y la loteria. La coleccion tuvo ventana propia hasta que se metio dentro
  // del perfil. El numero cambia cuando se añade o se quita un panel, y esa
  // es la gracia: obliga a mirar si el nuevo tambien se cerraba tocando fuera,
  // que es el accidente que esto vino a cortar.
  const avisos = (pagina.match(/Tocar fuera no cierra: solo el boton/g) || []).length;
  vale(avisos === 8, "y las ocho lo dicen donde estaba el cierre (" + avisos + ")");
  // Escape si sigue valiendo: no se pulsa sin querer, y en el telefono ni
  // existe, que es donde estaba el problema.
  // DOS de burbuja, no cuatro. Uno se fue con la ventana de la coleccion, que
  // ahora vive dentro del perfil. El otro era el de la capa de compartir, que
  // pasa a ser de captura y se cuenta aparte, justo debajo.
  const escapes = (pagina.match(/ev\.key === "Escape"\) capa\.hidden = true/g) || []).length;
  vale(escapes === 3, "pero la tecla Escape las sigue cerrando (" + escapes + ")");

  // LA CAPA DE COMPARTIR VA POR ENCIMA DEL PERFIL. Estuvo en 50 mientras
  // COMPARTIR vivia en la coleccion, que tambien era un .col de 50: empatados,
  // ganaba la capa por ir despues en el html. Al mudar el boton al perfil, que
  // va en 55, la imagen se abria DETRAS y solo aparecia al CERRAR el perfil.
  // Lo conto Rick el 23 dic, y es la clase de fallo que no se ve leyendo el
  // diff: las dos reglas estan a seiscientas lineas una de otra.
  const zCapa = Number((pagina.match(/\.capa\{[^}]*z-index:(\d+)/) || [])[1]);
  const zPerf = Number((pagina.match(/#perf\{z-index:(\d+)\}/) || [])[1]);
  vale(zCapa > zPerf, "la imagen para compartir se abre por encima del perfil (" + zCapa + " > " + zPerf + ")");
  // Y por debajo de la portada y de la pantalla de carga, que mandan sobre todo.
  vale(/\.entra\{[^}]*z-index:60/.test(pagina) && zCapa < 60,
    "pero por debajo de la portada");
  // Con la imagen arriba, Escape cierra la imagen y nada mas: los paneles de
  // debajo escuchan la misma tecla y cerraban tambien el perfil, asi que al
  // quitar la imagen aparecias en la portada en vez de donde estabas.
  vale(/ev\.key !== "Escape" \|\| capa\.hidden\) return;[\s\S]{0,120}stopImmediatePropagation/.test(pagina),
    "y Escape sobre ella no cierra lo que hay debajo");
  vale(/stopImmediatePropagation\(\);[\s\S]{0,160}\}, true\);/.test(pagina),
    "que para eso escucha en captura, antes que los demas");
  // La cuarta, la de intercambiar, cierra por capas y por eso no cabe en una
  // linea. Con la ventana de elegir encima, Escape tiene que cerrar solo esa;
  // y con la pregunta de aceptar delante, no tiene que cerrar nada mas que
  // ella, que de eso se encarga su propio manejador. Antes bastaba un Escape
  // sobre la pregunta para llevarse el panel entero por delante.
  vale(pagina.includes("if(tSeg && !tSeg.hidden) return;") &&
    pagina.includes("if(elige && !elige.hidden){ cierraElector(); return; }"),
    "y la de intercambiar cierra de arriba abajo, una capa cada vez");
}

// --- la hoja de la coleccion ---
{
  // Una imagen con el set entero para compartir: lo que tienes, lo que te
  // falta, la rareza de cada una y cuantas copias llevas de ella.
  vale(pagina.includes('id="col-share"'), "la coleccion tiene su boton de compartir");
  vale(pagina.includes('comparteLienzo(C, "mi-coleccion.png"'),
    "y genera su propia imagen, con su nombre de archivo");
  vale(pagina.includes(".col-bots{display:flex;gap:9px;margin-left:auto}"),
    "y sus dos botones bajan juntos y a la derecha en un telefono");

  // Lo que pidio Rick que dijera de cada carta.
  vale(pagina.includes("fila(gr.r, MARGEN, y + 6, 1.9"),
    "cada grupo de la hoja lleva sus estrellas dibujadas");
  vale(pagina.includes('var t = "x" + n;') && pagina.includes('pon("FALTA"'),
    "y cada carta dice cuantas llevas, o que te falta");
  // El pie ya no lleva la direccion escrita, lleva el logo. El respaldo no
  // sobra: si el logo no carga, un pie en blanco deja la imagen sin decir
  // de donde sale, que es justo para lo que esta ese pie.
  vale(pagina.includes('im.src = "/logo.gif";') && pagina.includes("c.drawImage(logo,"),
    "el pie de la hoja lleva el logo de JRHM");
  vale(pagina.includes('centra("JRHM.STUDIO", y, 12'),
    "y si no carga queda el nombre escrito");
  vale(!pagina.includes("JRHM.STUDIO/CUMPLE"),
    "y la direccion escrita ya no esta");
  // Las tuyas con su ilustracion; las que faltan, nunca. Es la misma regla
  // que sigue la rejilla, y lo unico que impide que la hoja se baje las 31
  // (veintiun megas) y que el arte salga del servidor antes de tocarte.
  vale(pagina.includes("cargaArtes(Object.keys(tengo))"),
    "la hoja solo pide el arte de las que tienes");
  vale(pagina.includes("if(n && art){"),
    "y solo dibuja ilustracion donde hay carta tuya");
  vale(pagina.includes("async function hoja(){"),
    "y espera a que esten decodificadas antes de dibujarlas");

  // Lo comun con la carta suelta vive fuera de las dos. Esto es lo unico
  // que impide que cada una acabe con su copia de la misma fontaneria: el
  // lienzo a blob, la hoja del telefono, la capa de respaldo y la estrella.
  vale(/^var comparteLienzo = null;$/m.test(pagina) && /^function esperaPix\(\)\{$/m.test(pagina),
    "el camino de lienzo a imagen compartida esta fuera de las dos");
  const estrellas = (pagina.match(/function estrella\(c, x, y, s\)\{/g) || []).length;
  vale(estrellas === 1, "y la estrella del lienzo se dibuja en un solo sitio (" + estrellas + ")");
  // CERRAR LA HOJA DE COMPARTIR NO ES UN FALLO. navigator.share rechaza la
  // promesa tanto si algo sale mal como si la persona la cierra a proposito, y
  // las dos cosas caian en el mismo catch: cerrabas la hoja y se te abria
  // detras la capa con la imagen, asi que el mismo paso salia dos veces. La que
  // avisa de que fue aposta es AbortError.
  vale(/if\(e && e\.name === "AbortError"\) return;/.test(pagina),
    "cerrar la hoja de compartir no abre ademas la capa de respaldo");
  // Pero la capa sigue ahi para cuando de verdad fallo, y para el ordenador,
  // que no tiene hoja ninguna.
  vale(/\.catch\(function\(e\)\{[\s\S]{0,140}abrir\(blob, archivo\);/.test(pagina) &&
    /\} else abrir\(blob, archivo\);/.test(pagina),
    "y si falla de verdad, o no hay hoja, la capa sigue saliendo");

  const shares = (pagina.match(/navigator\.share\(/g) || []).length;
  vale(shares === 1, "igual que la hoja de compartir del telefono (" + shares + ")");
  vale(pagina.includes('comparteLienzo(dibuja(), "carta-de-rick.png"'),
    "y la carta suelta tira del mismo camino");

  // La pantalla contesta las dos preguntas: quien tiene la que buscas, y si
  // al que elegiste le falta la que le vas a dar. La segunda sale de las
  // cartas de esa persona en concreto, no de una lista general.
  vale(pagina.includes("var suyas = elegido ? suyasDe(elegido) : {};") &&
    pagina.includes('suyas[leDoy] ? "YA LA TIENE" : "LE FALTA"'),
    "incluido el aviso de si ya la tiene");
  // La regla de las repetidas se quito a peticion de Rick: basta con tener la
  // carta, en los dos lados. Eso deja dar tu unica copia y quedarte en 30 de
  // 31, asi que lo unico que se interpone es el rotulo de la lista. Si alguna
  // vez desaparece ese rotulo, esto salta.
  vale(!pagina.includes("var minimo =") && !fuente.includes("const minimo ="),
    "ya no hay minimo de copias por ningun lado");
  vale(fuente.includes("if (mias.n < 1) return mal("),
    "al servidor le basta con que la tengas");
  vale(pagina.includes("mias[n] === 1") && pagina.includes("TU UNICA"),
    "y la lista marca cual es tu unica copia antes de que la des");

  // Las estrellas suben cinco tambien aqui: sin esto el historial contaria un
  // cambio de dos doradas de seis como si fueran dos de una estrella. Ahora
  // se suben en un solo sitio: el otro estaba en el rotulo de los
  // desplegables, que se fueron con ellos.
  vale(pagina.includes("    if(oro) n += 5;"),
    "las STRICKES se enseñan con sus estrellas tambien en el intercambio");
  vale(pagina.includes("var oro = !!t.gold;"), "y el historial sabe de que version fue cada trueque");

  // Y los textos que decian lo contrario.
  vale(!pagina.includes("No se intercambian.") &&
    pagina.includes('nota.textContent = "Solo se cambian por otra STRICKE.";'),
    "la pestaña ya no dice que no se intercambian");
  vale(/solo se cambia por otra STRICKE\.<\/dd>/.test(pagina),
    "y el FAQ tampoco");
}

// --- la columna que lo guarda ---
{
  let mig = "";
  try { mig = readFileSync(join(RAIZ, "migraciones/2026-12-17-trueque-gold.sql"), "utf8"); } catch {}
  vale(/ALTER TABLE trueques ADD COLUMN gold INTEGER NOT NULL DEFAULT 0/.test(mig),
    "existe la migracion que añade la version al trueque");
  let esq = "";
  try { esq = readFileSync(join(RAIZ, "schema.sql"), "utf8"); } catch {}
  vale(/gold\s+INTEGER NOT NULL DEFAULT 0/.test(esq),
    "y el esquema la lleva, para una base nueva");
  // Un trueque guarda UNA bandera para las dos cartas. Es lo que hace
  // imposible uno mezclado: no hay donde escribirlo.
  vale(fuente.includes("INSERT INTO trueques (de, para, ofrece, pide, estado, creado, gold)"),
    "y el trueque se guarda con ella");
}

  // Los dos pulsadores miden lo mismo, y tiene que seguir siendo asi cuando
  // GOLD gana la cuenta al sacar la primera dorada.
  vale(/\.col-tabs\{display:inline-grid[^}]*justify-self:start\}/s.test(pagina),
    "CARTAS y GOLD miden lo mismo");

    // --- el icono de la pantalla de inicio y el boton de actualizar ---
    {
      vale(pagina.includes('<link rel="apple-touch-icon" href="/icono-180.png">'),
        "declara el icono de la pantalla de inicio");
      vale(pagina.includes('<link rel="manifest" href="/tcg/app.webmanifest">'),
        "y el manifest");

      let man = null;
      try { man = JSON.parse(readFileSync(join(RAIZ, "public/tcg/app.webmanifest"), "utf8")); } catch {}
      vale(man !== null, "el manifest es JSON valido");

      // Que los ficheros esten de verdad y sean PNG: un icono declarado y que
      // no existe no da error en ningun sitio, simplemente no sale, y eso no se
      // ve hasta que alguien añade la pagina a su telefono.
      const pngs = ["public/icono-180.png"].concat(man ? man.icons.map((i) => "public" + i.src) : []);
      for (const f of pngs) {
        let cabecera = null;
        try { cabecera = readFileSync(join(RAIZ, f)).subarray(1, 4).toString(); } catch {}
        vale(cabecera === "PNG", "existe y es PNG de verdad: " + f);
      }

      // Modo aplicacion: al tocar el icono abre sin barra del navegador. Eso
      // quita tambien su boton de recargar, y por eso el boton ACTUALIZAR de la
      // botonera deja de ser una comodidad y pasa a ser la unica salida si algo
      // se queda viejo. Las dos cosas van juntas: si alguien quita el boton,
      // esta guarda no se entera, pero la de mas abajo si.
      vale(man !== null && man.display === "standalone", "abre en modo aplicacion");
      vale(pagina.includes('<meta name="apple-mobile-web-app-capable" content="yes">') &&
        pagina.includes('<meta name="mobile-web-app-capable" content="yes">'),
        "y tambien en iOS, que para esto no mira el manifest");
      // Lo que el modo aplicacion cambia de verdad en el dibujo: el inset de
      // arriba deja de ser 0 y la barra crece de unos 28px a unos 81. Un
      // degradado en porcentaje dentro de la barra se acaba entonces antes que
      // el texto (65% de 81 son 53, y el rotulo va de 59 a 72) y el rotulo sale
      // difuminado, con el fondo atravesandolo. Por eso la barra es solida y el
      // desvanecido va aparte, con alto fijo.
      vale(/\.barra\{[^}]*background:var\(--bg\);/.test(pagina),
        "la barra de arriba es solida entera");
      vale(!/\.barra\{[^}]*linear-gradient/.test(pagina),
        "sin degradado por dentro, que en modo app se come el rotulo");
      vale(/\.barra::after\{[^}]*height:14px/.test(pagina),
        "y el desvanecido cuelga debajo con alto fijo");
      // iOS tampoco usa el short_name: se lo pone por su cuenta con esta meta.
      // Si cambia uno y no el otro, el icono sale con un nombre en el iPhone y
      // con otro en Android, y eso no lo ve nadie hasta tenerlo delante.
      {
        const m = pagina.match(/<meta name="apple-mobile-web-app-title" content="([^"]*)">/);
        vale(m !== null && man !== null && m[1] === man.short_name,
          "el nombre bajo el icono es el mismo en iOS y en el manifest (" +
            (m ? m[1] : "falta") + ")");
      }
      vale(man !== null && man.scope === "/tcg/" && man.start_url === "/tcg/",
        "y se queda dentro de /tcg/");
    }

    // --- la mudanza de /cumple/ a /tcg/ ---
    // El juego vivio en /cumple/ hasta el 24 de diciembre de 2026. Lo que se
    // vigila aqui no es que la carpeta se llame distinto, es que NADIE se
    // quede fuera por el cambio: las ligas que ya salieron por correo y los
    // iconos que la gente se puso en la pantalla de inicio apuntan a la
    // direccion vieja y son lo unico que tienen para entrar.
    {
      // En la pagina no puede quedar ninguna direccion vieja. Se descuenta
      // /api/cumple/, que NO se mudo, y el comentario del barrido, que habla
      // de la mudanza precisamente.
      const sueltas = (pagina.match(/\/cumple\//g) || []).length
        - (pagina.match(/\/api\/cumple\//g) || []).length
        - (pagina.match(/mudanza de \/cumple\/ a \/tcg\//g) || []).length
        - (pagina.match(/indexOf\("\/cumple\/"\)/g) || []).length;
      vale(sueltas === 0, "en la pagina no queda ninguna direccion de /cumple/" +
        (sueltas ? ", y quedan " + sueltas : ""));

      // Se lee aqui y no se usa la de mas abajo: aquella vive dentro de
      // otro bloque y todavia no existe a esta altura.
      const obrero = readFileSync(join(RAIZ, "src/worker.js"), "utf8").split("\r\n").join("\n");

      // El worker tiene que redirigir, y tiene que conservar lo que venga
      // detras. Si se perdiera la consulta, alguien que abra su liga del
      // correo —que es /cumple/?e=TOKEN— llegaria a /tcg/ sin token y se
      // quedaria fuera con la unica llave que tiene.
      vale(/pathname === '\/cumple' \|\| pathname\.startsWith\('\/cumple\/'\)/.test(obrero),
        "el worker reconoce la direccion vieja, con barra y sin ella");
      vale(obrero.includes("destino.pathname = '/tcg' + pathname.slice('/cumple'.length)"),
        "y la traduce conservando lo que venga detras");
      vale(/new URL\(request\.url\)[\s\S]{0,200}?Response\.redirect\(destino\.toString\(\), 301\)/.test(obrero),
        "con la consulta intacta, que es la que lleva el ?e= de la liga");

      // La API se queda donde estaba, y eso es deliberado: moverla es lo
      // unico que podria tirar a alguien con una pestaña vieja abierta.
      vale(obrero.includes("pathname.startsWith('/api/cumple/')"),
        "y la API no se mudo");

      // La cache del navegador va por ruta. Sin mover estas dos reglas, las
      // ilustraciones y el audio se quedan sin regla y vuelven a pedirse en
      // cada visita.
      let cabeceras = "";
      try { cabeceras = readFileSync(join(RAIZ, "public/_headers"), "utf8"); } catch {}
      vale(cabeceras.includes("/tcg/img/*") && cabeceras.includes("/tcg/audio/*"),
        "las ilustraciones y el audio siguen teniendo su regla de cache");
      vale(!cabeceras.includes("/cumple/"),
        "y no quedan reglas apuntando a la carpeta vieja");

      // El service worker viejo sigue registrado en el navegador de quien ya
      // entro, con su suscripcion viva. Sin barrerlo, quien tuviera los
      // avisos puestos los recibiria DOS VECES. Y tiene que barrerse ANTES
      // de registrar el nuevo, que si no se cruzan.
      const barrido = pagina.indexOf("navigator.serviceWorker.getRegistrations()");
      const alta = pagina.indexOf('navigator.serviceWorker.register("/tcg/sw.js"');
      vale(barrido > 0 && alta > 0 && barrido < alta,
        "se barre el service worker viejo antes de registrar el nuevo");
      vale(/getRegistrations\(\)[\s\S]{0,600}?avisos-fuera/.test(pagina),
        "y se le avisa al servidor para que no siga mandando a la vieja");

      // El correo que lleva la liga hablaba de la fiesta del 23 en presente,
      // y se sigue mandando hoy a quien pida entrar. Se mira SOLO el cuerpo
      // de correoSobre: por el archivo hay comentarios que nombran el evento
      // para explicar de donde salen el kit y las ranuras, y esos son
      // historia correcta, no texto que lea nadie.
      {
        const i = fuente.indexOf("function correoSobre(");
        const f = fuente.indexOf("async function entrar(", i);
        const correo = i >= 0 && f > i ? fuente.slice(i, f) : "";
        vale(correo.length > 0 && !/semana del evento|dia del evento/.test(correo),
          "el correo de la liga ya no habla de la fiesta");
        vale(!/cumple de Rick/.test(correo),
          "ni su asunto");
        vale(/cada cuatro horas/.test(correo),
          "y sigue diciendo cada cuanto cae un sobre");
      }
    }
    {
      vale(pagina.includes('id="refresca"'), "hay un boton para forzar la actualizacion");
      vale(pagina.includes('location.replace(location.pathname + "?r=" + Date.now());'),
        "que recarga por una direccion nueva, no con location.reload()");
      // Lo que de verdad importa: la direccion se deja limpia. Arrastrar el
      // ?para= de una liga de trueque volveria a dispararlo al actualizar.
      vale(!pagina.includes("location.replace(location.href"),
        "y sin arrastrar el ?para= de una liga de trueque");
    }
// Diez estrellas no caben igual que cinco: a 8px ocupan 108 de los 126 de
// hueco y el contador de copias quedaba pegado. Se encogen un punto.
vale(pagina.includes(".mini-c.es-gold .mini-e svg{height:7px}"),
  "las estrellas de las gold se encogen para que quepan las diez");

  // La ilustracion de una gold: lineas doradas, un punto de saturacion y un
  // halo hacia dentro. Lo importante de este bloque es la ultima guarda.
  {
    const lineas = pagina.match(/\.mini-c\.es-gold \.mini-v::after\{[^}]*\}/s);
    vale(!!lineas && !/rgba\(0, ?0, ?0/.test(lineas[0]),
      "las lineas de barrido de una gold ya no son negras");
    vale(pagina.includes("filter:saturate(1.12) contrast(1.06)}"),
      "la ilustracion sube un punto de saturacion y contraste");
    vale(pagina.includes(".mini-c.es-gold .mini-v::before{box-shadow:inset") &&
      pagina.includes(".frente.es-gold .ventana::after{"),
      "y el dorado del marco se derrama hacia dentro, en las dos rejillas");
    // Esta es la que de verdad importa, y es una decision de diseño, no un
    // detalle: la ilustracion NO se tiñe. Son 31 retratos y el color es lo
    // que los distingue; dorarlos los vuelve 31 variaciones del mismo marron.
    // Si algun dia alguien mete un sepia o un hue-rotate "para que luzcan",
    // que se entere aqui y no en la fiesta.
    const reglasOro = pagina.match(/[^{}\n]*es-gold[^{]*\{[^}]*\}/g) || [];
    const tiñe = reglasOro.filter((x) => /sepia|hue-rotate|grayscale|invert/i.test(x));
    vale(tiñe.length === 0,
      "y la ilustracion no se tiñe: el efecto va sobre el cristal, no sobre la cara");
  }
// La rejilla NO las sube, y es a proposito por dos razones: es el catalogo de
// las 31 ordenado por rareza, y diez estrellas de 8px miden 108px en una
// celda que en un movil tiene unos 90. Si algun dia se quieren ahi, hay que
// encogerlas y repensar el orden.
{
  // Ojo al ancla: hay DOS funciones pinta() en la pagina, esta y la del
  // panel de intercambio, y la del intercambio va antes. Anclar en
  // "function pinta(){" cogia la otra, y la rebanada se tragaba medio
  // fichero, las cajitas del apartado incluidas, que esas si suman cinco.
  // Se ancla en la linea que solo existe en la rejilla.
  const i = pagina.indexOf('rejilla.innerHTML = "";');
  const fin = pagina.indexOf("rejilla.appendChild", i);
  const cuerpo = i >= 0 && fin > i ? pagina.slice(i, fin) : "";
  vale(cuerpo.length > 0 && !/rareza\s*\+\s*5/.test(cuerpo),
    "la rejilla de las 31 se queda con la rareza de siempre");
  // El motivo es el orden, no el sitio: la rejilla es el catalogo y esta
  // ordenada por la rareza de verdad. (Caben de sobra: la celda mide 140px
  // como minimo y diez estrellas de 8px ocupan 108.)
}
// El sorteo tiene que mirar la rareza de la carta que acaba de salir.
vale(fuente.includes("const gold = esGold(carta.rareza);"),
  "la tirada de gold va por la rareza de esa carta");

vale(new Set(cat.map((c) => c.num)).size === cat.length, "no hay números repetidos");

// La numeración va corrida del 001 al 031 y de menos estrellas a más, con RICK
// de 001. Se vigila aquí porque el número dejó de ser una etiqueta suelta: ahora
// es la posición en ese orden, y además está guardado en la base (sobres.carta,
// cartas.num, trueques.ofrece y trueques.pide). Meter una carta en medio
// renumera a las de atrás y deja apuntando mal a todo lo que la gente ya tiene,
// así que una carta nueva pide migrar la base, no solo tocar el catálogo.
vale(cat.map((c) => c.num).join() === cat.map((_, i) => String(i + 1).padStart(3, "0")).join(),
  "los números van corridos del 001 al " + cat[cat.length - 1].num);

// El orden por estrellas ya NO vale de punta a punta, y no es un descuido. El
// numero es la POSICION y esta guardado en la base —sobres.carta, cartas.num,
// trueques.ofrece, trueques.pide—, asi que todo lo que se publica solo puede ir
// DETRAS: colocarlo por rareza renumeraria lo de atras y dejaria apuntando mal
// lo que la gente ya tiene. Por eso la escalera de estrellas se reinicia dos
// veces: en la 032, cuando salio la Expansion, y en la 049, cuando Rick le
// añadio siete cartas a una Expansion que ya llevaba cinco dias abierta.
//
// Asi que la escalera no es una por serie, es una por TANDA: cada publicacion
// abre la suya, y DENTRO de ella si tiene que ir de menos estrellas a mas. Las
// tandas se escriben aqui a mano a proposito. Es la unica guarda de este
// archivo que hay que venir a tocar para publicar cartas, y eso es lo que se
// busca: que meter una carta en mitad de una tanda vieja —lo unico que de
// verdad rompe la base— no se pueda hacer sin pasar por aqui.
const TANDAS = [
  ["base", "031"],   // la Serie 31, con la que arranco todo
  ["exp1", "048"],   // la Expansion 1, abierta el 24 de diciembre de 2026
  ["exp1", "055"],   // siete mas para la Expansion, 29 de diciembre de 2026
];

// Y las cartas a las que Rick les cambio las estrellas DESPUES de publicarlas.
// El nombre y la rareza los puede tocar el solo desde GitHub; el numero no se
// mueve nunca, asi que una carta retocada se queda donde estaba aunque su
// rareza ya no encaje en la escalera de su tanda. Paso el 29 de diciembre de
// 2026: la 047 y la 048 bajaron de cinco estrellas a cuatro para que la
// Expansion dejara de repartir de cinco al doble, y ahi siguen, detras de la
// 046, que es de cinco.
//
// Van escritas para que la escalera pueda seguir vigilando a las demas. Lo que
// NO puede es crecer sola: cada numero de esta lista es una carta que alguien
// bajo o subio a mano y a sabiendas. Si aparece uno que nadie recuerda haber
// tocado, lo que hay no es una excepcion, es una carta mal puesta.
const RETOCADAS = ["047", "048"];

{
  let desde = 0;
  for (const [serie, hasta] of TANDAS) {
    const fin = cat.findIndex((c) => c.num === hasta);
    vale(fin >= desde, "la tanda que acaba en la " + hasta + " existe y va detras de la anterior");
    const suyas = cat.slice(desde, fin + 1);
    vale(suyas.length > 0 && suyas.every((c) => c.serie === serie),
      "las " + suyas.length + " cartas que acaban en la " + hasta + " son todas de " + serie);
    const rs = suyas.filter((c) => !RETOCADAS.includes(c.num)).map((c) => c.rareza);
    vale(rs.every((r, i) => i === 0 || r >= rs[i - 1]),
      "y van de menos estrellas a mas (" + suyas.map((c) =>
        RETOCADAS.includes(c.num) ? "(" + c.rareza + ")" : c.rareza).join("") + ")");
    desde = fin + 1;
  }
  vale(desde === cat.length,
    "y entre todas las tandas no se queda ninguna carta fuera (" + desde + " de " + cat.length + ")");
  // Y que la lista de excepciones no se use para colar una carta que no existe
  // o para tapar media tanda.
  vale(RETOCADAS.every((n) => cat.some((c) => c.num === n)) && RETOCADAS.length <= 4,
    "y las " + RETOCADAS.length + " cartas retocadas a mano existen y son contadas");
}

// Y que cada serie siga ocupando un tramo seguido de numeros: si dos series se
// entrelazaran, el "detras y nunca en medio" se habria roto sin que se notara.
for (const s of JSON.parse(readFileSync(join(RAIZ, "datos/cartas.json"), "utf8")).series) {
  const suyas = cat.filter((c) => c.serie === s.id);
  const rs = suyas.map((c) => c.rareza);
  vale(suyas[0].rareza === Math.min(...rs) && suyas[suyas.length - 1].rareza === Math.max(...rs),
    "la serie " + s.id + " empieza por las mas comunes y acaba en las mas raras");
  const pos = suyas.map((c) => cat.indexOf(c));
  vale(pos.every((p, i) => i === 0 || p === pos[i - 1] + 1),
    "y sus numeros van seguidos, sin entrelazarse con los de otra serie");
}


// ---------------------------------------------------------------------------
// EL DUELO
//
// Las reglas se comprueban aqui de verdad, jugandolas, y no mirando si el
// texto esta escrito. Una rueda de tres se rompe sola en cuanto alguien mueve
// un elemento de sitio, y entonces hay uno que gana a todos.
{
  const GANA_A = { PLANTA: "AGUA", AGUA: "FUEGO", FUEGO: "PLANTA" };
  const ELS = Object.keys(GANA_A);
  const porNum = new Map(cat.map((c) => [c.num, c]));
  const esq = readFileSync(join(RAIZ, "schema.sql"), "utf8");

  vale(cat.every((c) => ELS.indexOf(c.elemento) >= 0),
    "las " + cat.length + " cartas tienen uno de los tres elementos");

  // La rueda cierra y nadie gana a dos. Si alguien tocara GANA_A para que
  // PLANTA ganara a los otros dos, esto salta.
  vale(ELS.every((e) => GANA_A[e] !== e), "ningun elemento se gana a si mismo");
  vale(new Set(ELS.map((e) => GANA_A[e])).size === 3, "y cada uno pierde contra uno solo");
  vale(GANA_A[GANA_A[GANA_A.PLANTA]] === "PLANTA", "la rueda cierra en tres");

  // Reparto. Si un elemento se quedara con todas las de cinco estrellas,
  // ganaria todos los desempates que importan y la rueda seria decorado.
  for (const e of ELS) {
    const suyas = cat.filter((c) => c.elemento === e);
    vale(suyas.length >= 8, e + " tiene suficientes cartas (" + suyas.length + ")");
    vale(new Set(suyas.map((c) => c.rareza)).size >= 4,
      e + " tiene cartas de rarezas variadas");
    vale(suyas.some((c) => c.rareza === 5), e + " tiene al menos una de cinco estrellas");
  }
  // Y repartidas parejas. Ahora que la mano sale a ciegas de la coleccion, un
  // elemento con bastantes menos cartas sale menos en las manos de todos, y
  // el que le gana se vuelve el bueno sin que nadie lo haya decidido.
  // Como mucho una de diferencia: hoy van 18 / 18 / 19.
  const cuantas = ELS.map((e) => cat.filter((c) => c.elemento === e).length);
  vale(Math.max(...cuantas) - Math.min(...cuantas) <= 1,
    "y los tres elementos van parejos en numero (" + cuantas.join(" / ") + ")");

  // Quien gana la ronda, jugada de verdad.
  const ganaRonda = (a, b) => {
    const ca = porNum.get(a), cb = porNum.get(b);
    if (ca.elemento !== cb.elemento) return GANA_A[ca.elemento] === cb.elemento ? "a" : "b";
    if (ca.rareza === cb.rareza) return null;
    return ca.rareza > cb.rareza ? "a" : "b";
  };
  const deR = (e, r) => cat.find((c) => c.elemento === e && c.rareza === r);
  const de = (e) => cat.find((c) => c.elemento === e).num;

  for (const e of ELS) {
    vale(ganaRonda(de(e), de(GANA_A[e])) === "a", e + " gana a " + GANA_A[e]);
    vale(ganaRonda(de(GANA_A[e]), de(e)) === "b", "y " + GANA_A[e] + " pierde contra " + e);
  }

  // Lo que hace que el catalogo entero siga sirviendo: una de una estrella
  // gana a una de cinco si el elemento acompaña. Sin esto el duelo seria
  // "quien abrio mas sobres" y media coleccion no se sacaria de la mano.
  {
    const flojaGana = ELS.map((e) => {
      const pierde = GANA_A[e];
      const uno = cat.find((c) => c.elemento === e && c.rareza === Math.min(...cat.filter((x) => x.elemento === e).map((x) => x.rareza)));
      const cinco = cat.find((c) => c.elemento === pierde && c.rareza === 5);
      return uno && cinco ? ganaRonda(uno.num, cinco.num) === "a" : false;
    });
    vale(flojaGana.every(Boolean), "la carta mas floja gana a una de cinco si el elemento acompaña");
  }

  // Mismo elemento: manda la rareza, y empatan las iguales.
  const dosDe = ELS.map((e) => cat.filter((c) => c.elemento === e)).find((l) => new Set(l.map((c) => c.rareza)).size > 1);
  const alta = dosDe.reduce((a, b) => (b.rareza > a.rareza ? b : a));
  const baja = dosDe.reduce((a, b) => (b.rareza < a.rareza ? b : a));
  vale(ganaRonda(alta.num, baja.num) === "a", "mismo elemento: gana la de mas estrellas");
  vale(ganaRonda(baja.num, alta.num) === "b", "y pierde la de menos");
  const iguales = dosDe.filter((c) => c.rareza === alta.rareza);
  if (iguales.length > 1) vale(ganaRonda(iguales[0].num, iguales[1].num) === null,
    "mismo elemento y mismas estrellas: empate");

  // La condicion de victoria. El dos-y-uno es lo unico que no cierra, y es la
  // regla entera: tres rondas no bastan, tienen que ganarse repartidas. Sin
  // esto, el que junta seis cartas de un elemento no necesita cambiar ninguna.
  const cierra = (nums) => {
    const n = { PLANTA: 0, AGUA: 0, FUEGO: 0 };
    for (const x of nums) n[porNum.get(x).elemento]++;
    return Object.values(n).some((v) => v >= 3) || Object.values(n).every((v) => v >= 1);
  };
  const tresDe = (e) => cat.filter((c) => c.elemento === e).slice(0, 3).map((c) => c.num);
  vale(cierra(tresDe("PLANTA")), "tres del mismo elemento cierran");
  vale(cierra(ELS.map(de)), "una de cada elemento cierra");
  vale(!cierra([tresDe("PLANTA")[0], tresDe("PLANTA")[1], de("AGUA")]),
    "dos de uno y una de otro NO cierra: esa es la regla");
  vale(!cierra([de("PLANTA"), de("AGUA")]), "dos rondas no bastan");
  vale(!cierra(tresDe("PLANTA").slice(0, 2)), "ni dos del mismo");

  // ---- el servidor ----
  vale(/CREATE TABLE IF NOT EXISTS duelos/.test(esq), "la tabla duelos esta en el esquema");
  vale(/pone_reta\s+TEXT/.test(esq) && /pone_contra\s+TEXT/.test(esq),
    "con una columna por carta puesta, que es donde vive el boca abajo");
  vale(/movido\s+INTEGER NOT NULL/.test(esq),
    "y con la marca del ultimo movimiento, para que un duelo abandonado caduque");

  // ---- VS CPU ----
  //
  // La maquina es una fila de verdad en usuarios porque duelos.reta y
  // duelos.contra son claves ajenas. Se siembra desde el esquema y sin id
  // fijo, que pinchar uno moveria la secuencia de AUTOINCREMENT.
  vale(/INSERT INTO usuarios \(correo, nombre, alta, creado\)[\s\S]{0,160}maquina@jrhm\.local/.test(esq),
    "la maquina se siembra desde el esquema");
  vale(/WHERE NOT EXISTS \(SELECT 1 FROM usuarios WHERE correo = 'maquina@jrhm\.local'\)/.test(esq),
    "y sin duplicarse si el esquema se vuelve a correr");
  vale(!/VALUES \(\d+, *'maquina@jrhm\.local'/.test(esq),
    "sin id pinchado a mano, que moveria la secuencia de los invitados");

  // No tiene cartas sembradas, y no hace falta: juega con la coleccion del
  // rival, y el catalogo le queda de respaldo para cuando no hay rival a
  // quien copiar.
  vale(!/INSERT INTO cartas[\s\S]{0,200}maquina/.test(esq),
    "no se le siembran cartas: las saca del catalogo");
  // SU MANO SALE DEL CATALOGO, PERO SOLO DE LO ABIERTO. Esto es lo que mas
  // caro ha salido de todo el modo batalla, asi que va con nombre y apellidos:
  //
  // El catalogo que recibe el navegador trae nada mas las series abiertas. Si
  // la maquina juega una carta de una serie que todavia no sale, la pantalla
  // del rival no sabe que es: la pinta como un "?" SIN ELEMENTO NI ESTRELLAS.
  // Y sin elemento no se puede contar cuanto le falta al otro para cerrar, que
  // es lo unico que se mira en una batalla. El 23 dic 2026, con la Expansion 1
  // sin abrir, 19 de las 25 batallas contra la maquina se jugaron asi; la
  // maquina gano 8 y la gente lo conto como que ganaba sin cumplir las
  // condiciones. Las cumplia: no habia forma de verlo.
  //
  // Entre personas nunca paso, y por eso tardo en salir: las cartas de una
  // persona salen de su coleccion, y de una serie cerrada no hay cartas.
  vale(/function reparteMaquina\(mano, cuantas\)/.test(fuente) &&
    /CARTAS\.filter\(\(c\) => serieAbierta\(c\.serie, ahora\)\)/.test(fuente) &&
    !/CARTAS\.map\(\(c\) => c\.num\)/.test(fuente),
    "la maquina reparte SOLO de series abiertas, nunca de una que no ha salido");
  vale(/if \(usuario === \(await idMaquina\(db\)\)\) \{/.test(fuente),
    "y reparte la reconoce");

  // PERO LO NORMAL YA NO ES EL CATALOGO: JUEGA CON TU COLECCION.
  //
  // Tenia las 55 y tu las que llevaras abiertas, y como los empates del mismo
  // elemento los gana la de mas estrellas, eso no era un rival: era una
  // coleccion entera contra la tuya. El unico modo de un jugador se jugaba
  // siempre cuesta arriba.
  vale(/const suyas = await reparte\(db, rival, mano, cuantas\);/.test(fuente),
    "la maquina reparte de la coleccion del rival");
  // Recursivo a proposito: asi no solo saca de tus cartas, las saca con TUS
  // MISMAS REGLAS (el DISTINCT, el no repetir en la mano, el relleno cuando se
  // acaban) y no hay dos repartos que puedan separarse con el tiempo.
  vale(/async function reparte\(db, usuario, mano, cuantas, rival\)/.test(fuente),
    "y lo hace llamandose a si misma, con las mismas reglas que tu");
  // El respaldo importa tanto como el reparto: sin rival a quien copiar, o si
  // al rival le borraron las cartas a media partida, una mano vacia dejaria a
  // la maquina sin carta que poner y la partida colgada para siempre.
  vale(/if \(rival === undefined \|\| rival === null \|\| rival === usuario\) \{/.test(fuente),
    "sin rival a quien copiar se cae al catalogo, que es lo que hacia antes");
  vale(/return suyas\.length \? suyas : reparteMaquina\(mano, cuantas\);/.test(fuente),
    "y tambien si el rival se quedo sin cartas, que una mano vacia cuelga la partida");
  // Y todos los sitios donde se reparte tienen que decirle quien es el rival:
  // uno que se olvide deja a la maquina sacando del catalogo otra vez, y eso
  // no se notaria mirando una partida, solo jugando muchas.
  for (const [donde, que] of [
    [/const suMano = await reparte\(db, contra, \[\], MANO, usuario\.id\);/, "al retarla"],
    [/const manoReta = await reparte\(db, d\.reta, \[\], MANO, d\.contra\);/, "al aceptar un reto (quien reta)"],
    [/const manoContra = await reparte\(db, d\.contra, \[\], MANO, d\.reta\);/, "al aceptar un reto (quien recibe)"],
    [/nuevaR\.push\(\.\.\.\(await reparte\(db, d\.reta, nuevaR, 1, d\.contra\)\)\);/, "y la carta que entra cada ronda"],
    [/nuevaC\.push\(\.\.\.\(await reparte\(db, d\.contra, nuevaC, 1, d\.reta\)\)\);/, "y la del otro lado"],
  ]) vale(donde.test(fuente), "se dice quien es el rival " + que);
  vale(!/await reparte\(db, [a-z.]+, [a-zA-Z[\]]+, (MANO|1)\)/.test(fuente),
    "y no queda ningun reparto sin rival");

  // EL ID DE LA MAQUINA SE GUARDA EN MEMORIA, Y SE SABE SOLTAR.
  //
  // Guardarlo ahorra una lectura por peticion y con la base al 78% de su tope
  // eso vale la pena. Lo que no vale es que no haya vuelta atras: si la fila
  // pasa a tener otro id —una base restaurada, un borrado— el worker manda a
  // todo el mundo a retar a un id muerto, el VS CPU contesta "Ese invitado no
  // existe" y no hay forma de arreglarlo desde fuera; solo esperar a que el
  // worker se recicle por su cuenta, y nadie sabe cuando es eso.
  vale(/function olvidaMaquina\(\) \{/.test(fuente) && /MAQ_ID = null;/.test(fuente),
    "el worker puede soltar el id que tiene guardado");
  vale(/if \(contra === \(await idMaquina\(db\)\)\) olvidaMaquina\(\);/.test(fuente),
    "y lo suelta justo cuando retar a la maquina da que no existe");
  // La lectura extra solo ocurre cuando ALGO YA FALLO: en el camino bueno la
  // fila del rival ya se habia leido, asi que esto no cuesta nada.
  vale(/const otro = await db\.prepare\(.SELECT id, nombre FROM usuarios WHERE id = \?.\)\.bind\(contra\)[\s\S]{0,80}?if \(!otro\) \{/.test(fuente),
    "y solo despues de que la lectura que ya se hacia no encuentre a nadie");
  // Y las partidas que ya estaban empezadas se curan solas. RELLENANDO, que es
  // la parte delicada: quitar sin rellenar dejaria a la maquina sin carta que
  // poner y la partida colgada esperando para siempre. Eso seria peor.
  vale(/async function manoVisible\(db, mano, rival\)/.test(fuente) &&
    /const nuevas = await reparte\(db, rival, vale, faltan\);/.test(fuente),
    "y una mano con cartas de una serie cerrada se limpia y se RELLENA");
  vale(/return vale\.concat\(nuevas\.length \? nuevas : reparteMaquina\(vale, faltan\)\);/.test(fuente),
    "rellenando de lo tuyo, y del catalogo solo si de lo tuyo no sale nada");
  vale(/const suMano = await manoVisible\(db, leeLista\(d\.mano_contra\), d\.reta\)/.test(fuente) &&
    /mano_contra = \?/.test(fuente),
    "se repasa antes de jugar, y se guarda repasada");

  // Lo que mas facil seria romper: "uno en juego a la vez" NO puede valer
  // para la maquina. Si valiera, con cincuenta invitados solo uno podria
  // estar jugando contra ella en todo el salon.
  vale(/const jugando = esMaquina/.test(fuente),
    "la maquina juega contra muchos a la vez, que si no solo uno podria");
  vale(/const suya = juegaMaquina\(suMano\)/.test(fuente),
    "pone su carta en la misma peticion, sin que nadie espere");
  // Y que decida sin mirar la carta boca abajo: si juegaMaquina recibiera
  // pone_reta, la maquina jugaria con informacion que ningun humano tiene.
  vale(!/juegaMaquina\([^)]*pone_reta/.test(fuente),
    "y sin mirar la carta que le acabas de poner boca abajo");

  vale(/estado, mano_reta, mano_contra, creado, movido\)\s*\n?\s*VALUES \(\?, \?, 'jugando'/.test(fuente),
    "la partida contra la maquina nace ya empezada, sin reto que aceptar");

  // Fuera de donde no pinta nada.
  vale(/WHERE id <> \? AND correo <> \?/.test(fuente),
    "la maquina no sale en la lista de intercambios");
  vale(/WHERE u\.correo <> \?[\s\S]{0,80}GROUP BY u\.id/.test(fuente),
    "ni en la clasificacion de victorias");
  vale(/if \(id === \(await idMaquina\(db\)\)\) return;/.test(fuente),
    "y no cobra sobres por ganar");

  // El tope de 3 al dia le vale igual que a cualquiera: partidasDeHoy no
  // sabe que es la maquina y no tiene por que saberlo.
  vale(!/esMaquina[^\n]*partidasDeHoy|partidasDeHoy[^\n]*esMaquina/.test(fuente),
    "el tope de 3 al dia le aplica como a cualquier rival");

  vale(pagina.includes('bm.className = "due-cpu"'),
    "la pantalla tiene boton de VS CPU");
  vale(pagina.includes("if(mios.maquina){"),
    "que solo sale si el servidor dice quien es la maquina");

  // Y fuera del panel de admin: ahi se cuentan invitados, y uno de mentira en
  // esa lista es un numero mal. Ya no hay envio masivo que la pudiera alcanzar.
  vale(/FROM usuarios u\s*\n\s*WHERE u\.correo <> \?\s*\n\s*ORDER BY u\.creado DESC/.test(fuente),
    "la maquina tampoco sale en el panel de admin");
  // Sin este indice el panel de admin se recorre las ligas enteras una vez
  // por invitado: era la carga mas cara del sitio, unas 9000 filas por
  // apertura con 57 invitados.
  vale(/CREATE INDEX IF NOT EXISTS ligas_correo ON ligas \(correo\);/.test(esq),
    "las ligas se buscan por correo con indice");

  // Lo que NUNCA puede salir del servidor: la carta que el rival acaba de
  // poner. Si viajara, bastaria mirar la red para ganar siempre. En misDuelos
  // solo se lee la propia, y la del otro se resume en un booleano.
  const iDuelos = fuente.indexOf("async function misDuelos(");
  const finDuelos = fuente.indexOf("\n}", iDuelos);
  const cuerpoDuelos = fuente.slice(iDuelos, finDuelos);
  vale(iDuelos > 0, "misDuelos existe");
  vale(cuerpoDuelos.includes("puse: (soyReta ? d.pone_reta : d.pone_contra) || null,"),
    "de las cartas puestas solo sale la tuya");
  vale(cuerpoDuelos.includes("puso: !!(soyReta ? d.pone_contra : d.pone_reta),"),
    "y la del rival se resume en si la puso o no, nunca en cual es");
  vale(!/puso:\s*\(soyReta\s*\?\s*d\.pone_contra/.test(cuerpoDuelos),
    "la carta del rival no sale ni por error");

  // Las STRICKES no juegan. Valen de 6 a 10 y ganarian todos los desempates
  // de su elemento sin que el otro pueda hacer nada.
  vale(fuente.includes("'SELECT DISTINCT num FROM cartas WHERE usuario = ? AND gold = 0'"),
    "las manos se reparten solo con cartas normales");
  const iGana = fuente.indexOf("function ganaRonda(");
  const finGana = fuente.indexOf("\n}", iGana);
  vale(!/\+\s*5/.test(fuente.slice(iGana, finGana)),
    "y en el duelo la rareza nunca lleva los cinco de la version dorada");

  // Poner dos veces en la misma ronda, y resolverla dos veces, los para la
  // base y no el navegador: dos telefonos llegan a la vez de verdad.
  vale(fuente.includes("AND ${col} IS NULL`"),
    "no se puede poner dos cartas en la misma ronda");
  vale(fuente.includes("AND pone_reta IS NOT NULL AND pone_contra IS NOT NULL`"),
    "y una ronda solo la resuelve quien llega segundo, aunque lleguen juntos");

  for (const r of ["duelos", "duelo", "duelo-responder", "duelo-pone"]) {
    vale(fuente.includes("ruta === '" + r + "'"), "la ruta " + r + " esta puesta");
  }
  vale(fuente.includes("retan: retan.n,") && fuente.includes("duelo: enJuego.n > 0,"),
    "y /yo dice si te retaron o si tienes un duelo a medias");

  // ---- la pantalla ----
  vale(pagina.includes('id="ver-due"') && pagina.includes('id="due"'),
    "la pagina tiene el boton y el panel del duelo");
  vale(pagina.includes("if(verDue) pintaAviso(verDue, SESION.retan, !!SESION.duelo);"),
    "el boton cuenta los retos, y avisa tambien si tienes una batalla a medias");
  vale(pagina.includes("pintaAviso(boton, mios.recibidos.length, !!mios.duelo, true);"),
    "y el propio panel lo apaga cuando ya no queda nada");
  // El sondeo solo corre con el panel abierto. Cerrado no pregunta: cincuenta
  // telefonos llamando cada dos segundos toda la noche no hacen falta.
  //
  // Y abierto va a dos ritmos: deprisa dentro de una batalla, donde esperas
  // la jugada del otro, y despacio fuera, que es donde se pasa la mayor parte
  // del tiempo. Preguntar cada dos segundos siempre era lo que mas veces
  // tocaba la base de datos de todo el sitio.
  vale(pagina.includes("reloj = setInterval(function(){ refresca(false); }, ms);") &&
    pagina.includes("function para(){ if(reloj) clearInterval(reloj); reloj = null; ritmo = 0; }"),
    "el panel pregunta solo mientras esta abierto");
  vale(pagina.includes("arranca(2000);") && pagina.includes("arranca(5000);"),
    "y a dos ritmos: deprisa en la batalla, despacio fuera");
  vale(pagina.includes("if(reloj && ritmo === ms) return;"),
    "sin reiniciar el reloj en cada pintada, que retrasaria la siguiente");
  vale(/function cierraPanel\(\)\{\s*para\(\);\s*capa\.hidden = true;/.test(pagina),
    "y deja de preguntar al cerrarlo");
  vale(pagina.includes("if(!fuerza && f === ultima) return;"),
    "y no repinta si nada cambio, que si no te arranca la carta de debajo del dedo");
  // Los nombres de la gente, siempre con textContent.
  const iDue = pagina.indexOf('var boton = document.getElementById("ver-due");');
  const finDue = pagina.indexOf("\n})();", iDue);
  const panelDue = pagina.slice(iDue, finDue);
  vale(iDue > 0, "el panel del duelo esta en la pagina");
  vale(!/innerHTML\s*=\s*[^;]*(rival|nombre)/.test(panelDue),
    "ningun nombre de invitado se escribe con innerHTML");
  vale(panelDue.includes('t.textContent = "Contra " + d.rival;'),
    "el del rival va con textContent");
  // El esquema, leido otra vez: el "esq" de mas arriba vive dentro de otro
  // bloque y no llega hasta aqui.
  const esqDue = readFileSync(join(RAIZ, "schema.sql"), "utf8");

  // ---- los simbolos de los elementos ----
  for (const [e, id] of [["PLANTA", "hoja"], ["FUEGO", "llama"], ["AGUA", "gota"]]) {
    vale(pagina.includes('<g id="' + id + '">'), "el simbolo de " + e + " esta dibujado");
  }
  // En pagina y no en panelDue: los dos ayudantes viven en global desde que
  // los usan tambien la carta entera y los huecos de la coleccion.
  vale(pagina.includes('var SIMBOLO = { PLANTA: "hoja", FUEGO: "llama", AGUA: "gota" };'),
    "y cada elemento sabe cual es el suyo");
  // El id sale de SIMBOLO y nunca del texto que llega, que esto va por innerHTML.
  vale(pagina.includes("var id = SIMBOLO[e];") &&
    pagina.includes("return id ? '<svg viewBox=\"0 0 7 7\""),
    "el id del dibujo sale de la tabla, no de lo que llegue");
  vale(panelDue.includes("b.innerHTML = dibujoEl(e);") &&
    panelDue.includes("b.appendChild(document.createTextNode(e));"),
    "la etiqueta lleva simbolo y nombre");
  vale(pagina.includes(".due-m-el b svg,.due-rueda span svg{"),
    "con su tamaño al lado de la letra");

  // ---- el marcador, alineado ----
  vale(panelDue.includes('t.style.gridRow = "1";') && panelDue.includes('e.style.gridRow = "2";'),
    "GANASTE y GANO caen en la misma fila, y sus elementos debajo");

  // ---- la carta que pierde la ronda ----
  // UNA CARTA QUE ESTE CATALOGO NO CONOCE. No deberia llegar ninguna —la
  // maquina solo juega de series abiertas— pero el catalogo del navegador trae
  // solo lo abierto, asi que si alguna vez va por detras hay que enseñar ALGO.
  // Antes el elemento salia "" y la ficha era un <b> completamente vacio: el
  // rival ganaba rondas que no aparecian por ningun lado.
  vale(/var SIN_NOMBRE = "\?"/.test(pagina) &&
    /return c \? c\.elemento : SIN_NOMBRE/.test(pagina),
    "una carta que el catalogo no conoce se marca, no se traga");
  vale(/if\(e === SIN_NOMBRE\)\{[\s\S]{0,160}return b;/.test(pagina),
    "y su ficha ocupa su sitio en el marcador, para poder contarlas");
  vale(pagina.includes(".due-m-raro{"),
    "con su propio estilo, sin color de elemento: no se sabe cual es");

  vale(pagina.includes(".due-pierde{filter:grayscale(1)"),
    "la carta que pierde la ronda se va a gris");
  // Por texto y no por regex: escribir la expresion aqui obliga a escapar los
  // parentesis y el punto, y escaparlos mal da cero coincidencias sin quejarse.
  vale(panelDue.split('classList.add("due-pierde")').length - 1 === 4,
    "y se apaga en los dos sitios donde se ve una ronda: la mesa y el final");

  // ---- la musica de la batalla ----
  // Las dos pistas existen de verdad. Si el fichero no esta, el cambio de
  // pista deja la batalla en silencio y no se entera nadie hasta la fiesta.
  ["audio/theme.mp3", "audio/battle.mp3"].forEach((f) => {
    vale(readdirSync(join(RAIZ, "public/tcg/audio")).includes(f.split("/")[1]),
      "existe " + f);
  });
  vale(/<audio id="audio-bat"[^>]*src="audio\/battle\.mp3\?v=[0-9a-f]{8}"[^>]*loop><\/audio>/.test(pagina),
    "la pista de batalla esta puesta y en bucle");
  // La marca de version de las pistas se comprueba arriba, junto a la de las
  // ilustraciones: es el mismo asunto y alli marcaEsperada esta a mano.
  // preload="none" las dos: son tres megas cada una y mucha gente entra con
  // datos. Bajarlas al abrir la pagina seria regalarle seis megas a todos.
  vale(/<audio id="audio-bat"[^>]*preload="none"/.test(pagina),
    "y no se baja hasta que hace falta");
  vale(pagina.includes("var musicaBatalla;"),
    "hay un mando para cambiar de pista");
  // Lo que mas importa: entrar en una batalla NO enciende la musica. Si la
  // tenias callada sigue callada, que si no el telefono se pondria a sonar
  // solo en mitad de la fiesta.
  vale(/if\(sonando && !dormida\) entra\.play\(\)/.test(pagina),
    "y entrar en batalla no enciende la musica si la tenias callada ni si esta dormida");

  // ---- la musica se calla con la aplicacion ----
  //
  // En modo aplicacion el navegador deja la pagina viva en segundo plano, con
  // su aviso de reproduccion, asi que el tema seguia sonando con la aplicacion
  // ya cerrada. Esto solo se puede comprobar leyendo la pagina: las dos puertas
  // las abre el navegador, no el servidor.
  vale(/document\.addEventListener\("visibilitychange", function\(\)\{\s*if\(document\.hidden\) duerme\(\); else despierta\(\);/.test(pagina),
    "al irse a segundo plano la musica se duerme, y al volver sigue donde iba");
  vale(pagina.includes('window.addEventListener("pagehide", duerme);'),
    "y al cerrar tambien, que en movil el cierre no siempre pasa por lo otro");
  vale(pagina.includes('window.addEventListener("pageshow", despierta);') &&
    pagina.includes('document.addEventListener("freeze", duerme);') &&
    pagina.includes('document.addEventListener("resume", despierta);'),
    "el congelado del sistema la calla, y la vuelta por cualquiera de las dos la devuelve");
  // Lo que no puede pasar: que dormirla se confunda con callarla. Si se
  // confundieran, al volver de segundo plano el boton diria MUSICA sobre una
  // cancion que sigue puesta, o al reves.
  vale(/function duerme\(\)\{\s*if\(!sonando \|\| dormida\) return;\s*dormida = true;\s*toca\(\)\.pause\(\);/.test(pagina),
    "dormirla no mueve el boton ni la pista: solo para la que suene");
  vale(pagina.includes("if(AC && AC.state === \"running\") AC.suspend();"),
    "y suelta tambien la salida de los blips, para no dejar al aparato sonando");
  vale(/return function\(\)\{\s*if\(dormida\) return;/.test(pagina),
    "el oyente de pause mira la bandera antes de dar la musica por callada");
  vale(/if\(sonando\) toca\(\)\.play\(\)\.catch\(function\(\)\{ sonando = false; pinta\(\); \}\);/.test(pagina),
    "y si al volver el navegador no deja reanudar, el boton lo dice en vez de mentir");
  // El boton calla la que suene, sea cual sea.
  vale(pagina.includes("function toca(){ return enBatalla ? batalla : audio; }") &&
    pagina.includes("if(sonando){ toca().pause(); sonando = false; pinta(); }"),
    "SILENCIAR calla la pista que este puesta");
  // Al cambiar de pista se para la otra a proposito, y eso no es silenciar.
  vale(pagina.includes("if(sonando && !a.ended && a === toca()){ sonando = false; pinta(); }"),
    "cambiar de pista no se confunde con silenciar");
  // Solo la de batalla vuelve al principio: reiniciar el tema en cada
  // batalla se nota mucho cuando se juegan varias seguidas.
  vale(pagina.includes("batalla.currentTime = 0;") && !/sale\.currentTime/.test(pagina),
    "el tema sigue donde iba y no se reinicia en cada batalla");
  vale(panelDue.includes("if(window.musicaBatalla) musicaBatalla(true);") &&
    panelDue.includes("if(window.musicaBatalla) musicaBatalla(false);"),
    "la musica entra con la batalla y se va al acabarse");
  // Cerrando el panel se para el sondeo, asi que sin esto la de batalla se
  // quedaria sonando para siempre en la pantalla de inicio.
  vale(/function cierraPanel\(\)\{[\s\S]{0,420}?musicaBatalla\(false\);/.test(panelDue),
    "y tambien al cerrar el panel con la batalla viva");

  // ---- el trueque suena ----
  // Cerrarlo suena como abrir un sobre o ganar un duelo; cancelado,
  // rechazado o fallido, el tono grave.
  vale(pagina.includes('blip(r.ok && d.estado === "hecho" ? "listo" : "error");'),
    "un trueque cerrado suena, y uno que se cae tambien");
  // Por lo que contesto el servidor y no por el boton que se pulso: si la
  // otra persona se te adelanto, suena lo que de verdad paso.
  vale(/blip\(r\.ok && d\.estado/.test(pagina),
    "y lo decide la respuesta del servidor, no lo que se pulso");
  // Antes de pedir /yo, que eso es otra ida y vuelta a la red.
  vale(/blip\(r\.ok && d\.estado === "hecho" \? "listo" : "error"\);\s*aplicaEstado\(await pideYo\(\)\);/.test(pagina),
    "y suena con el clic, no despues de otra vuelta a la red");
  // blip solo conoce estos nombres; cualquier otro no suena y no avisa de
  // nada, que es la peor forma de fallar: se queda callado y parece bien.
  const SONIDOS = ["tic", "sel", "moneda", "listo", "error", "rasgar",
    "canta", "tapa", "cerca", "pierde"];
  vale(SONIDOS.every((n) => pagina.includes('cual === "' + n + '"')),
    "los sonidos que se usan son de los que blip conoce");
  // Y al reves, que es lo que de verdad protege: NINGUNA llamada pide un
  // nombre que blip no tenga. Mirar solo que los nombres existan no pilla
  // un blip("bien") escrito de mas en cualquier otra parte de la pagina.
  {
    const pedidos = [...pagina.matchAll(/blip\("([a-z]+)"\)/g)].map((m) => m[1]);
    const raros = [...new Set(pedidos)].filter((n) => !SONIDOS.includes(n));
    vale(raros.length === 0,
      "y no se llama a ninguno que blip no conozca (" + (raros.join(", ") || "ninguno") + ")");
  }

  // ---- el sobre ganado se ve sin recargar ----
  // Ganar el tercer duelo te da un sobre. Antes no habia ni rastro: el
  // contador del inicio seguia igual hasta darle a ACTUALIZAR, que recarga
  // la pagina entera.
  vale(pagina.includes("async function refrescaSobres(){"),
    "hay un refresco corto de los sobres");
  // Por aplicaEstado no, que ademas decide si abrirte una carta en pantalla,
  // y esto corre con el panel del duelo delante.
  vale(!/async function refrescaSobres\(\)\{[\s\S]{0,420}?aplicaEstado\(/.test(pagina),
    "y no pasa por aplicaEstado, que abriria cartas por detras del panel");
  vale(/var antes = SESION\.duelosobre \|\| 0;\s*refrescaSobres\(\)/.test(panelDue),
    "al cerrarse un duelo se vuelve a preguntar cuantos sobres llevas");
  vale(panelDue.includes('premio.textContent = "¡Y UN SOBRE DE BATALLA!";'),
    "y si ese duelo te dio uno, lo dice en la pantalla de como quedo");
  // Solo cuando sube de verdad: la cuarta victoria no da sobre, y el cartel
  // no debe salir por tener uno de antes sin abrir.
  vale(panelDue.includes("if((SESION.duelosobre || 0) <= antes) return;"),
    "solo cuando el numero sube, no por tener uno viejo sin abrir");
  vale(panelDue.includes("ganasteSobre = false;"),
    "y el cartel se olvida al volver a la sala");

  // ---- la pantalla de carga ----
  // En el HTML y no creada desde JS: lo que tapa es el rato entre que llega
  // la pagina y contesta el servidor, asi que tiene que estar pintada antes
  // de que corra ningun script.
  vale(/<div class="carga" id="carga"[\s\S]{0,400}?carga-barra/.test(pagina),
    "la pantalla de carga viene en el HTML, no la monta el JS");
  // Una imagen lleva el color dentro, asi que en claro el logo blanco se
  // perdia contra el fondo. El mismo archivo de mascara y el color del tema.
  vale(pagina.includes('<span class="carga-logo" role="img" aria-label="JRHM"></span>'),
    "con el logo de JRHM");
  vale(!/<img class="carga-logo"/.test(pagina),
    "y no como imagen, que llevaria el color dentro");
  vale(/\.carga-logo\{[\s\S]{0,260}?background:var\(--hot\)/.test(pagina) &&
    /\.carga-logo\{[\s\S]{0,260}?mask-image:url\(\/logo\.gif\)/.test(pagina),
    "y del color que toque, por mascara");
  // Es un rotulo ancho (1308x249). Con height fijo se aplasta a un quinto de
  // su ancho y las letras dejan de leerse, que fue justo lo que paso.
  vale(/\.carga-logo\{width:[^;]+;aspect-ratio:1308\/249/.test(pagina),
    "y sin aplastarlo: el logo no es cuadrado");
  // Los tres hitos, en orden: catalogo, quien eres, y la ilustracion que se
  // va a ver. Una barra a tiempo fijo que acaba antes que la pagina es justo
  // lo que hace dudar de si se colgo.
  vale(pagina.includes("cargaVa(45);") && pagina.includes("cargaVa(80);") &&
    pagina.includes("function cargaFin(){"),
    "y la barra avanza con hitos de verdad");
  vale(pagina.indexOf("cargaVa(45);") < pagina.indexOf("cargaVa(80);"),
    "en orden: primero el catalogo y luego la sesion");
  // Quedarse tapado por la pantalla de carga es peor que cualquier fallo.
  vale(pagina.includes("setTimeout(cargaFin, 8000);"),
    "hay red de seguridad: pase lo que pase el cartel se va");
  vale(/est\.textContent = "No se pudo cargar el set[\s\S]{0,260}?cargaFin\(\);/.test(pagina),
    "y si el catalogo falla se quita antes de rendirse, que si no el aviso queda detras");

  // ---- el sello del elemento en la carta y en la coleccion ----
  // Los dos ayudantes viven en global. Estaban dentro del IIFE del duelo y
  // pintaCarta, que es global, no los alcanzaba: daba ReferenceError al abrir
  // cualquier carta, y eso node --check no lo ve.
  vale((pagina.match(/function dibujoEl\(e\)\{/g) || []).length === 1,
    "dibujoEl esta definido una sola vez");
  vale(pagina.indexOf("function dibujoEl(e){") < pagina.indexOf("function pintaCarta("),
    "y antes de pintaCarta, que es quien lo necesita de mas lejos");
  vale(/<span class="el-sello" id="el-sello" role="img"><\/span>/.test(pagina),
    "la carta entera tiene su hueco para el sello");
  vale(/sello\.className = "el-sello el-" \+ a\.elemento;\s*sello\.innerHTML = dibujoEl\(a\.elemento\);/.test(pagina),
    "y pintaCarta lo rellena con el elemento de la carta");
  // En una gold manda el dorado: el verde de la planta sobre la carta dorada
  // se lee como una mancha.
  vale(pagina.includes(".frente.es-gold .el-sello{color:var(--oro)}"),
    "en una gold el sello va dorado");
  vale(pagina.includes('sel.className = "mini-el " + (copias ? "el-" + a.elemento : "es-falta");'),
    "y cada hueco de la coleccion lleva el suyo, apagado si te falta");
  // El color lo ponen .el-PLANTA y compañia, que son de la misma fuerza y van
  // antes en la hoja. Poniendo color en .mini-el ganaba este y salian grises.
  // A principio de linea: asi solo mira la regla suelta. La de
  // ".mini-c.es-gold .mini-el" si lleva color, y es a proposito.
  vale(!/(^|\n)\.mini-el\{[^}]*color:/.test(pagina),
    "sin color en la regla suelta de .mini-el, que pisaria al del elemento");

  // ---- lo ganado, apilado por elemento ----
  // En una fila seguida no se veia lo unico que importa mirando el marcador:
  // cuanto te falta para cerrar, que es tres iguales o una de cada.
  vale(pagina.includes(".due-m-pila{display:flex;flex-direction:column"),
    "cada elemento ganado tiene su columna");
  vale(/if\(!porEl\[x\]\)\{ porEl\[x\] = 0; orden\.push\(x\); \}/.test(panelDue),
    "y las repetidas se apilan debajo de la suya");
  // Por orden de primera victoria: en un orden fijo, ganar un elemento nuevo
  // meteria una columna por delante y las de antes se moverian de sitio.
  vale(panelDue.includes('pila.className = "due-m-pila";'),
    "con la columna puesta por orden de primera victoria");

  // ---- el simbolo del elemento, pegado a su palabra ----
  // Centrado por flex. Con vertical-align habia que acertar un desplazamiento
  // en pixeles contra la linea base de la fuente, y a seis pixeles fallar por
  // uno ya se nota; ademas se descuadraba solo al tocar el tamaño.
  vale(/\.due-el,\.due-m-el b,\.due-rueda span\{display:inline-flex;align-items:center/.test(pagina),
    "el simbolo del elemento va centrado por flex");
  vale(!pagina.includes("vertical-align:-1px"),
    "y ya no por un desplazamiento a ojo en pixeles");
  // El pie de cada carta es donde mas se ve el elemento: era el unico sitio
  // que se habia quedado sin dibujo.
  vale(/m\.className = "due-el el-" \+ a\.elemento;\s*m\.innerHTML = dibujoEl\(a\.elemento\);/.test(panelDue),
    "y el pie de cada carta tambien lleva el suyo");

  // ---- la lista de a quien retar no se vuelca sola ----
  // Con cincuenta y tantos invitados, soltar la lista entera nada mas abrir
  // tapa el buscador y no hay quien la lea.
  vale(/if\(!q && !verTodos\)\{\s*gente\.hidden = true;/.test(panelDue),
    "la lista de invitados no se abre sola");
  vale(panelDue.includes('verlos.textContent = "VER LA LISTA";') &&
       panelDue.includes('verlos.textContent = "OCULTAR LA LISTA";'),
    "y hay un boton para verla entera, que tambien la vuelve a cerrar");
  vale(pagina.includes(".due-verlos{font-family:var(--pix)"),
    "con su estilo, que si no sale un boton del navegador");
  // Tres: la declaracion, el olvido al abrir el panel y el olvido al cerrar.
  // Si falta uno de los dos olvidos, la lista se queda abierta de una visita
  // a la siguiente.
  vale(panelDue.split("verTodos = false;").length - 1 === 3,
    "y se olvida tanto al abrir el panel como al cerrarlo");
  // Con el buscador puesto, gente queda en hidden. Si luego la lista se
  // queda corta y el buscador desaparece, nadie lo volveria a poner visible.
  // Atado a las dos lineas juntas: el "} else {" de mas arriba no vale de
  // ancla, hay de sobra en el panel y el mas cercano cae a miles de lineas.
  vale(/buscado = "";\s*gente\.hidden = false;/.test(panelDue),
    "y con pocos invitados se ven todos, sin buscador de por medio");

  // ---- la mano en escritorio ----
  vale(pagina.includes(".due-mano{display:grid;grid-template-columns:repeat(auto-fit,"),
    "las cartas de la mano se reparten el ancho entero");
  // auto-fill dejaria plantadas las columnas vacias y las cinco cartas se
  // apelotonarian a la izquierda en una pantalla ancha.
  vale(!pagina.includes(".due-mano{display:grid;grid-template-columns:repeat(auto-fill,"),
    "y no con auto-fill, que deja las columnas de sobra plantadas");

  // ---- el historial del duelo ----
  vale(panelDue.includes('var hist = sec("HISTORIAL", 0, false);'),
    "el historial del duelo no lleva la cuenta al lado");
  vale(fuente.includes("historial: historial.slice(0, 10),"),
    "y son los ultimos diez");

  // ---- el tope de partidas al dia ----
  vale(fuente.includes("const TOPE_DIARIO = 3;"), "hay tope de partidas al dia");
  vale(fuente.includes("\"(estado IN ('jugando', 'hecho') OR (estado = 'caducado' AND mano_reta <> '[]'))\""),
    "y solo cuentan las que empezaron, que si no te dejan sin dia a base de retarte");
  vale(!/const CUENTA_HOY = [^;]*'abierto'/.test(fuente),
    "un reto sin responder no gasta turno");
  // Un reto que nadie acepta caduca solo a los diez minutos. Si eso gastara
  // partida, retar a alguien que no mira el telefono te costaria una de las
  // tres sin haber jugado nada. Se distingue por la mano, que solo se
  // reparte al aceptar; la columna nace con '[]', no con NULL.
  vale(!/caducado' AND mano_reta IS NOT NULL/.test(fuente),
    "y un duelo caducado se mide por la mano repartida, no por NULL");
  vale(!fuente.includes("CUENTAN_HOY"),
    "sin rastros del nombre viejo, que dejaria una consulta rota");
  vale((fuente.match(/AND \$\{CUENTA_HOY\}/g) || []).length === 2,
    "y la misma regla en los dos sitios que cuentan partidas");

  // ---- la mano sale como sea tu coleccion ----
  // Repartir a ciegas deja una de cada tres manos sin alguno de los tres
  // elementos, y entonces lo de "una de cada" no se puede ni intentar. Se
  // probo a taparlo y se quito a proposito (decision de Rick, 18 dic 2026):
  // si el juego te cubre el hueco, da igual lo que tengas guardado, y la
  // gracia es que coleccionar mas y mas variado se note al jugar.
  vale(!/!tengo\.has\(c\.elemento\)/.test(fuente),
    "la mano se reparte a ciegas, sin asegurarte uno de cada elemento");
  // Elige cual de TUS cartas sale, no saca ninguna de la nada.
  vale(fuente.includes("SELECT DISTINCT num FROM cartas WHERE usuario = ? AND gold = 0"),
    "siempre de tu propia coleccion");
  // DISTINCT y no una fila por carta: con una fila por carta, tener tres
  // copias metia tres papeletas, las repetidas ahogaban a las raras y la mano
  // salia igual con un sobre que con veinticinco. Si esto se cae, coleccionar
  // deja de notarse al jugar otra vez.
  vale(/SELECT DISTINCT num FROM cartas WHERE usuario = \? AND gold = 0/.test(fuente) &&
    !/SELECT num FROM cartas WHERE usuario = \? AND gold = 0/.test(fuente),
    "y cada carta pesa una vez, tengas una copia o diez");

  // ---- lo que D1 llega a leer ----
  //
  // La cuenta gratis da cinco millones de filas leidas al dia, y el 18 de
  // diciembre se llego al 78% con el sitio a medio gas. Estas son las dos
  // consultas que se lo comian; si vuelven, vuelve el problema, y la noche
  // de la fiesta hay mucha mas gente a la vez que en cualquier prueba.
  vale(!/FROM usuarios u LEFT JOIN cartas c/.test(fuente),
    "la lista de invitados no arrastra la tabla de cartas entera");
  vale(/SELECT id, nombre FROM usuarios/.test(fuente),
    "sino que pide los nombres y ya");
  vale(!/reta_nombre|contra_nombre/.test(fuente) &&
    /o\.nombre AS rival_nombre/.test(fuente),
    "el sondeo trae un solo nombre, el del rival, y no los dos");
  vale(!/JOIN usuarios r ON r\.id = d\.reta/.test(fuente),
    "o sea un JOIN por duelo en vez de dos");
  vale(fuente.includes("async function partidasDeHoy(db, a, b, ahora)") &&
    fuente.includes("if (hoy >= TOPE_DIARIO)"),
    "retar por encima del tope se para en el servidor");
  // El dia empieza a medianoche de Culiacan y no de UTC, que alli serian las
  // cinco de la tarde.
  vale(fuente.includes("const HUSO_MX = -7 * 60 * 60 * 1000;") &&
    fuente.includes("function arrancaElDia(t)"),
    "y el dia empieza a medianoche de Culiacan");
  vale(fuente.includes("hoy,") && fuente.includes("tope: TOPE_DIARIO,"),
    "la pagina recibe cuantas van hoy con cada quien");
  vale(panelDue.includes("var lleno = tope > 0 && jugadas >= tope;") &&
    panelDue.includes('cc.textContent = lleno ? "MAÑANA" : "RETAR";'),
    "y la fila lo dice antes de que lo diga un error");
  vale(panelDue.includes("b.disabled = true;"),
    "al tope el boton no se puede tocar");

  // ---- el sobre por cada tres victorias ----
  vale(esqDue.includes("CREATE TABLE IF NOT EXISTS duelo_premios"),
    "los premios de duelo tienen su tabla");
  // Tabla nueva y no columnas nuevas: schema.sql se corre entero cada vez y
  // todo lo de ahi tiene que poder repetirse. ALTER TABLE no puede.
  const esqSinNotas = esqDue.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
  vale(!/ALTER\s+TABLE/i.test(esqSinNotas),
    "y se añadio sin ALTER TABLE, que no se puede correr dos veces");
  vale(fuente.includes("const VICTORIAS_POR_SOBRE = 3;"), "un sobre cada tres victorias");
  vale(fuente.includes("async function apuntaVictorias(db, id)") &&
    fuente.includes("SELECT COUNT(*) AS n FROM duelos WHERE gana = ? AND estado = 'hecho'"),
    "las victorias se recuentan enteras y no se van sumando");
  // Recontar es lo que hace que llamarla dos veces por la misma victoria no
  // regale un sobre de mas.
  vale(fuente.includes("ON CONFLICT(usuario) DO UPDATE SET ganados = ? WHERE ganados < ?"),
    "asi que apuntar dos veces no regala un sobre de mas");
  vale(fuente.includes("if (fin) await apuntaVictorias(db, fin);"),
    "ganar la partida apunta la victoria");
  vale(fuente.includes("if (r.meta && r.meta.changes === 1) await apuntaVictorias(db, otro);"),
    "y rendirse se la apunta al otro");
  vale(fuente.includes("function dueloPendiente(u)") && fuente.includes("function extrasDe(u)"),
    "los ganados cuentan como sobres extra, igual que los de regalo");
  vale(!/estadoSobres\([^)]*usuario\.regalo \|\| 0\)/.test(fuente),
    "y ninguna cuenta de ranuras se quedo mirando solo los de regalo");
  vale(fuente.includes("const eraDuelo = !eraRegalo && dueloPendiente(usuario) > 0;") &&
    fuente.includes("WHERE usuario = ? AND abiertos < ganados"),
    "abrir uno gasta el premio, y la base impide gastarlo dos veces");
  // El naranja vive en --batalla desde el tema claro: en el sobre es el de
  // siempre, y fuera se oscurece para que se lea sobre claro.
  vale(pagina.includes(".sobre.es-duelo{--hot:var(--batalla)}"),
    "el sobre de duelo es naranja");
    vale(/--batalla:#f58a20;/.test(pagina), "y ese naranja es el de siempre");
  vale(pagina.includes('var esDuelo = !esRegalo && (SESION.duelosobre || 0) > 0;'),
    "y solo mientras le quede alguno por abrir");
  // El orden importa: el servidor gasta primero los de regalo, asi que el color
  // tiene que ser el del sobre que se va a abrir ahora y no el de otro.
  vale(pagina.includes('? "Sobre de regalo"') && pagina.includes(': esDuelo ? "Sobre de BATALLA"'),
    "y lo dice con palabras, no solo con el color");

  // ---- la tabla de victorias ----
  vale(fuente.includes("async function tablaDuelos(request, env)") &&
    fuente.includes("ruta === 'duelo-tabla'"),
    "la tabla de victorias tiene su ruta");
  // Ruta aparte porque /duelos se pide cada dos segundos y esto no cambia casi
  // nunca.
  vale(!fuente.includes("tabla,\n    mias"),
    "y no viaja en el sondeo de cada dos segundos");
  vale(fuente.includes("ORDER BY gana DESC, u.nombre COLLATE NOCASE") &&
    fuente.includes("LIMIT 10"),
    "son las diez con mas victorias");
  vale(fuente.includes("nombre: t.nombre,") && !/tabla:[\s\S]{0,200}correo/.test(fuente),
    "y sale el nombre, nunca el correo");
  vale(fuente.includes("puesto: mias.n ? (delante.n || 0) + 1 : null"),
    "cada quien ve su puesto");
  vale(panelDue.includes("if(t.gana !== antes){ puesto = i + 1; antes = t.gana; }"),
    "y los empatados comparten numero");
  // Sin atar el titulo: el nombre de la seccion es cosa de Rick y ya lo ha
  // cambiado una vez. Lo que importa es que la tabla siga estando y siga
  // llegando cerrada.
  vale(/var vic = sec\("[^"]+", 0, false\);\s*pintaTabla\(vic\);/.test(panelDue),
    "la tabla esta en la sala del duelo, y llega cerrada");
  vale(panelDue.includes('f.className = "due-t" + (t.yo ? " es-yo" : "");'),
    "con tu fila marcada");
  vale(panelDue.includes("var sinAbrir = SESION.duelosobre || 0;"),
    "y dice si tienes un sobre ganado sin abrir");

  // ---- como quedo el duelo ----
  //
  // Un duelo terminado deja de venir en "duelo" y pasa al historial, asi que el
  // panel volvia solo a la sala en cuanto caia la ultima ronda. El que la
  // perdia no llegaba a ver que habia perdido: la pantalla cambiaba sola.
  vale(panelDue.includes("var viendo = null;") &&
    panelDue.includes("viendo = mios.duelo.id;"),
    "el panel se acuerda del duelo que estabas jugando");
  vale(/if\(cerrado\)\{[\s\S]{0,1200}?final\(cerrado\);/.test(panelDue),
    "y al acabarse enseña como quedo en vez de volver solo a la sala");
  vale(panelDue.includes('tit.textContent = gano ? "GANASTE" : perdio ? "PERDISTE" : "SE CAYO LA BATALLA";'),
    "con un cartel que dice si ganaste o perdiste");
  vale(panelDue.includes('boton2("VOLVER", function(){') &&
    /viendo = null;[\s\S]{0,120}?pinta\(\);/.test(panelDue),
    "y solo se sale de ahi dandole a VOLVER");

  // La ultima ronda es la que se juega y cierra el duelo en el mismo
  // movimiento: el navegador del que la pierde nunca la llega a tener, asi que
  // tiene que venir con el historial o no hay nada que enseñar.
  vale(fuente.includes("rondas: leeLista(d.rondas).map((x) => ({"),
    "el historial trae las rondas, la ultima incluida");
  vale(fuente.includes("          mia: soyReta ? x.r : x.c,") &&
    fuente.includes("          suya: soyReta ? x.c : x.r,"),
    "y cada uno las ve desde su lado");
  vale(panelDue.includes("var u = rondas[rondas.length - 1];"),
    "la pantalla enseña esa ultima ronda");
  vale(panelDue.includes('t.estado === "rechazado" ? "No quiso jugar."'),
    "y si no se llego a jugar lo dice con palabras, que no hay rondas que poner");

  // El aviso suena una vez, no en cada sondeo: el panel sigue preguntando cada
  // dos segundos mientras esta abierto.
  vale(panelDue.includes("if(sonado !== t.id){"),
    "el aviso del final suena una sola vez");
  vale(!/blip\("(bien|mal)"\)/.test(pagina),
    "y con sonidos que existen de verdad, que blip() no conoce bien ni mal");

  // ---- el buscador de la lista de invitados ----
  //
  // Con cincuenta y tantos invitados la lista de a quien retar no cabe de un
  // vistazo. Lo fragil de un buscador aqui no es buscar: es que el panel se
  // repinta solo cada dos segundos, y todo lo que el dedo estaba haciendo
  // tiene que sobrevivir a eso.
  vale(panelDue.includes('busca.className = "due-busca-in";') &&
    pagina.includes(".due-busca-in{"),
    "la lista de invitados tiene buscador");
  vale(panelDue.includes('b.dataset.busca = plano(g.nombre);'),
    "cada fila lleva su nombre aplanado, calculado una vez y no en cada tecla");
  vale(panelDue.includes('.normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase()'),
    "y se busca sin acentos y sin mayusculas, asi que \"jose\" encuentra a Jose con tilde");

  // Lo escrito, el foco y el cursor viven fuera de pinta(). Si vivieran en la
  // caja, un reto que te entra mientras escribes te borraria la palabra.
  vale(panelDue.includes("var buscado = \"\";") &&
    panelDue.includes("busca.value = buscado;"),
    "lo escrito sobrevive al repintado");
  vale(panelDue.includes('var cajaVieja = cuerpo.querySelector(".due-busca-in");') &&
    panelDue.includes("buscaEnfocada = !!cajaVieja && document.activeElement === cajaVieja;"),
    "y el foco se lee del documento, no de un oyente de focus");
  // Esto no es un capricho: con la ventana del navegador en segundo plano
  // Chrome no dispara focus ni blur aunque activeElement si cambie, asi que un
  // oyente deja la bandera en false y el foco no vuelve nunca.
  vale(!/busca\.addEventListener\("(focus|blur)"/.test(panelDue),
    "no hay oyentes de focus ni de blur, que no se disparan siempre");
  vale(panelDue.includes("if(cajaVieja) buscaCursor = cajaVieja.selectionStart || 0;"),
    "y el cursor vuelve donde estaba");

  // Las secciones las decide el panel la primera vez y nadie mas despues. Sin
  // esto, un reto que entra mientras miras la lista te la cierra en las narices.
  vale(panelDue.includes("if(!(titulo in desplegadas)) desplegadas[titulo] = !!abre;") &&
    panelDue.includes("pon(desplegadas[titulo]);"),
    "las secciones solo se deciden solas la primera vez");
  vale(panelDue.includes("desplegadas[titulo] = caja.hidden;"),
    "y lo que abres a mano se queda abierto");
  vale(/desplegadas = \{\};\s*buscado = "";/.test(panelDue),
    "al abrir y al cerrar el panel se empieza de cero");

  // Escape limpia lo escrito antes de cerrar nada. El que cierra el panel esta
  // en la ventana, asi que el de la caja tiene que pararlo.
  vale(panelDue.includes("e.stopPropagation();"),
    "Escape sobre el buscador limpia y no cierra el panel");

  // El buscador solo sale cuando estorba no tenerlo.
  vale(panelDue.includes("if(hay > TOPE_SIN_BUSCADOR)") &&
    /var TOPE_SIN_BUSCADOR = \d+;/.test(panelDue),
    "y con pocos invitados no sale, que una caja de buscar para cinco estorba");

  // Los tres colores existen y son distintos entre si.
  for (const e of ELS) vale(pagina.includes(".el-" + e + "{color:"), "el color de " + e + " esta puesto");
  {
    // Pasaron a variable con el tema claro, asi que ahora se miran las dos
    // paletas: tienen que ser tres distintos en cada una. En oscuro son los
    // de siempre; en claro, los mismos tonos bajados de brillo.
    const llaves = { PLANTA: "planta", AGUA: "agua", FUEGO: "fuego" };
    for (const e of ELS) {
      vale(pagina.includes(".el-" + e + "{color:var(--" + llaves[e] + ")}"),
        "el de " + e + " sale de su variable");
    }
    const paleta = (desde) => {
      const trozo = pagina.slice(pagina.indexOf(desde));
      return ELS.map((e) =>
        (trozo.match(new RegExp("--" + llaves[e] + ":(#[0-9a-f]{6})")) || [])[1]);
    };
    for (const [donde, desde] of [["en oscuro", ":root{"], ["en claro", "html.claro{"]]) {
      const cols = paleta(desde);
      vale(cols.every(Boolean) && new Set(cols).size === 3,
        "y los tres son distintos " + donde);
    }
  }
}


// UNA SOLA PINTADA MANDA. El panel de intercambios se pinta dos veces a
// proposito —una al abrirlo y otra cuando llegan los amigos—, y pintar pide
// /trueques y /gente. La primera no se esperaba, asi que cedia, la segunda
// entraba, y las dos acababan añadiendo sus cuatro secciones al mismo cuerpo:
// salian OCHO encabezados. Esto se vio a ojo, no lo cazo ninguna prueba.
console.log("\n--- una sola pintada manda ---");
vale(/var pintada = 0;/.test(pagina), "cada pintada del panel de trueques se numera");
vale(/async function pinta\(\)\{\r?\n\s*var mia = \+\+pintada;/.test(pagina),
  "y se lleva su numero desde que empieza");
{
  const g = pagina.indexOf('fetch("/api/cumple/gente")');
  const f = pagina.indexOf("if(mia !== pintada) return;");
  vale(f > 0 && g > 0 && f > g,
    "y al volver de la red, si ya empezo otra, la vieja se retira sin tocar nada");
  // Que la comprobacion vaya DESPUES de donde se cede es lo unico que la hace
  // servir de algo: puesta antes, no se entera de la que entro mientras.
  const sig = pagina.slice(f).indexOf("cuerpo.appendChild");
  vale(sig > 0, "y lo hace antes de volver a añadir nada al cuerpo");

  // Y LO SUTIL: el recado de la coleccion ("abre el trueque con ESTA carta")
  // se recoge vaciandolo, asi que tiene que recogerlo la pintada que manda.
  // Recogido arriba, la que se retira se lo llevaba consigo y la buena
  // encontraba el hueco vacio: entrar al trueque desde un hueco de la
  // coleccion, o desde el perfil de un amigo, dejaba de traer la carta.
  const recado = pagina.indexOf("var vengoDeColeccion = pedidaDesdeColeccion;");
  vale(recado > f,
    "el recado de la coleccion lo recoge la pintada que manda, no la que se retira");
}

console.log("\n--- el tema claro ---");
{
  // EL BOTON, DONDE SE PIDIO: arriba, con musica y cerrar sesion.
  vale(/id="tema"[^>]*aria-pressed="false"/.test(pagina), "hay boton de tema");
  vale(pagina.indexOf('id="tema"') > pagina.indexOf('id="refresca"') &&
    pagina.indexOf('id="tema"') < pagina.indexOf('id="salir"'),
    "y esta entre actualizar y cerrar sesion, no en un menu aparte");
  // DOS DIBUJOS: luna de noche, sol de dia. Los dos a bloques —ni una curva—,
  // que a 11px una curva se deshace. Lo que no se lee es lo redondo, no lo
  // redondeado: un sol de cuadrados si se lee.
  for (const q of ["ico-luna", "ico-sol"]) {
    const g = new RegExp('<g id="' + q + '">[\\s\\S]{0,700}?</g>');
    const m = pagina.match(g);
    vale(!!m, "existe el dibujo de " + q);
    if (m) vale(!/<(circle|ellipse|path|polygon)/.test(m[0]),
      "y " + q + " es solo de rectangulos: a 11px lo redondo no se lee");
  }
  vale(/<use class="es-oscuro" href="#ico-luna"\/><use class="es-claro" href="#ico-sol"\/>/.test(pagina),
    "el boton lleva los dos, y no se cambian en JS: en la primera pintada ya sale el bueno");
  vale(/#tema \.es-claro\{display:none\}/.test(pagina) &&
    /html\.claro #tema \.es-oscuro\{display:none\}/.test(pagina),
    "y solo se ve el del tema en el que estas");

  // SE APLICA ANTES DE PINTAR. Si esto baja al final de la pagina, quien lo
  // tenga en claro ve el fogonazo negro entero antes de que se aclare.
  const cabeza = pagina.slice(0, pagina.indexOf("<style>"));
  vale(/localStorage\.getItem\("rickstar\.tema"\)/.test(cabeza),
    "el tema se lee en la cabecera, antes de pintar nada");
  vale(/catch\(e\)\{\}/.test(cabeza),
    "y con try/catch, que localStorage revienta en el Safari de incognito");

  // LO UNICO QUE NO SE ACLARA ES EL MARCO DE UNA ILUSTRACION.
  //
  // Las cartas y los sobres SI se aclaran: Rick lo cambio el 30 dic 2026,
  // despues de haber pedido lo contrario. Lo que se queda oscuro es solo el
  // hueco donde va un dibujo, porque el dibujo es oscuro en los dos temas y
  // debajo de el no puede asomar blanco.
  const pin = /\.mini-c:not\(\.falta\) \.mini-v[^{]*\{([\s\S]*?)\}/.exec(pagina);
  vale(!!pin, "hay un bloque que le vuelve a fijar la paleta oscura al marco de un dibujo");
  if (pin) {
    for (const v of ["--bg:#060606", "--ink:#dcdcdc", "--hot:#ffffff", "--oro:#f0bf3f",
      "--panel:#0b0b0b", "--pluma:255,255,255", "--campo:#000", "color-scheme:dark"]) {
      vale(pin[1].indexOf(v) >= 0, "y le fija " + v);
    }
    for (const q of [".mini-v", ".capa", ".perf-art", ".perf-r", ".perf-e", ".ami-cara"]) {
      vale(pin[0].indexOf(q) >= 0, "y alcanza a " + q);
    }
    // Y NO A LO QUE ES LA CARTA. Si alguien vuelve a meter .flip o .sobre aqui,
    // el tema claro se queda a medias otra vez: la pagina clara y las cartas
    // negras, que es justo de lo que Rick se quejo.
    for (const q of [".flip", ".sobre", ".due-tapada"]) {
      vale(pin[0].indexOf(q) < 0, "y NO alcanza a " + q + ", que en claro va claro");
    }
    vale(!/[^-]\.perf-carta\b/.test(pin[0]),
      "ni a la tarjeta de perfil, que es una ficha y no una carta");
  }

  // NINGUN COLOR SUELTO EN LAS REGLAS DE FUERA. Un gris escrito a mano es un
  // sitio que se queda oscuro cuando todo lo demas se aclara, y no se ve
  // hasta que alguien abre ese panel con el tema puesto.
  const hoja = pagina.slice(pagina.indexOf("<style>"), pagina.indexOf("</style>"));
  const desde = hoja.indexOf("html.claro{");
  const fuera = hoja.slice(hoja.indexOf("}", hoja.indexOf("color-scheme:light;")) + 1);
  const sueltos = [];
  for (const m of fuera.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1].replace(/\/\*[\s\S]*?\*\//g, "").trim();
    // Lo que vive dentro de un objeto si puede llevar su color escrito: ese
    // objeto no se aclara nunca. Van por nombre y no por un filtro ancho,
    // porque un filtro ancho acabaria tapando justo lo que esto busca: el
    // nombre y la fecha del perfil, por ejemplo, entran porque se pintan
    // SOBRE la ilustracion, y su sombra tiene que ser negra en los dos temas.
    if (/\.(ventana|mini-v|mini-el|capa|perf-art|perf-r|perf-e|perf-nom|perf-desde|ami-cara|entra|abriendo|abierto|ruido|pide|el-)/.test(sel)) continue;
    // El dorado de una STRICKE y el rosa del sobre de regalo son paleta
    // propia, no tema: una STRICKE es dorada en los dos, y de esos dos el
    // rosa tiene su pareja clara escrita al lado y comprobada mas arriba.
    if (/es-gold|gold-luz|es-regalo|es-color|es-duelo/.test(sel)) continue;
    // es-color y es-duelo entran por lo mismo: un sobre CON color es un objeto
    // con paleta propia, y su blanco esta comprobado aparte, dentro del bloque
    // de la vuelta. Hasta ahora se colaban de rebote porque es-regalo iba en el
    // mismo selector, y al sacarlo quedaron al aire.
    for (const c of (m[2].match(/#[0-9a-fA-F]{3,6}\b/g) || [])) sueltos.push(sel.slice(0, 30) + " " + c);
  }
  vale(sueltos.length === 0,
    "ni un color escrito a mano fuera de los objetos" +
    (sueltos.length ? " (" + sueltos.slice(0, 4).join(", ") + ")" : ""));

  // EL COLOR DE LA SERIE. Viene de los datos y esta elegido para brillar
  // sobre negro: el cian de la Expansion da 1.35 sobre el fondo claro.
  vale(/function paraClaro\(color\)/.test(pagina), "hay quien oscurezca un color de dato");
  vale(/>= 4\.5/.test(pagina), "y para en cuanto llega a 4.5, no en un numero a ojo");
  // EL COLOR NO SE PUEDE APAGAR POR EL CAMINO. La primera version multiplicaba
  // los tres canales por el mismo factor, y eso jamas los SEPARA: un rosa
  // palido, que ya tiene poco color y mucha luz, salia gris violaceo. Lo que
  // baja es la luz, y al color descolorido se le sube. Sin este suelo vuelve
  // el barro, y no se ve hasta que alguien elige el rosa.
  vale(/Math\.max\(d \/ \(1 - Math\.abs\(2\*lz - 1\)\), 0\.7\)/.test(pagina),
    "y le pone suelo al color, que es lo que lo salva de salir gris");
  vale(/for\(var l = 0\.96; l > 0; l -= 0\.01\)/.test(pagina),
    "y va de claro a oscuro, para parar en el primero que vale y no en uno mas apagado");

  // EL COLOR DE LA SERIE DENTRO DEL SOBRE. El sobre ya no es negro, asi que
  // el cian crudo que lucia sobre negro se queda en 1.35 sobre el sobre
  // claro: el nombre del juego no se leia. Se guardan los dos y manda el CSS.
  vale(pagina.includes('sobre.style.setProperty("--serie-cruda", suya.color);') &&
    pagina.includes('sobre.style.setProperty("--c-claro", paraClaro(suya.color));'),
    "el sobre guarda el color de su serie en las dos versiones");
  vale(pagina.includes(".sobre{--hot:var(--serie-cruda,var(--hot-tema))}") &&
    pagina.includes("html.claro .sobre{--hot:var(--c-claro,var(--hot-tema))}"),
    "y el CSS elige cual segun el tema");
  // --hot-tema es --hot con otro nombre, y hace falta: --hot:var(--hot) seria
  // un ciclo y el navegador tira la regla entera, dejando el sobre sin color.
  vale(/--hot:#ffffff; --hot-tema:#ffffff;/.test(pagina) &&
    /--hot:#000000; --hot-tema:#000000;/.test(pagina),
    "con un nombre al que volver sin montar un ciclo");
  // Un sobre sin serie —el de regalo, el de batalla— cae en ese respaldo.
  vale(pagina.includes(".sobre.es-duelo{--hot:var(--batalla)}"),
    "y el de batalla sigue con su naranja, que ya tiene las dos versiones");

  // LO QUE ERA NEGRO A MANO DENTRO DE UNA CARTA. Al dejar de fijarles la
  // paleta, cada uno de estos se quedaba negro sobre una carta blanca.
  for (const [regla, que] of [
    [".tira{position:absolute;left:0;right:0;top:0;height:13%;background:var(--casilla);", "la tira de arriba"],
    [".xp{display:flex;gap:1px;height:calc(2.2 * var(--u));padding:1px;border:1px solid var(--line);background:var(--surco)}", "el carril de la experiencia"],
    [".xp i.on{background:linear-gradient(var(--hot) 0 55%,var(--dim) 55%)}", "y su mitad de abajo"],
    [".due-tapada{display:grid;place-items:center;aspect-ratio:1;background:var(--casilla);", "la carta boca abajo"],
  ]) {
    vale(pagina.includes(regla), que + " sale de una variable, no de un negro escrito");
  }
  vale(/\.ventana\{[\s\S]{0,120}?background:var\(--casilla\)/.test(pagina),
    "y el hueco de la ilustracion tambien");
  // Las rayas del dorso: sobre negro un 42% no se nota, sobre claro sale a
  // pana. Lo que se iguala es lo que se ve, no el numero.
  vale(/--raya:rgba\(0,0,0,\.42\);/.test(pagina) && /--raya:rgba\(0,0,0,\.07\);/.test(pagina),
    "y las rayas del dorso tienen su propia version clara");
  vale(/html\.claro \.pide\{color:var\(--c-claro/.test(pagina),
    "el aviso de abrir usa el color ya oscurecido");
  vale(/html\.claro \.serie-b\[aria-pressed="true"\]/.test(pagina),
    "y la pestaña de la serie tambien");

  // EL ACENTO DEL PERFIL. Una propiedad personalizada se resuelve DONDE SE
  // ESCRIBE: puesta en el panel, el var(--oro) daba el dorado del tema de
  // fuera y en claro salia #8a6a00 sobre la tarjeta negra.
  vale(/\.perf-carta\{--acento:var\(--acento-crudo,var\(--oro\)\)\}/.test(pagina),
    "el acento por defecto se escribe en la tarjeta, no en el panel");
  vale(/tarjeta\.style\.setProperty\("--acento-crudo"/.test(pagina) &&
    !/^\s*cuerpo\.style\.setProperty\("--acento/m.test(pagina),
    "y el elegido tambien");

  // EL MISMO COLOR, DOS TRATOS. El color del perfil lo elige su dueño de una
  // lista pensada para fondo oscuro. Sobre la ilustracion sigue yendo crudo,
  // que ahi el fondo es el dibujo; sobre la tarjeta, que en claro es blanca,
  // va oscurecido, o un rosa palido desaparece.
  vale(/html\.claro \.perf-carta\{--acento:var\(--acento-claro,var\(--oro\)\)\}/.test(pagina),
    "en claro la tarjeta usa el acento oscurecido");
  vale(/\.perf-art, \.perf-e\{--acento:var\(--acento-crudo,var\(--oro\)\)\}/.test(pagina),
    "y sobre la ilustracion manda el crudo, pase lo que pase con el tema");
  for (const q of ["--acento-crudo", "--acento-claro"]) {
    vale((pagina.match(new RegExp('setProperty\\("' + q + '"', "g")) || []).length === 2,
      "los dos sitios que escriben el color escriben " + q);
  }
  vale(/\.perf-carta\{border:2px solid var\(--acento\);background:var\(--panel\)/.test(pagina),
    "y el fondo de la tarjeta sale de la paleta, no de un negro escrito a mano");

  // LOS HALOS. El tema oscuro marca con LUZ: un resplandor blanco dice 'esta
  // la tienes'. Invertido no es un resplandor, es una mancha oscura alrededor.
  // En claro se marca con peso —una sombra de las que levantan— y los
  // resplandores de texto se quitan.
  for (const v of ["--halo", "--halo-fuerte", "--halo-texto", "--halo-oro", "--oro-tenue"]) {
    vale((pagina.match(new RegExp(v + ':', 'g')) || []).length >= 3,
      v + " esta en las tres paletas");
  }
  {
    const claro = pagina.slice(pagina.indexOf("html.claro{"));
    vale(/--halo-texto:none;/.test(claro),
      "en claro un resplandor de texto no existe, que sobre blanco no aporta nada");
    vale(/--halo:0 1px 3px rgba\(0,0,0,/.test(claro),
      "y el de una ficha es una sombra que la levanta, con desplazamiento");
  }
  vale(/\.mini-c\.tengo\{border-color:var\(--hot\);box-shadow:var\(--halo\)\}/.test(pagina),
    "la casilla que ya tienes usa el halo y no un resplandor escrito a mano");
  
  // UN HUECO VACIO NO ES UNA ILUSTRACION. El marco se queda oscuro porque la
  // ilustracion lo es; la carta que NO tienes no lleva nada dentro, y en claro
  // un cuadrado negro macizo pasa a ser lo que mas grita de la pantalla.
  vale(/\.mini-c:not\(\.falta\) \.mini-v/.test(pagina),
    "el marco solo se fija oscuro cuando de verdad hay algo que enseñar");
  vale(/\.perf-r:not\(\.no\)/.test(pagina), "y lo mismo el retrato de un perfil sin carta");
  vale(!/\.mini-v\{[^}]*background:#000/.test(pagina),
    "y su fondo sale de la paleta que le toque, no de un negro escrito a mano");
  vale(/html\.claro \.mini-c\.falta \.mini-v::after\{opacity:/.test(pagina),
    "las rayas de un hueco vacio se quedan tenues: no hay nada que texturizar");
  vale(/html\.claro \.mini-c\.falta \.mini-el\{filter:none\}/.test(pagina),
    "y su icono pierde la sombra, que estaba para despegarlo de una ilustracion");
  
  // El dorado de claro. #8a6a00 pasaba el contraste pero leia a verde oliva.
  vale(/--oro:#8a6000;/.test(pagina), "el dorado de claro es el calido, no el oliva");
  // Y el canal de una barra a cero tiene que seguir viendose como una barra.
  vale(/--surco:#d5d1c7;/.test(pagina), "el canal de las barras se ve aunque esten a cero");
}

console.log("\n--- los avisos al telefono ---");
{
  const paginaAv = readFileSync(join(RAIZ, "public/tcg/index.html"), "utf8");
  const esqAv = readFileSync(join(RAIZ, "schema.sql"), "utf8");
  const fuenteAv = readFileSync(join(RAIZ, "src/cumple.js"), "utf8").split("\r\n").join("\n");
  const push = readFileSync(join(RAIZ, "src/push.js"), "utf8").split("\r\n").join("\n");
  const obrero = readFileSync(join(RAIZ, "src/worker.js"), "utf8").split("\r\n").join("\n");
  const ajustes = readFileSync(join(RAIZ, "wrangler.jsonc"), "utf8");
  let sw = "";
  try { sw = readFileSync(join(RAIZ, "public/tcg/sw.js"), "utf8"); } catch {}

  // --- el aviso del sobre que se enciende solo ---
  //
  // Es el unico aviso que NO sale de que alguien haga algo: nadie toca nada,
  // simplemente llega la hora. Sin un reloj puesto no hay quien lo dispare, y
  // el fallo seria mudo —no da error, es que no llega nada—, asi que las tres
  // piezas se vigilan por separado.
  vale(/"triggers":\s*\{[\s\S]{0,200}?"crons":\s*\[\s*"0 \* \* \* \*"\s*\]/.test(ajustes),
    "hay un reloj puesto a la hora en punto");
  vale(/async scheduled\(evento, env, ctx\)/.test(obrero) &&
    /porLaHora\(env, evento\.scheduledTime\)/.test(obrero),
    "el Worker lo atiende, y con la hora PREVISTA, no la de llegada");
  vale(/export async function porLaHora\(env, ahora = Date\.now\(\)\)/.test(fuenteAv),
    "y porLaHora recibe esa hora en vez de mirar el reloj ella misma");

  // SOLO AL QUE SE LE QUEDA UNO. Dos o mas quiere decir que ya tenia alguno sin
  // abrir, y decirle "tienes un sobre" a quien tiene cuatro es ruido. Ademas se
  // limita solo: quien no los abre los acumula y deja de recibir avisos.
  vale(/if \(estado\.listos !== 1\) continue;/.test(fuenteAv),
    "solo se avisa a quien se le queda exactamente uno listo");

  // Y SOLO EL PRIMER PASO DE CADA RANURA. El reloj corre a la hora, pero desde
  // el 24 las ranuras van cada cuatro: sin esta ventana, el mismo sobre sin
  // abrir dispararia cuatro avisos seguidos.
  vale(/const VENTANA_AVISO = 15 \* 60 \* 1000;/.test(fuenteAv) &&
    /ahora - empiezaRanura\(ranuraDe\(ahora\)\) >= VENTANA_AVISO/.test(fuenteAv),
    "y solo en el primer paso del reloj despues de encenderse la ranura");
  {
    // La ventana se mira ANTES de preguntarle a la base: en el ritmo de cada
    // cuatro horas eso se salta tres de cada cuatro pasos sin gastar lecturas,
    // y la base anda al 78% de su tope.
    const trozo = fuenteAv.slice(fuenteAv.indexOf("export async function porLaHora"));
    const ventana = trozo.indexOf("VENTANA_AVISO");
    const consulta = trozo.indexOf("CUMPLE_DB.prepare");
    vale(ventana > 0 && consulta > 0 && ventana < consulta,
      "y esa ventana se mira antes de tocar la base, no despues");
  }
  // La consulta mira SOLO a quien tiene los avisos puestos: lo que cuesta crece
  // con cuantos los activan, no con cuantos invitados hay.
  vale(/WHERE u\.id IN \(SELECT usuario FROM avisos\)/.test(fuenteAv),
    "y solo se pregunta por quien tiene los avisos puestos");
  // Sin ctx a proposito: un cron que no espera se apaga a media tanda.
  vale(/await avisa\(env, null, u\.id, \{/.test(fuenteAv),
    "el reloj espera a que salgan los avisos, no los deja en el aire");

  // --- el aviso de los sobres de regalo ---
  vale(/async function adminSobres\(request, env, ctx\)/.test(fuenteAv) &&
    /adminSobres\(request, env, ctx\)/.test(fuenteAv),
    "regalar sobres avisa a quien los recibe");
  vale(/t: n === 1 \? 'Te regalaron un sobre' : 'Te regalaron ' \+ n \+ ' sobres'/.test(fuenteAv),
    "y el aviso dice cuantos, en singular o en plural");

  // --- la tabla ---
  vale(/CREATE TABLE IF NOT EXISTS avisos/.test(esqAv) &&
    /endpoint TEXT    PRIMARY KEY/.test(esqAv),
    "una base nueva ya nace con la tabla de avisos");
  // UNA FILA POR APARATO: la misma persona puede tener el juego en el telefono
  // y en el ordenador. Si la clave fuera el usuario, activarlos en el segundo
  // apagaria los del primero sin decirselo a nadie.
  vale(!/usuario  INTEGER NOT NULL PRIMARY KEY/.test(esqAv) &&
    /CREATE INDEX IF NOT EXISTS avisos_usuario/.test(esqAv),
    "y la clave es el aparato, no la persona");
  {
    const mig = readdirSync(join(RAIZ, "migraciones")).filter((f) => f.includes("avisos"));
    vale(mig.length === 1, "y la base que ya existia tiene su migracion");
    const t = mig.length ? readFileSync(join(RAIZ, "migraciones", mig[0]), "utf8") : "";
    vale(/CREATE TABLE IF NOT EXISTS avisos/.test(t), "que crea la tabla");
    vale(/ANTES de desplegar el worker nuevo/.test(t),
      "y dice que va antes del despliegue, que es el orden que no se puede equivocar");
  }

  // --- el cifrado ---
  // Esto es lo unico de todo el juego que, si se rompe, NO SE VE: el aviso
  // simplemente no llega y no hay error en ninguna parte. Asi que se cifra uno
  // de verdad y se abre con las claves de un navegador de mentira.
  {
    const parMio = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const miPub = new Uint8Array(await crypto.subtle.exportKey("raw", parMio.publicKey));
    const miAuth = crypto.getRandomValues(new Uint8Array(16));
    const b64t = (u) => Buffer.from(u).toString("base64url");

    const { cifra } = await import(pathToFileURL(join(RAIZ, "src/push.js")).href);
    const MENS = JSON.stringify({ t: "Te proponen un intercambio", c: "Fulano quiere la No.015 Barras" });
    const cuerpo = await cifra(b64t(miPub), b64t(miAuth), MENS);

    vale(cuerpo[20] === 65, "la clave efimera va entera en la cabecera del aviso");

    const junta = (...t) => { let n = 0; for (const x of t) n += x.length; const o = new Uint8Array(n); let i = 0; for (const x of t) { o.set(x, i); i += x.length; } return o; };
    const tx = (s) => new TextEncoder().encode(s);
    const hk = async (sal, ikm, info, bytes) => {
      const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
      return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: sal, info }, k, bytes * 8));
    };
    const sal = cuerpo.slice(0, 16);
    const suPub = cuerpo.slice(21, 21 + cuerpo[20]);
    const suya = await crypto.subtle.importKey("raw", suPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
    const comp = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: suya }, parMio.privateKey, 256));
    const ikm = await hk(miAuth, comp, junta(tx("WebPush: info"), new Uint8Array([0]), miPub, suPub), 32);
    const cek = await hk(sal, ikm, junta(tx("Content-Encoding: aes128gcm"), new Uint8Array([0])), 16);
    const non = await hk(sal, ikm, junta(tx("Content-Encoding: nonce"), new Uint8Array([0])), 12);
    const ll = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
    let claro = null;
    try { claro = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: non }, ll, cuerpo.slice(21 + cuerpo[20]))); } catch {}
    vale(claro !== null, "un aviso cifrado se abre con las claves del navegador");
    vale(claro !== null && claro[claro.length - 1] === 2,
      "y acaba en el 0x02 que dice que es el ultimo trozo; sin el, el aviso se tira entero");
    vale(claro !== null && new TextDecoder().decode(claro.slice(0, -1)) === MENS,
      "y lo que sale es LO MISMO que entro");

    const otro = await cifra(b64t(miPub), b64t(miAuth), MENS);
    vale(Buffer.from(cuerpo).toString("hex") !== Buffer.from(otro).toString("hex"),
      "dos avisos iguales no viajan iguales, que la clave efimera es por mensaje");
  }

  // --- el JWT ---
  {
    const { autoriza } = await import(pathToFileURL(join(RAIZ, "src/push.js")).href);
    const par = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const jwk = await crypto.subtle.exportKey("jwk", par.privateKey);
    const jwt = await autoriza("https://fcm.googleapis.com/fcm/send/xyz", jwk, "https://jrhm.studio");
    const p = jwt.split(".");
    vale(p.length === 3, "el JWT que firma los avisos tiene sus tres partes");
    const car = JSON.parse(Buffer.from(p[1], "base64url").toString());
    // Con la ruta entera en el aud, el servicio de push lo rechaza y no dice
    // por que: el aviso no llega y no hay nada que mirar.
    vale(car.aud === "https://fcm.googleapis.com", "y el aud es el ORIGEN, no la ruta entera");
    vale(!JSON.stringify(car).includes("@"), "y no lleva ningun correo dentro");
    const bien = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, par.publicKey,
      Buffer.from(p[2], "base64url"), new TextEncoder().encode(p[0] + "." + p[1]));
    vale(bien, "y la firma cuadra con la clave publica que se publica en la pagina");
  }

  // --- a donde se deja mandar ---
  // Un endpoint es una direccion a la que el worker hace POST. Sin esta lista,
  // cualquiera con sesion podria apuntar la suya y usar el sitio para mandar
  // peticiones a donde quisiera.
  vale(/const PUSH_BUENOS = \[/.test(fuenteAv) && /fcm\.googleapis\.com/.test(fuenteAv) &&
    /web\.push\.apple\.com/.test(fuenteAv),
    "solo se mandan avisos a los servicios de push de verdad");
  vale(/if \(u\.protocol !== 'https:'\) return false;/.test(fuenteAv),
    "y siempre cifrado");
  // Su propio usuario: este bloque corre el ultimo de todos y para entonces
  // las sesiones de mas arriba ya han pasado por media suite.
  const avi = await entra("avisos@ejemplo.test", "Avisa", 0);
  for (const [donde, codigo] of [
    ["https://fcm.googleapis.com/fcm/send/abc", 200],
    ["https://web.push.apple.com/abc", 200],
    ["https://ejemplo.com/recoge", 400],
    ["https://192.168.1.1/x", 400],
    ["http://fcm.googleapis.com/x", 400],
  ]) {
    const r = await avi("avisos", {
      endpoint: donde,
      p256dh: "BCibgZbM4-RBTx-ZCjhyS10RGABtsQuSwkJjHfLj3NOvwsTW8NqNF84tc5JRZYZOlrKEZeD-4BbfR7y1XfPgnp4",
      auth: "abcdefghijklmnop0123",
    });
    vale(r.status === codigo, "apuntarse desde " + donde + " contesta " + codigo + " (" + r.status + ")");
  }
  vale((await sinSesion("avisos", { endpoint: "https://fcm.googleapis.com/x" })).status === 401,
    "y sin sesion no se apunta nadie");

  // --- el service worker ---
  vale(sw.length > 0, "el service worker existe");
  vale(/addEventListener\('push'/.test(sw) && /showNotification/.test(sw),
    "y enseña el aviso que le llega");
  vale(/addEventListener\('notificationclick'/.test(sw) && /openWindow|focus\(\)/.test(sw),
    "y al tocarlo abre el juego");
  // NO TIENE MANEJADOR DE FETCH, y es a proposito. Un service worker que
  // cachea puede dejar a alguien clavado en una version vieja hasta que borre
  // los datos del navegador, y aqui se despliega varias veces al dia.
  vale(!/addEventListener\(['"]fetch['"]/.test(sw) && !/caches\./.test(sw),
    "y NO toca el fetch ni cachea nada, que dejaria a alguien clavado en una version vieja");

  // --- la pagina ---
  // VIVE EN EL DORSO DEL PERFIL, no en la botonera: es otra cosa tuya que se
  // configura una vez, como el nombre o el color. Lo mando ahi Rick el 23 dic.
  vale(/if\(ponAvisos\) ponAvisos\(dorso, mete\);/.test(paginaAv),
    "el control de avisos vive en el dorso del perfil");
  vale(!/id="avisos"/.test(paginaAv),
    "y ya no esta en la botonera");
  // El dorso se repinta ENTERO cada vez que se abre el perfil, asi que el
  // boton no existe al cargar: se crea cada vez. El estado (si hay
  // suscripcion) vive fuera y sobrevive a los repintados; si alguien lo mete
  // dentro de ponAvisos, al cerrar y abrir el perfil dira que no estan
  // puestos cuando si lo estan.
  {
    const donde = paginaAv.indexOf("var reg = null, suscripcion = null, ocupado = false;");
    const ponlo = paginaAv.indexOf("ponAvisos = function");
    vale(donde > 0 && ponlo > 0 && donde < ponlo,
      "y el estado sobrevive a que el perfil se repinte, porque vive fuera de ponAvisos");
  }
  // Mirarlo es asincrono: el perfil puede pintarse antes de saberlo.
  vale(/mirado\.then\(pinta\);/.test(paginaAv),
    "y se repinta cuando por fin se sabe si ya estaban activados");
  // El boton dice lo que pasa AL PULSARLO. Uno que ponga "ACTIVADOS" se lee
  // como si hubiera que pulsarlo para activar.
  // El boton NOMBRA LO QUE ACTIVA. Un "ACTIVAR" suelto no dice de que va, y
  // menos con un GUARDAR al lado en el mismo dorso. Rick, 23 dic: "el boton
  // solo dice activar o apagado, no hace referencia a que estas activando".
  vale(/boton\.textContent = suscripcion \? "APAGAR NOTIFICACIONES" : "ACTIVAR NOTIFICACIONES";/.test(paginaAv),
    "el boton nombra lo que activa, no solo que activa algo");
  // Y sin rotulo encima: los otros tres encabezan un campo que por si solo no
  // dice lo que es; este es un boton y se nombra a si mismo.
  vale(!/"AVISOS AL TELEFONO"/.test(paginaAv),
    "y sin rotulo encima, que repetirlo sobra");
  vale(/userVisibleOnly: true/.test(paginaAv),
    "cada aviso que llega se ve, que sin esa promesa no dan suscripcion");
  // El permiso se pide CON EL DEDO ENCIMA. Safari no lo acepta de otra forma,
  // y pedirlo al cargar es la manera mas rapida de que te digan que no para
  // siempre.
  vale(/boton\.addEventListener\("click", async function\(\)\{[\s\S]{0,2000}Notification\.requestPermission\(\)/.test(paginaAv),
    "y el permiso se pide al tocar el boton, nunca al cargar");
  vale(/dilo\(esIOS \? "ABRELO DESDE EL ICONO, NO DESDE SAFARI"/.test(paginaAv),
    "y en iPhone sin instalar lo dice, en vez de desaparecer sin explicar nada");
  // Una vez que se dice que no, el navegador NO VUELVE A PREGUNTAR.
  vale(/"LO BLOQUEASTE EN LOS AJUSTES DEL TELEFONO"/.test(paginaAv),
    "y si lo bloqueaste dice donde se arregla, que el cartel no vuelve a salir");

  // --- donde se avisa ---
  for (const [que, cuantos] of [["'Te proponen un intercambio'", 1], ["'Solicitud de amistad'", 1],
    ["'Te retaron a una batalla'", 1], ["'Intercambio hecho'", 1]]) {
    vale(fuenteAv.split(que).length - 1 === cuantos, "se avisa de: " + que);
  }
  // Decirle a alguien que le dijeron que no es una crueldad que no hace falta.
  vale(/if \(si\) \{\s*\n\s*await avisa\(env, ctx, id, \{/.test(fuenteAv),
    "un 'no' a una solicitud de amistad no se avisa");
  // En waitUntil: la pagina no puede quedarse esperando a un servicio ajeno.
  vale(/if \(ctx && ctx\.waitUntil\) ctx\.waitUntil\(tarea\);/.test(fuenteAv),
    "el envio no deja esperando a quien jugo");
  // 404 y 410 quieren decir que esa suscripcion ya no existe.
  vale(/if \(codigo === 404 \|\| codigo === 410\) muertos\.push/.test(fuenteAv),
    "y una suscripcion muerta se borra sola");
  vale(/sub: quienSoy/.test(push) && !/mailto:/.test(push),
    "y en los avisos no viaja ningun correo");
}


console.log("\n--- la loteria ---");
{
  const paginaL = readFileSync(join(RAIZ, "public/tcg/index.html"), "utf8");
  const esqL = readFileSync(join(RAIZ, "schema.sql"), "utf8");
  const fuenteL = readFileSync(join(RAIZ, "src/cumple.js"), "utf8").split("\r\n").join("\n");

  // --- el esquema ---
  for (const t of ["loteria_tablas", "loteria_salas", "loteria_dentro"]) {
    vale(new RegExp("CREATE TABLE IF NOT EXISTS " + t + " \\(").test(esqL), "existe la tabla " + t);
  }
  // El codigo es la llave de la sala: dos salas vivas con el mismo mandarian a
  // dos personas a partidas distintas.
  vale(/codigo  TEXT    NOT NULL UNIQUE/.test(esqL), "el codigo de sala es unico");
  // La tabla se COPIA al entrar. Sin la copia, un trueque hecho fuera deja un
  // agujero en una partida en marcha.
  vale(/CREATE TABLE IF NOT EXISTS loteria_dentro \([\s\S]{0,400}?tabla   TEXT    NOT NULL/.test(esqL),
    "y la tabla de cada quien se copia dentro de la sala, no se consulta");
  vale(/PRIMARY KEY \(sala, usuario\)/.test(esqL), "y nadie puede estar dos veces en la misma sala");

  // LA COMA DE usuarios. Esto no es de la loteria, pero se descubrio armandola
  // y el fallo era mudo: faltaba la coma despues de "avatar TEXT", asi que
  // SQLite leia "avatar" con tipo "TEXT color TEXT" y la columna color NO
  // EXISTIA en una base creada de cero. Produccion no se entero porque el
  // CREATE TABLE IF NOT EXISTS no se ejecuta nunca con la tabla ya hecha, pero
  // el esquema habia dejado de poder reconstruir la base, que es para lo que
  // esta. Se comprueba contando columnas de verdad, no buscando la coma.
  {
    const cuerpo = esqL.match(/CREATE TABLE IF NOT EXISTS usuarios \(([\s\S]*?)\n\);/)[1]
      .split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    const columnas = cuerpo.split(",").map((c) => c.trim().split(/\s+/)[0]).filter(Boolean);
    vale(columnas.includes("avatar") && columnas.includes("color"),
      "avatar y color son dos columnas de usuarios, no una pegada a la otra");
  }

  // --- LA BARAJA, QUE ESTA DOS VECES ---
  //
  // Es la guarda mas importante de esta seccion. La misma funcion vive en
  // src/cumple.js y en la pagina, y tiene que dar EXACTAMENTE lo mismo: si se
  // separan, el servidor y los telefonos dejan de coincidir en quien gano y el
  // fallo no da error en ninguna parte, simplemente cada uno enseña un ganador
  // distinto. Se recorta contando llaves y no con un patron, que un patron se
  // para en la primera llave suelta y corta la funcion a medias.
  function sacaBaraja(t) {
    const i = t.indexOf("function barajaDe(semilla, nums) {");
    if (i < 0) return null;
    let n = 0;
    for (let j = t.indexOf("{", i); j < t.length; j++) {
      if (t[j] === "{") n++;
      else if (t[j] === "}") { n--; if (n === 0) return t.slice(i, j + 1); }
    }
    return null;
  }
  const barajaSrv = sacaBaraja(fuenteL);
  const barajaPag = sacaBaraja(paginaL);
  const mismaLetra = (t) => (t || "").replace(/\r/g, "").split("\n").map((l) => l.trim()).join("\n");
  vale(!!barajaSrv && !!barajaPag, "barajaDe esta en el servidor y en la pagina");
  vale(mismaLetra(barajaSrv) === mismaLetra(barajaPag),
    "y las DOS COPIAS son la misma letra por letra, que si no cada uno canta otra baraja");
  // Math.random daria una baraja distinta en cada telefono.
  vale(/Math\.imul/.test(barajaSrv) && !/Math\.random/.test(barajaSrv),
    "y no usa Math.random, que no se puede repetir en otro aparato");

  // Que de verdad baraja: permutacion, no sorteo con reemplazo.
  {
    const hacer = new Function("return " + barajaSrv)();
    const nums = Array.from({ length: 48 }, (_, i) => String(i + 1).padStart(3, "0"));
    const a = hacer("semilla-de-prueba", nums);
    const b = hacer("semilla-de-prueba", nums);
    const c = hacer("otra-semilla", nums);
    vale(a.length === 48 && new Set(a).size === 48, "la baraja sale entera y sin repetidas");
    vale(JSON.stringify(a) === JSON.stringify(b), "la misma semilla da la misma baraja");
    vale(JSON.stringify(a) !== JSON.stringify(c), "y otra semilla da otra");
    vale(JSON.stringify(a) !== JSON.stringify(nums), "y no devuelve el monton tal cual");
  }

  // EL EMPATE LO GANAN LOS DOS. Llenar la tabla en el mismo cante es empatar,
  // y esto lo desempataba por el id mas bajo, que es la cuenta mas antigua del
  // sitio: quien se registro primero ganaba TODOS los empates y desde fuera no
  // habia manera de verlo. Y no es un caso raro de pizarra: en la PRIMERA
  // partida de verdad las dos tablas se llenaron con la ultima carta del
  // monton, la misma para las dos, y el final le dio la loteria a una sola.
  vale(!/d\.usuario < mejor\.usuario/.test(fuenteL) && !/g\.id < mejor\.id/.test(paginaL),
    "ya no se desempata por el id mas bajo, ni en el servidor ni en la pagina");
  vale(/ganan\.push\(d\.usuario\);/.test(fuenteL) && /ultima === cuando\)/.test(fuenteL),
    "el servidor mete en la lista a todo el que llena en el mismo cante");
  vale(/ganan\.push\(g\.id\);/.test(paginaL) && /ultimo === cuando\)/.test(paginaL),
    "y la pagina hace lo mismo con su copia");
  // Lo que no puede depender de quien pregunta antes es QUIEN CIERRA la sala:
  // la columna gana guarda un solo id, y es ganan[0].
  vale(/ganan\.sort\(\(a, b\) => a - b\);/.test(fuenteL),
    "la lista sale ordenada, para que no dependa del orden de las filas");
  vale(/\.bind\(\s*fin\.ganan\[0\],/.test(fuenteL),
    "y es ganan[0] el que se guarda como el que cerro la sala");
  vale(/JSON\.stringify\(fin\.ganan\)/.test(fuenteL),
    "y la lista entera va a su propia columna, que si sabe decir si empataron");

  // UNA PARTIDA ACABADA SE LEE, NO SE VUELVE A JUGAR.
  //
  // Esto se recalculaba cada vez, y el recalculo le ganaba a lo guardado. La
  // pieza que faltaba es que el monton NO se guarda: se arma con las series
  // abiertas, asi que crece con el catalogo. Comprobado contra la base de
  // produccion: la partida 10, seis personas, ganada en el cante 38 con las
  // 48 cartas de entonces, se recalcula hoy con 55 como un triple empate en
  // el 52. El resultado de una partida no puede cambiar tres dias despues.
  vale(!/if \(fin\) ganan = fin\.ganan;/.test(fuenteL),
    "una sala acabada ya no se recalcula");
  vale(/const lista = leeLista\(sala\.ganaron\);/.test(fuenteL) &&
    /if \(lista\.length\) ganan = lista;/.test(fuenteL),
    "sino que se lee lo que quedo escrito");
  vale(/else if \(sala\.gana !== null && sala\.gana !== undefined\) ganan = \[sala\.gana\];/.test(fuenteL),
    "y las de antes de la columna se quedan con su gana, que es el que fue");
  vale(/else if \(sala\.estado === 'jugando' && sala\.arranca && vista\.semilla\)/.test(fuenteL),
    "la baraja solo se rehace mientras la partida esta en marcha");

  // --- Y CORRIENDO LAS DOS COPIAS SOBRE UN EMPATE ARMADO A MANO ---
  //
  // Las guardas de arriba miran la letra. Esta corre de verdad resuelveSala y
  // quienGana sobre el mismo empate y compara lo que devuelven, que es la
  // unica forma de saber que los dos lados cuentan igual.
  {
    const sacaFn = (t, firma) => {
      const i = t.indexOf(firma);
      if (i < 0) return null;
      let n = 0;
      for (let j = t.indexOf("{", i); j < t.length; j++) {
        if (t[j] === "{") n++;
        else if (t[j] === "}") { n--; if (n === 0) return t.slice(i, j + 1); }
      }
      return null;
    };
    const srvSrc = sacaFn(fuenteL, "function resuelveSala(semilla, monton, dentro) {");
    const pagSrc = sacaFn(paginaL, "function quienGana(sala){");
    vale(!!srvSrc && !!pagSrc, "resuelveSala y quienGana se recortan enteras");
    const hacer2 = new Function("return " + barajaSrv)();
    const leeL = (t) => { try { const v = JSON.parse(t || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
    const resuelve = new Function("barajaDe", "leeLista", "LOTERIA_HUECOS", "return " + srvSrc)(hacer2, leeL, 16);
    const enLaPagina = new Function("barajaDe", "HUECOS", "return " + pagSrc)(hacer2, 16);

    const nums2 = Array.from({ length: 48 }, (_, i) => String(i + 1).padStart(3, "0"));
    const sem = "empate-de-prueba";
    const bb = hacer2(sem, nums2);
    // Dos tablas con las MISMAS dieciseis cartas en distinto orden se llenan
    // por fuerza en el mismo cante. Y una tercera que cambia la ultima por la
    // siguiente llena un cante mas tarde.
    const llena = bb.slice(0, 16);
    const tarde = bb.slice(0, 15).concat([bb[16]]);
    const dentro2 = [
      { usuario: 7, tabla: JSON.stringify(llena.slice().reverse()) },
      { usuario: 1, tabla: JSON.stringify(llena) },
      { usuario: 9, tabla: JSON.stringify(tarde) },
    ];
    const r = resuelve(sem, nums2, dentro2);
    vale(!!r && r.cuando === 15, "el servidor ve que esas tablas se llenan en el cante quince");
    vale(JSON.stringify(r.ganan) === "[1,7]",
      "y GANAN LAS DOS, no solo la del id mas bajo (" + JSON.stringify(r && r.ganan) + ")");
    const p = enLaPagina({ semilla: sem, monton: nums2, gente: dentro2.map((d) => ({ id: d.usuario, tabla: JSON.parse(d.tabla) })) });
    vale(!!p && p.cuando === r.cuando && JSON.stringify(p.ganan) === JSON.stringify(r.ganan),
      "y la pagina saca EXACTAMENTE lo mismo con su propia copia");

    // Y al reves: el id mas bajo no gana por serlo. Si llena un cante despues,
    // pierde. Era justo lo que no pasaba.
    const tempranoEl9 = resuelve(sem, nums2, [
      { usuario: 1, tabla: JSON.stringify(tarde) },
      { usuario: 9, tabla: JSON.stringify(llena) },
    ]);
    vale(JSON.stringify(tempranoEl9.ganan) === "[9]",
      "y el id mas bajo pierde si llena despues, que para eso esta el cante");
    // Una carta que no se canta nunca deja esa tabla fuera, no la da por buena.
    const conCartaRara = resuelve(sem, nums2, [
      { usuario: 1, tabla: JSON.stringify(llena.slice(0, 15).concat(["999"])) },
      { usuario: 9, tabla: JSON.stringify(tarde) },
    ]);
    vale(JSON.stringify(conCartaRara.ganan) === "[9]",
      "y una tabla con una carta que no esta en el monton queda fuera");
  }

  // --- LAS TRES FIGURAS ---
  //
  // Chorro, cuatro esquinas y centrito. No ganan la partida: quedan escritas.
  // Aqui se corren las DOS copias, la del worker y la de la pagina, sobre la
  // misma baraja armada a mano, porque una figura que el telefono canta y el
  // servidor no apunta seria peor que no tenerlas.
  {
    const sacaFn = (t, firma) => {
      const i = t.indexOf(firma);
      if (i < 0) return null;
      let n = 0;
      for (let j = t.indexOf("{", i); j < t.length; j++) {
        if (t[j] === "{") n++;
        else if (t[j] === "}") { n--; if (n === 0) return t.slice(i, j + 1); }
      }
      return null;
    };
    const cuadroSrv = sacaFn(fuenteL, "function cuadroDe(huecos)");
    const cuadroPag = sacaFn(paginaL, "function cuadroDe(huecos)");
    vale(!!cuadroSrv && !!cuadroPag, "el worker y la pagina tienen cada uno su cuadro");
    const cuadro = new Function("return " + cuadroSrv)()(16);
    const cuadro2 = new Function("return " + cuadroPag)()(16);
    vale(JSON.stringify(cuadro) === JSON.stringify(cuadro2),
      "y los dos dibujan EXACTAMENTE el mismo cuadro");

    vale(cuadro && cuadro.lado === 4, "una tabla de dieciseis es un cuadrado de lado cuatro");
    vale(cuadro.lineas.length === 10,
      "con diez lineas: cuatro filas, cuatro columnas y las dos diagonales (" + cuadro.lineas.length + ")");
    vale(new Set(cuadro.lineas.map((l) => l.join())).size === 10, "sin ninguna repetida");
    vale(cuadro.lineas.every((l) => l.length === 4), "y todas de cuatro huecos");
    // "En cualquier direccion" incluye las diagonales: si no, un chorro en
    // diagonal se queda sin cantar y es el mas vistoso de los tres.
    vale(cuadro.lineas.some((l) => l.join() === "0,5,10,15") &&
      cuadro.lineas.some((l) => l.join() === "3,6,9,12"),
      "las dos diagonales cuentan, que para eso es en cualquier direccion");
    vale(JSON.stringify(cuadro.esquinas) === "[0,3,12,15]",
      "las esquinas son las cuatro esquinas de verdad (" + cuadro.esquinas + ")");
    vale(JSON.stringify(cuadro.centro) === "[5,6,9,10]",
      "y el centrito los cuatro de enmedio (" + cuadro.centro + ")");
    // Con los doce huecos de antes no habia centrito posible. Si alguien
    // vuelve a cambiar el numero, esto devuelve null y no hay figuras, que es
    // mejor que unas esquinas que no esten en las esquinas.
    const hazCuadro = new Function("return " + cuadroSrv)();
    vale(hazCuadro(12) === null, "con doce huecos no hay figuras, porque no es un cuadrado");
    vale(hazCuadro(9) === null, "ni con nueve, que es cuadrado pero sin cuatro de enmedio");

    // Y ahora las dos copias corriendo sobre una partida armada a mano.
    const barSrv = sacaFn(fuenteL, "function barajaDe(semilla, nums)");
    const haz = new Function("return " + barSrv)();
    const saleSrv = sacaFn(fuenteL, "function cuandoSale(tabla, donde, huecos)");
    const salePag = sacaFn(paginaL, "function cuandoSale(tabla, donde, huecos)");
    const figSrv = sacaFn(fuenteL, "function figurasDe(semilla, monton, dentro, hasta)");
    const figPag = sacaFn(paginaL, "function figurasDe(sala, hasta)");
    vale(!!saleSrv && !!salePag && !!figSrv && !!figPag, "y cada uno su cuenta de figuras");
    const leeL = (t) => { try { const v = JSON.parse(t || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
    // CADA UNO CON EL SUYO. El worker busca el cante en un Map y la pagina en
    // un objeto, que es como estan escritas las dos copias de toda la loteria.
    // Darle el del worker a la pagina revienta con "donde.get is not a
    // function", que es justo lo que paso al escribir esta prueba.
    const figuras = new Function(
      "barajaDe", "leeLista", "LOTERIA_HUECOS", "cuadroDe", "cuandoSale", "return " + figSrv
    )(haz, leeL, 16, hazCuadro, new Function("return " + saleSrv)());
    const enLaPag = new Function(
      "barajaDe", "HUECOS", "cuadroDe", "cuandoSale", "FIGURAS", "return " + figPag
    )(haz, 16, hazCuadro, new Function("return " + salePag)(),
      [["chorro", "CHORRO"], ["esquinas", "4 ESQUINAS"], ["centro", "CENTRITO"]]);

    const nums3 = Array.from({ length: 55 }, (_, i) => String(i + 1).padStart(3, "0"));
    const sem3 = "figuras-de-prueba";
    const b3 = haz(sem3, nums3);
    // Uno con la baraja en orden: su primera fila se llena en el cante 3, el
    // centrito en el 10 y llena entera en el 15.
    const enOrden = b3.slice(0, 16);
    // Y otro con las esquinas puestas en las cuatro primeras que se cantan.
    const porEsquinas = new Array(16);
    [0, 3, 12, 15].forEach((p, i) => { porEsquinas[p] = b3[i]; });
    [5, 6, 9, 10].forEach((p, i) => { porEsquinas[p] = b3[4 + i]; });
    [1, 2, 4, 7, 8, 11, 13, 14].forEach((p, i) => { porEsquinas[p] = b3[8 + i]; });
    porEsquinas[14] = b3[40];
    const mesa = [
      { usuario: 1, tabla: JSON.stringify(enOrden) },
      { usuario: 2, tabla: JSON.stringify(porEsquinas) },
    ];
    const f = figuras(sem3, nums3, mesa, 15);
    vale(f.chorro && JSON.stringify(f.chorro.q) === "[1]" && f.chorro.c === 3,
      "el chorro es del que llena una linea antes (" + JSON.stringify(f.chorro) + ")");
    vale(f.esquinas && JSON.stringify(f.esquinas.q) === "[2]" && f.esquinas.c === 3,
      "las esquinas, del que las tiene en las cuatro primeras (" + JSON.stringify(f.esquinas) + ")");
    vale(f.centro && JSON.stringify(f.centro.q) === "[2]" && f.centro.c === 7,
      "y el centrito igual, cada figura por su cuenta (" + JSON.stringify(f.centro) + ")");
    const enPag = enLaPag({ semilla: sem3, monton: nums3, gente: mesa.map((d) => ({ id: d.usuario, tabla: JSON.parse(d.tabla) })) }, 15);
    vale(JSON.stringify(enPag) === JSON.stringify(f),
      "y la pagina saca EXACTAMENTE lo mismo con su propia copia");

    // LA PARTIDA SE PARA DONDE ALGUIEN LLENA. Las esquinas del primero caen
    // en el 15, que es justo cuando llena; un cante antes no han caido.
    const corto = figuras(sem3, nums3, [mesa[0]], 14);
    vale(corto.esquinas === null,
      "una figura que caeria despues del final no se apunta, porque no paso");
    vale(corto.chorro && corto.chorro.c === 3, "y las de antes del final si");

    // Empatar una figura la gana los dos, igual que empatar la partida.
    const gemelas = figuras(sem3, nums3, [
      { usuario: 5, tabla: JSON.stringify(enOrden) },
      { usuario: 3, tabla: JSON.stringify(enOrden.slice()) },
    ], 15);
    vale(gemelas.chorro && JSON.stringify(gemelas.chorro.q) === "[3,5]",
      "dos tablas iguales hacen la figura a la vez y la ganan las dos, ordenadas (" +
      JSON.stringify(gemelas.chorro.q) + ")");

    // Una tabla con una carta que no se canta nunca no hace esa figura.
    const rota = figuras(sem3, nums3, [
      { usuario: 1, tabla: JSON.stringify(["999"].concat(enOrden.slice(1))) },
    ], 40);
    vale(rota.esquinas === null, "y una carta que no esta en el monton deja la figura sin hacer");
  }

  // --- QUE SE GUARDAN, Y EN LA MISMA ESCRITURA ---
  //
  // Toda la partida es UNA escritura, la que cierra la sala. Si las figuras
  // fueran a otra, una partida podria quedarse con ganador y sin figuras.
  vale(/figuras = figurasDe\(sala\.semilla, monton, dentro, fin\.cuando\);/.test(fuenteL),
    "las figuras se sacan con el cante que acaba la partida");
  vale(/SET estado = 'hecha', gana = \?, ganaron = \?, /.test(fuenteL) &&
    /chorro = \?, esquinas = \?, centro = \?, movida = \?/.test(fuenteL),
    "y se escriben en el MISMO update que el ganador, que corre una sola vez");
  vale(/WHERE id = \? AND gana IS NULL/.test(fuenteL),
    "y ese update sigue sin poder correr dos veces");
  vale(/figuras: leeFigura\(sala\.chorro\)|chorro: leeFigura\(sala\.chorro\)/.test(fuenteL),
    "una sala acabada devuelve las figuras que guardo");
  {
    const mig = readFileSync(join(RAIZ, "migraciones/2026-12-30-loteria-figuras.sql"), "utf8");
    // schema.sql tiene finales de linea MEZCLADOS, asi que la columna se busca
    // dentro del CREATE TABLE y no por el principio de una linea.
    const esq = readFileSync(join(RAIZ, "schema.sql"), "utf8");
    const i = esq.indexOf("CREATE TABLE IF NOT EXISTS loteria_salas");
    const bloque = i < 0 ? "" : esq.slice(i, esq.indexOf("\n);", i));
    for (const col of ["ganaron", "chorro", "esquinas", "centro", "ronda"]) {
      vale(new RegExp("ALTER TABLE loteria_salas ADD COLUMN\\s+" + col + "\\b").test(mig),
        "la migracion anade " + col);
      vale(new RegExp("\\s" + col + "\\s+(TEXT|INTEGER)").test(bloque),
        "y schema.sql la trae tambien, para una base nueva (" + col + ")");
    }
  }

  // --- OTRA RONDA EN LA MISMA SALA ---
  //
  // Acabar obligaba a cerrar, abrir otra, pasar un codigo nuevo y que los ocho
  // volvieran a entrar, que es mas trabajo que la partida.
  vale(/async function otraSala\(request, env\)/.test(fuenteL), "se puede empezar otra ronda");
  vale(/if \(sala\.host !== usuario\.id\) return mal\('Solo quien abrio la sala puede empezar otra ronda\.'\);/.test(fuenteL),
    "solo el host, como para empezar la primera");
  vale(/if \(sala\.estado !== 'hecha'\) return mal\('Esa partida no ha acabado\.'\);/.test(fuenteL),
    "y solo con la partida acabada, que si no se cortaria a media");
  // La semilla NUEVA es lo que hace que sea otra partida: con la misma, la
  // segunda ronda cantaria lo mismo en el mismo orden y ganaria el mismo.
  vale(/SET estado = 'abierta', semilla = \?, arranca = NULL,/.test(fuenteL),
    "la ronda nueva lleva semilla nueva");
  vale(/gana = NULL, ganaron = NULL, chorro = NULL, esquinas = NULL, centro = NULL,/.test(fuenteL),
    "y se limpia el resultado de la anterior, las figuras incluidas");
  vale(/ronda = ronda \+ 1, movida = \? WHERE id = \? AND estado = 'hecha'/.test(fuenteL),
    "la ronda sube, y el WHERE impide que dos toques del host partan la mesa");
  // Lo que NO se toca: quien esta dentro. En una loteria la tabla es tuya para
  // la noche, y ademas volver a comprobarla contra una coleccion que pudo
  // cambiar por un trueque dejaria a alguien fuera a media mesa.
  vale(!/DELETE FROM loteria_dentro/.test(fuenteL.slice(fuenteL.indexOf("async function otraSala"), fuenteL.indexOf("async function otraSala") + 2000)),
    "y nadie se levanta de la mesa: la gente y sus tablas se quedan");
  vale(/ruta === 'loteria-otra' && post/.test(fuenteL), "con su ruta");
  vale(/manda\("loteria-otra", \{\}\)/.test(paginaL), "y el boton que la llama");
  vale(/bot\("JUGAR OTRA"/.test(paginaL), "que dice JUGAR OTRA");
  vale(/finVisto = null;/.test(paginaL) && /sonoFin = false;/.test(paginaL),
    "y limpia los dos cerrojos del final, o la ronda nueva saldria muda");

  // --- EL MARCADOR DE LA MESA ---
  //
  // Lo que lleva cada quien en la sala contando todas las rondas. Lo caro de
  // un marcador es leerlo, no escribirlo: va en loteria_dentro, que ya se lee
  // entera en cada vista de la sala, asi que no cuesta NINGUNA lectura mas.
  // En su propia tabla costaria una consulta por refresco de antesala, con
  // ocho filas cada vez, y la base anda al 78% de su tope de lecturas al dia.
  {
    const mig = readFileSync(join(RAIZ, "migraciones/2026-12-30-loteria-marcador.sql"), "utf8");
    const esq = readFileSync(join(RAIZ, "schema.sql"), "utf8");
    const i = esq.indexOf("CREATE TABLE IF NOT EXISTS loteria_dentro");
    const bloque = i < 0 ? "" : esq.slice(i, esq.indexOf("\n);", i));
    for (const col of ["loterias", "chorros", "esquinas", "centros"]) {
      vale(new RegExp("ALTER TABLE loteria_dentro ADD COLUMN\\s+" + col + "\\b").test(mig),
        "la migracion del marcador anade " + col);
      vale(new RegExp("\\s" + col + "\\s+INTEGER NOT NULL DEFAULT 0").test(bloque),
        "y schema.sql la trae, a cero y sin nulos (" + col + ")");
    }
    // Van en loteria_dentro y no en una tabla aparte: eso es lo que las hace
    // gratis de leer. Si alguien las mueve, esto se entera.
    vale(!/CREATE TABLE[^;]*loteria_marcador/.test(esq),
      "y no hay una tabla aparte para el marcador, que seria una lectura por refresco");
    vale(/SELECT d\.usuario, d\.tabla, d\.loterias, d\.chorros, d\.esquinas, d\.centros, /.test(fuenteL),
      "el marcador viene en la consulta que ya se hacia");
  }

  // Y SE SUMA UNA SOLA VEZ. Al acabarse la partida preguntan los ocho a la
  // vez y los ocho leyeron la sala sin cerrar, asi que los ocho entran en el
  // if. El unico que cambia algo es el primero, por el gana IS NULL. Sin mirar
  // si cambio algo, una sola lotería se apuntaria ocho veces.
  vale(/const cerro = await db/.test(fuenteL), "se mira si el cierre cambio algo de verdad");
  vale(/if \(cerro\.meta\.changes\) \{/.test(fuenteL),
    "y solo quien cerro suma al marcador");
  vale(/const suma = await sumaMarcador\(db, sala\.id, fin\.ganan, figuras\);/.test(fuenteL),
    "con los que llenaron y las figuras de esa ronda");
  vale(/sumaALaVista\(vista\.gente, suma\);/.test(fuenteL),
    "y lo sumado entra tambien en la respuesta, que se armo ANTES de sumar");
  // Nunca bajan y no se borran al empezar otra ronda: eso es justo lo que las
  // hace el marcador de la noche y no el resultado de la ultima partida.
  vale(!/loterias = 0|chorros = 0|esquinas = 0|centros = 0/.test(fuenteL),
    "el marcador no se pone a cero en ningun sitio del worker");
  vale(!/loterias = loterias -|chorros = chorros -/.test(fuenteL), "y no baja nunca");

  // --- Y LAS CUENTAS, CORRIDAS DE VERDAD ---
  {
    const sacaFn = (t, firma) => {
      const i = t.indexOf(firma);
      if (i < 0) return null;
      let n = 0;
      for (let j = t.indexOf("{", i); j < t.length; j++) {
        if (t[j] === "{") n++;
        else if (t[j] === "}") { n--; if (n === 0) return t.slice(i, j + 1); }
      }
      return null;
    };
    const src = sacaFn(fuenteL, "async function sumaMarcador(db, sala, ganan, figuras)");
    vale(!!src, "se puede sacar el que suma y correrlo");
    const suma = new Function("return " + src)();
    // Una base de mentira que solo apunta lo que se le manda escribir.
    const apuntes = [];
    const db = {
      prepare: () => ({ bind: (...a) => a }),
      batch: (qs) => { apuntes.push(...qs); return Promise.resolve([]); },
    };
    const corre = async (ganan, figuras) => {
      apuntes.length = 0;
      await suma(db, 7, ganan, figuras);
      // [loterias, chorros, esquinas, centros, sala, usuario]
      return apuntes.map((a) => a[5] + ":" + a.slice(0, 4).join("")).sort().join(" ");
    };
    const nada = { chorro: null, esquinas: null, centro: null };

    vale(await corre([3], nada) === "3:1000",
      "quien llena la tabla suma una loteria y nada mas");
    vale(await corre([3], { chorro: { q: [4], c: 2 }, esquinas: { q: [3], c: 9 }, centro: null }) ===
      "3:1010 4:0100",
      "cada figura va a quien la hizo, y en la misma escritura");
    // Empatar suma a los dos: si no, el empate le quitaria la lotería a uno.
    vale(await corre([3, 4], { chorro: { q: [3, 4], c: 2 }, esquinas: null, centro: null }) ===
      "3:1100 4:1100",
      "un empate lo suman los dos, tanto la partida como la figura");
    // Una figura que no cayo no suma a nadie.
    vale(await corre([3], { chorro: null, esquinas: null, centro: { q: [3], c: 5 } }) === "3:1001",
      "y una figura que no se hizo no suma a nadie");
    // Una sola escritura por persona, aunque se lleve las cuatro cosas.
    vale(await corre([3], { chorro: { q: [3], c: 1 }, esquinas: { q: [3], c: 2 }, centro: { q: [3], c: 3 } }) ===
      "3:1111",
      "y quien se lleva las cuatro se escribe UNA vez, no cuatro");
    apuntes.length = 0;
    await suma(db, 7, [], nada);
    vale(apuntes.length === 0, "una ronda sin nada que apuntar no escribe nada");
  }

  // --- EN PANTALLA ---
  vale(/function rejillaMarcador\(sala\)/.test(paginaL), "el marcador se pinta");
  vale(/\[.loterias., .LOTERIA.\], \[.chorros., .CHORRO.\]/.test(paginaL) &&
    /\[.esquinas., .ESQUINAS.\], \[.centros., .CENTRITO.\]/.test(paginaL),
    "con las cuatro columnas y su nombre entero");
  // Las cabeceras no caben solas: la fuente es monoespaciada y cada una mide
  // sus letras por 6.48px. Medido en el navegador: LOTERIA 45.4, CHORRO 38.9,
  // ESQUINAS y CENTRITO 51.8. Si alguien estrecha una columna, se sale.
  {
    const anchos = (paginaL.match(/\.lot-marca\{display:grid;grid-template-columns:1fr ([^;]+);/) || [])[1];
    vale(!!anchos, "y las columnas llevan ancho a mano (" + anchos + ")");
    const px = (anchos || "").split(" ").map((t) => Number(t.replace("px", "")));
    const pide = [45.4, 38.9, 51.8, 51.8];
    vale(px.length === 4 && px.every((w, i) => w >= pide[i]),
      "y cada una cabe su palabra sin partirla (" + px.join("/") + " para " + pide.join("/") + ")");
  }
  vale(/n\.textContent = g\.nombre;/.test(paginaL),
    "los nombres con textContent, que los escribe cada quien");
  vale(/return \(mb\.loterias \|\| 0\) - \(ma\.loterias \|\| 0\) \|\| fb - fa \|\|/.test(paginaL),
    "ordenado por loterias y luego por figuras, que para eso es un marcador");
  // En la primera ronda el marcador repetiria palabra por palabra lo que acaba
  // de decir el final de la partida.
  vale(/function hayMesa\(sala\)\{ return \(sala\.ronda \|\| 1\) > 1; \}/.test(paginaL),
    "y no sale hasta la segunda ronda");
  vale(/titulo\("LA MESA, EN " \+ sala\.ronda \+ " RONDAS"\)/.test(paginaL),
    "al final de la partida");
  vale(/titulo\("LA MESA, EN " \+ \(sala\.ronda - 1\) \+ " RONDAS"\)/.test(paginaL),
    "y en la antesala, donde cuentan las rondas YA jugadas, que es una menos");

  // Y la pantalla final tiene que PINTARLO. De poco sirve que el servidor
  // mande los dos ids si el final sigue buscando uno solo.
  vale(/var mia = ganan\.indexOf\(miId\(\)\) >= 0;/.test(paginaL),
    "el final mira si estas en la lista, no si eres EL ganador");
  vale(/\(gana \|\| \[\]\)\.indexOf\(g\.id\) >= 0 \? " es-gana" : ""/.test(paginaL),
    "y la tira pinta de verde a cada uno de los que ganaron");
  vale(/if\(ganan\.indexOf\(g\.id\) >= 0\)\{ e\.textContent = "GANA"; return; \}/.test(paginaL),
    "y les pone GANA a todos, no solo al primero");
  vale(/ganan\.length > 1 \? "EMPATE"/.test(paginaL),
    "y cuando no eres tu, el cartel dice EMPATE en vez de dar un ganador unico");

  // --- lo que hace que esto no cueste lecturas ---
  //
  // La sala guarda semilla y hora, NO el cante. Si alguien mete una columna de
  // "carta cantada" vuelven las ocho lecturas cada dos segundos.
  vale(!/loteria_salas[\s\S]{0,600}?cantada|loteria_salas[\s\S]{0,600}?carta   TEXT/.test(esqL),
    "la sala no guarda que carta ha salido: guarda la semilla y la hora");
  // Y durante la partida la pagina NO sondea: solo corre un reloj local.
  vale(/tic = setInterval\(function\(\)\{ if\(actualiza\) actualiza\(\); \}, 250\)/.test(paginaL),
    "durante la partida solo corre un reloj local, que no pregunta nada");
  vale(/reloj = setInterval\(function\(\)\{ refresca\(false\); \}, 3000\)/.test(paginaL),
    "y solo se sondea en la antesala, cada tres segundos");

  // para() NO puede cancelar la peticion del final. Lo hacia, y como pinta()
  // llama a ritmo() -> para() justo DESPUES de que pintaPartida la programara,
  // la mataba y la bandera impedia reprogramarla: la partida se quedaba en el
  // tablero para siempre, sin ganador. Pasaba siempre que se repintaba despues
  // del cante que la gana, que es justo lo que hace el reintento.
  {
    const cuerpoPara = paginaL.match(/function para\(\)\{([\s\S]*?)\n  \}/);
    vale(!!cuerpoPara && !/unaMas/.test(cuerpoPara[1]),
      "para() no cancela la peticion del final, que la mataba antes de salir");
  }
  vale(/if\(unaMas\)\{ clearTimeout\(unaMas\); unaMas = null; \}\s*\n\s*pedidoFinal = false;/.test(paginaL),
    "y esa peticion solo la tira quien cierra el panel");

  // --- EL SONIDO DE LA PARTIDA ---
  //
  // La partida era muda: se canta una carta cada dos segundos y medio y lo
  // unico que sonaba en toda la loteria eran los botones. Y como la tabla se
  // tapa sola, sin sonido no habia nada que te dijera que acaba de salir una
  // tuya si no estabas mirando los dieciseis huecos a la vez.
  vale(/blip\("canta"\)/.test(paginaL), "cada carta cantada suena");
  vale(/else if\(miaEsta\) blip\("tapa"\);/.test(paginaL),
    "y una que es TUYA suena distinto, que es lo que se viene a oir");
  vale(/if\(miFaltan === 1 && ultimoFaltan !== 1\) blip\("cerca"\);/.test(paginaL),
    "y quedarte a una tiene su propio aviso");
  // En LUGAR de tapar, no despues: solo bajas a una tapando la onceava, asi
  // que los dos caen siempre en el mismo cante y sonarian uno encima del otro.
  vale(/blip\("cerca"\);\s+else if\(miaEsta\)/.test(paginaL),
    "y suena en lugar del de tapar, no encima");
  vale(/blip\(mia \? "listo" : "pierde"\)/.test(paginaL),
    "y el final suena ganes o no, que perder era mudo");

  // La PRIMERA pasada no suena: pinta lo que ya hay. Sin esto el final sonaba
  // TRES veces -el tablero se repinta al pedir el resultado y otra vez al
  // reintentar, y cada repintado empezaba el contador de cero y volvia a
  // cantar la misma carta-, y abrir el panel a media partida sonaba como si
  // acabara de salir una. Medido en el navegador: tapa, tapa, tapa y el acorde.
  vale(/var muda = true;/.test(paginaL) && /if\(!muda\)\{/.test(paginaL),
    "la primera pasada pinta pero no suena");
  vale(/if\(faltan > 0 && !muda\) blip\("tic"\);/.test(paginaL),
    "y la cuenta atras tampoco");

  // EL TABLERO SE PARA DONDE SE ACABA LA PARTIDA. Seguia cantando mientras
  // esperaba el resultado, y al que llenaba un cante mas tarde se le tapaba
  // la ultima y sonaba como suya; medio segundo despues el final le decia
  // que le faltaba una. El tablero contradecia al resultado.
  vale(/if\(fin\) tope = Math\.min\(tope, fin\.cuando\);/.test(paginaL),
    "el tablero no canta ni una carta despues de la que gana");
  // Y por eso el corte es por TOPE y no por cante: con el tope clavado en el
  // final, el cante sigue subiendo y repintaria -y volveria a sonar- cada
  // dos segundos y medio hasta que llegase la respuesta.
  vale(/if\(tope === ultimoTope\) return;/.test(paginaL) && !/ultimoCante/.test(paginaL),
    "y el corte mira el tope, no el cante, que si no repetiria carta");
  // Y la tira del final decia "le faltaban 1". Uno se dice en singular, y es
  // justo el numero que mas sale: quedarse a una es lo normal en una loteria,
  // asi que el unico caso mal escrito era el que mas se leia.
  vale(/faltaban === 1 \? "le faltaba 1" : "le faltaban " \+ faltaban/.test(paginaL),
    "a quien se queda a una le falta UNA, en singular");

  // La cuenta atras se repinta por SEGUNDOS. Iba detras del corte de arriba,
  // y k vale -1 los cuatro segundos enteros: el numero se quedaba clavado en
  // el primero que se pinto. Se veia en cuanto el host le daba a empezar.
  vale(/if\(faltan !== ultimaCuenta\)\{/.test(paginaL),
    "la cuenta atras se repinta cada segundo, no cada cante");
  vale(paginaL.indexOf("if(faltan !== ultimaCuenta){") <
       paginaL.indexOf("if(tope === ultimoTope) return;"),
    "y va ANTES del corte por cante, que es lo que la tenia congelada");

  // --- que el que pierde se entere ---
  //
  // La resuelve EL PRIMERO que pregunta, y en cuanto pasa a 'hecha' dejaria de
  // ser "su sala" para los demas: el que gana veia que gano y los otros siete
  // la pantalla vacia.
  vale(/s\.estado = 'hecha' AND s\.movida > \?/.test(fuenteL),
    "una sala recien acabada sigue siendo tuya un rato, para ver quien gano");
  vale(/const LOTERIA_RESULTADO = /.test(fuenteL), "y hay un plazo escrito para eso");
  // Lo guardado ya no es un respaldo por si acaso: es LA respuesta. Lo de
  // antes se lee mas arriba, donde se comprueba que una partida acabada no se
  // vuelve a resolver.
  vale(/ganan = \[sala\.gana\];/.test(fuenteL),
    "y lo que quedo guardado es lo que se ensena");
  // Y VOLVER no se lo pide al servidor: la sala tiene que seguir ahi para los
  // demas, asi que pedir salir no la quitaba de tu pantalla y el boton no
  // hacia nada.
  vale(/finVisto = sala\.codigo;/.test(paginaL),
    "VOLVER aparta la sala acabada en el navegador, no en el servidor");

  // caducaSala NO puede matar una sala por haber cantado la baraja entera: la
  // baraja dura dos minutos y el momento en que el telefono pregunta quien
  // gano es justo cuando se le acaba. Con la sala muriendo a los 125s, un
  // telefono que preguntaba cinco segundos tarde se la encontraba caducada y
  // la partida se quedaba sin ganador.
  {
    const cuerpoCad = fuenteL.match(/async function caducaSala\(db, sala, ahora\) \{([\s\S]*?)\n\}/);
    vale(!!cuerpoCad && !/48/.test(cuerpoCad[1]),
      "una sala en juego no muere por haber cantado toda la baraja, solo por abandono");
  }

  // --- las reglas ---
  vale(/const LOTERIA_HUECOS = 16;/.test(fuenteL), "la tabla son 16 cartas, cuatro por cuatro");
  // Escrito dos veces, en el worker y en la pagina, porque el lobby se pinta
  // antes de que conteste nadie. Que no se separen lo comprueba esto: si uno
  // sube y el otro no, el navegador daria por ganada una tabla que el
  // servidor no acepta, o al reves.
  vale(/var HUECOS = 16;/.test(paginaL), "y la pagina dice el mismo numero");
  {
    const a = (fuenteL.match(/const LOTERIA_HUECOS = (\d+);/) || [])[1];
    const b = (paginaL.match(/var HUECOS = (\d+);/) || [])[1];
    vale(!!a && a === b, "y no se han separado (" + a + " contra " + b + ")");
    // Cuatro por cuatro: el numero y la rejilla tienen que contar lo mismo.
    const cols = (paginaL.match(/\.lot-tabla\{display:grid;grid-template-columns:repeat\((\d+),1fr\)/) || [])[1];
    vale(!!cols && Number(a) % Number(cols) === 0 && Number(a) / Number(cols) === 4,
      "y la rejilla la pinta en cuatro filas de " + cols);
  }
  vale(/const LOTERIA_MIN = 2;/.test(fuenteL) && /const LOTERIA_MAX = 8;/.test(fuenteL),
    "y la sala es de 2 a 8");
  // El alfabeto del codigo no puede llevar I, O, 0 ni 1: se dicta en voz alta.
  vale(/const LOTERIA_ABC = '[A-Z2-9]+';/.test(fuenteL) &&
    !/const LOTERIA_ABC = '[^']*[IO01]/.test(fuenteL),
    "el codigo no usa I, O, 0 ni 1, que se confunden al dictarlo");
  // Y la tabla se comprueba contra lo que TIENES cada vez, no solo al guardarla.
  vale(/async function tablaDe\(db, usuario, ahora\)[\s\S]{0,700}?coleccionDe\(db, usuario\)/.test(fuenteL),
    "la tabla se revalida contra tu coleccion, que una carta se puede intercambiar");
  vale(/async function tablaDe[\s\S]{0,900}?if \(!abiertas\.has\(n\)\) return null;/.test(fuenteL),
    "y ninguna carta puede ser de una serie que no ha abierto");
  // Empezar dos veces es un telefono lento, no un error.
  vale(/if \(sala\.estado === 'jugando' && sala\.arranca\) return json\(\{ ok: true, arranca: sala\.arranca \}\);/.test(fuenteL),
    "tocar EMPEZAR dos veces contesta la misma hora, no un error");

  // --- lo que no se puede filtrar ---
  // En la antesala no viaja ni la semilla ni la tabla de nadie: con la semilla
  // se sabria la baraja entera antes de empezar.
  vale(/const jugando = \(sala\.estado === 'jugando' \|\| sala\.estado === 'hecha'\) && sala\.arranca;/.test(fuenteL),
    "la semilla y las tablas solo viajan con la partida ya arrancada");
  vale(/tabla: jugando \? leeLista\(f\.tabla\) : null,/.test(fuenteL),
    "y la tabla de los demas no se manda en la antesala");
  // Invitar es solo a amigos confirmados, y con el mismo 404 que para alguien
  // que no existe: no se confirma quien es amigo de quien.
  vale(/if \(!amigo \|\| amigo\.estado !== 'si'\) return mal\('No encontramos a esa persona\.', 404\);/.test(fuenteL),
    "solo se invita a amigos confirmados, y con el mismo 404 que para un desconocido");
  // Un codigo que no existe, uno caducado y uno ya empezado dan lo mismo: si no,
  // se podrian averiguar codigos a base de probar.
  vale((fuenteL.match(/Ese codigo no es de ninguna sala\./g) || []).length >= 2,
    "un codigo malo y una sala cerrada contestan lo mismo");
  // Los nombres los escribe cada quien.
  vale(!/innerHTML\s*=\s*[^;]*g\.nombre/.test(paginaL) && /n\.textContent = g\.nombre/.test(paginaL),
    "los nombres de la sala se escriben con textContent");
  // El aviso usa los nombres de campo CORTOS que lee el service worker. Con
  // titulo/cuerpo/url el aviso llega en blanco y no da error en ninguna parte.
  vale(/t: 'Te invitan a una loteria',[\s\S]{0,200}?g: 'lot',/.test(fuenteL),
    "el aviso de invitacion usa t/c/g/u, que es lo que lee el service worker");

  // --- las rutas ---
  for (const r of ["loteria", "loteria-tabla", "loteria-sala", "loteria-entrar",
                   "loteria-fuera", "loteria-empezar", "loteria-invita"]) {
    vale(new RegExp("ruta === '" + r + "'").test(fuenteL), "hay ruta para " + r);
  }

  // --- la pared de los que todavia no llegan a dieciseis ---
  //
  // Medido en produccion el 30 dic 2026, al pasar la tabla de doce a dieciseis:
  // de los 68 jugadores con cartas, 54 tienen 16 o mas distintas, 14 tienen
  // menos de 12, y NINGUNO cae entre 12 y 15. O sea que el salto no dejo fuera
  // a nadie que antes pudiera jugar: la pared la siguen viendo los mismos 14.
  //
  // Si el lobby les ofreciera ARMAR MI TABLA, entrarian, pondrian las cinco que
  // tienen y GUARDAR se quedaria apagado sin decir por que. Es la primera
  // pantalla de uno de cada cinco, asi que se dice de frente.
  vale(/var bastan = tengo >= HUECOS;/.test(paginaL) &&
    /armar\.disabled = !lista && !bastan;/.test(paginaL),
    "con menos de dieciseis cartas distintas el lobby no ofrece armar la tabla");
  vale(/"Te faltan " \+ \(HUECOS - tengo\) \+ " cartas distintas"/.test(paginaL),
    "y lo dice con el numero, no con un boton que no lleva a ningun sitio");
  // Y cuenta SOLO las que se pueden cantar: una de una serie sin abrir no
  // sirve para la tabla, asi que tampoco cuenta para llegar a dieciseis.
  vale(/return Object\.keys\(mis\)\.filter\(function\(n\)\{ return mis\[n\] > 0 && PORNUM\[n\]; \}\)\.length;/.test(paginaL),
    "contando solo las de series abiertas, que es la misma regla del servidor");

  // =================== y ahora de verdad, contra el servidor ===================
  const uno = await entra("loteria1@local.test", "Loteria Uno", 0);
  const dos = await entra("loteria2@local.test", "Loteria Dos", 0);
  const ids = sql("SELECT id, correo FROM usuarios WHERE correo LIKE 'loteria%@local.test' ORDER BY correo");
  const id1 = ids[0].id, id2 = ids[1].id;
  // Se les dan cartas a mano: juntar dieciseis distintas abriendo sobres seria
  // media suite de sorteos y lo que se prueba aqui no es el sorteo. Son dos mas
  // de las que pide la tabla, para que quede alguna fuera y se pueda probar
  // "una que no tienes".
  const num = (i) => String(i).padStart(3, "0");
  for (let i = 1; i <= 18; i++) {
    sql(`INSERT INTO cartas (usuario, num, origen, gold, obtenida) VALUES (${id1}, '${num(i)}', 'sobre', 0, ${Date.now()})`);
  }
  for (let i = 5; i <= 22; i++) {
    sql(`INSERT INTO cartas (usuario, num, origen, gold, obtenida) VALUES (${id2}, '${num(i)}', 'sobre', 0, ${Date.now()})`);
  }

  const tabla1 = Array.from({ length: 16 }, (_, i) => num(i + 1));
  const tabla2 = Array.from({ length: 16 }, (_, i) => num(i + 5));

  vale((await uno("loteria-sala", {})).status !== 200, "sin tabla armada no se abre sala");
  vale((await uno("loteria-tabla", { cartas: tabla1.slice(0, 15) })).status !== 200, "quince cartas no son una tabla");
  vale((await uno("loteria-tabla", { cartas: [tabla1[0], ...tabla1.slice(0, 15)] })).status !== 200, "ni una repetida");
  // La 020 existe y es de una serie abierta, pero este no la tiene: llega a 018.
  vale((await uno("loteria-tabla", { cartas: [...tabla1.slice(0, 15), "020"] })).status !== 200, "ni una que no tengas");
  vale((await uno("loteria-tabla", { cartas: [...tabla1.slice(0, 15), "999"] })).status !== 200, "ni una que no existe");
  vale((await uno("loteria-tabla", { cartas: tabla1 })).status === 200, "las dieciseis que si tienes, si");
  vale((await dos("loteria-tabla", { cartas: tabla2 })).status === 200, "y la del otro tambien");

  const abierta = await uno("loteria-sala", {});
  vale(abierta.status === 200 && /^[A-Z0-9]{4}$/.test(abierta.datos.codigo || ""), "se abre la sala y sale un codigo de cuatro");
  const codigo = abierta.datos.codigo;
  vale((await uno("loteria-sala", {})).status === 409, "y no se pueden tener dos salas a la vez");
  vale((await dos("loteria-entrar", { codigo: "ZZZZ" })).status !== 200, "un codigo inventado no entra");
  vale((await dos("loteria-entrar", { codigo })).status === 200, "y con el bueno si");
  vale((await dos("loteria-empezar", {})).status !== 200, "solo el host empieza");
  const arranco = await uno("loteria-empezar", {});
  vale(arranco.status === 200, "el host empieza");
  const otraVez = await uno("loteria-empezar", {});
  vale(otraVez.status === 200 && otraVez.datos.arranca === arranco.datos.arranca,
    "y tocarlo otra vez da la MISMA hora de salida, no una nueva");

  const enJuego = await uno("loteria");
  const sala = enJuego.datos.sala;
  vale(!!sala.semilla && Array.isArray(sala.monton) && sala.monton.length > 0,
    "con la partida en marcha viajan la semilla y el monton");
  vale(sala.gente.every((g) => Array.isArray(g.tabla) && g.tabla.length === 16),
    "y la tabla de los dos, que es lo que deja resolverla en el telefono");
  vale((await uno("loteria-tabla", { cartas: tabla1 })).status !== 200,
    "y con la partida empezada ya no se cambia la tabla");

  // Se adelanta el reloj de la sala hasta pasado el cante que la gana y se
  // comprueba que los DOS ven el mismo ganador, pregunte quien pregunte
  // primero. Es el caso que fallaba: el segundo veia la pantalla vacia.
  {
    const hacer = new Function("return " + barajaSrv)();
    const b = hacer(sala.semilla, sala.monton);
    const donde = new Map(); b.forEach((n, i) => donde.set(n, i));
    const cu = sala.gente
      .map((g) => ({ id: g.id, c: Math.max(...g.tabla.map((x) => donde.get(x))) }))
      .sort((x, y) => x.c - y.c || x.id - y.id);
    // Quienes llenan en ese mismo cante, no "el primero de la lista": la
    // sala es de verdad y la baraja sale de una semilla al azar, asi que una
    // de cada siete veces las dos tablas se llenan a la vez. Dando por hecho
    // que gana uno solo, esta prueba fallaba sola una vez por cada siete que
    // se corria y no decia nada de lo que estaba probando.
    const tope = cu[0].c;
    const ganadores = cu.filter((x) => x.c === tope).map((x) => x.id).sort((a, b) => a - b);
    const atras = Date.now() - (tope + 1) * sala.cante - 2000;
    sql(`UPDATE loteria_salas SET arranca = ${atras}, movida = ${Date.now()} WHERE codigo = '${codigo}'`);
    const vistaDos = await dos("loteria");
    const vistaUno = await uno("loteria");
    vale(JSON.stringify(vistaDos.datos.ganan) === JSON.stringify(ganadores),
      "el que pregunta primero ve a quien gana, y a nadie mas (" + ganadores.length + ")");
    vale(JSON.stringify(vistaUno.datos.ganan) === JSON.stringify(ganadores),
      "y el otro ve EXACTAMENTE lo mismo, no una pantalla vacia");
    vale(vistaUno.datos.gana === ganadores[0],
      "y sigue viajando el ganador suelto, por si alguna pestana vieja lo lee");
    vale(vistaUno.datos.sala && vistaUno.datos.sala.estado === "hecha",
      "y la sala queda marcada como acabada");
  }

  // --- Y UN EMPATE DE PUNTA A PUNTA ---
  //
  // Lo de arriba corre las dos funciones sueltas. Esto lo juega de verdad:
  // sala nueva, las dos tablas iguales, y a ver que contesta el servidor. Es
  // la partida que paso en produccion el 25 de diciembre.
  {
    // La sala de antes sigue siendo suya cinco minutos aunque este acabada, y
    // con una encima no se abre otra. Se quita como se quitaria sola.
    sql(`DELETE FROM loteria_salas WHERE codigo = '${codigo}'`);
    const dos2 = await uno("loteria-sala", {});
    vale(dos2.status === 200, "y despues de una partida se puede abrir otra");
    const cod2 = dos2.datos.codigo;
    vale((await dos("loteria-entrar", { codigo: cod2 })).status === 200, "y el otro entra en la nueva");
    vale((await uno("loteria-empezar", {})).status === 200, "y arranca");
    // Las dos tablas, las mismas dieciseis cartas: se llenan a la vez por
    // construccion. Se escriben a mano porque la fila de dentro queda
    // congelada al entrar y es esa la que resuelve la partida.
    const sal2 = sql(`SELECT id FROM loteria_salas WHERE codigo = '${cod2}'`)[0].id;
    // El JSON se arma con char(34) y no con comillas dobles de verdad: sql()
    // mete el comando entero entre comillas dobles, asi que una comilla doble
    // dentro lo parte. Se escribe con ~ y se cambia en la propia base.
    const comoJson = "replace('[~" + tabla1.join("~,~") + "~]', '~', char(34))";
    sql(`UPDATE loteria_dentro SET tabla = ${comoJson} WHERE sala = ${sal2}`);
    vale(sql(`SELECT COUNT(*) AS n FROM loteria_dentro WHERE sala = ${sal2} AND tabla = ${comoJson}`)[0].n === 2,
      "se les pone a los dos la misma tabla, que es lo que fuerza el empate");
    const enMarcha = (await uno("loteria")).datos.sala;
    const hacer3 = new Function("return " + barajaSrv)();
    const b3 = hacer3(enMarcha.semilla, enMarcha.monton);
    const cuando3 = Math.max(...tabla1.map((x) => b3.indexOf(x)));
    sql(`UPDATE loteria_salas SET arranca = ${Date.now() - (cuando3 + 1) * enMarcha.cante - 2000}, movida = ${Date.now()} WHERE id = ${sal2}`);
    const empateDos = (await dos("loteria")).datos;
    const empateUno = (await uno("loteria")).datos;
    const losDos = JSON.stringify([id1, id2].sort((a, b) => a - b));
    vale(JSON.stringify(empateDos.ganan) === losDos,
      "con las dos tablas llenas en el mismo cante, GANAN LAS DOS (" + JSON.stringify(empateDos.ganan) + ")");
    vale(JSON.stringify(empateUno.ganan) === losDos,
      "y lo ven los dos igual, pregunte quien pregunte primero");
    vale(sql(`SELECT gana FROM loteria_salas WHERE id = ${sal2}`)[0].gana === Math.min(id1, id2),
      "y en la sala queda guardado uno solo, el mismo siempre, que es quien la cerro");
  }
  await uno("loteria-fuera", {});
}

console.log("\n" + (fallos === 0 ? "TODO BIEN" : fallos + " FALLAS"));
process.exit(fallos === 0 ? 0 : 1);
