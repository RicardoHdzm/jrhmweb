// Uso: node scripts/og-cumple.mjs   (desde la raiz del repo)
// Genera la miniatura de enlace del juego: el logo de JRHM sobre el negro del
// sitio, a 1200x630, que es la medida de tarjeta grande de WhatsApp y Twitter.
//
// Los rectangulos salen de leer public/favicon.gif pixel a pixel (el recuadro
// del logo dentro del gif es 772x146 en 126,439) y lo reproducen exacto. Va a
// tamaño nativo y centrado: sin reescalar, los bloques quedan con el canto
// limpio que pide un logo de pixeles.
import fs from "node:fs";
import zlib from "node:zlib";

const W = 1200, H = 630;
const FONDO = 0x06, TINTA = 0xff;          // el --bg del sitio, y blanco
const LW = 772, LH = 146;
const OX = Math.round((W - LW) / 2), OY = Math.round((H - LH) / 2);
const RECTS = [
  [0,73,75,73],[88,0,73,146],[175,0,74,146],[262,0,74,73],[349,0,74,146],
  [436,74,1,72],[437,73,73,73],[523,0,75,146],[611,0,73,146],[697,0,75,146],
];

// Escala de grises de 8 bits: la imagen solo tiene dos tonos, asi que no hace
// falta color y el archivo queda en nada.
const filas = Buffer.alloc(H * (W + 1), FONDO);
for (let y = 0; y < H; y++) filas[y * (W + 1)] = 0;   // filtro 0 en cada fila
const pon = (x, y) => { filas[y * (W + 1) + 1 + x] = TINTA; };
for (const [rx, ry, rw, rh] of RECTS)
  for (let y = 0; y < rh; y++)
    for (let x = 0; x < rw; x++) pon(OX + rx + x, OY + ry + y);

function crc32(buf) {
  let c, tabla = crc32.t;
  if (!tabla) {
    tabla = crc32.t = [];
    for (let n = 0; n < 256; n++) {
      c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      tabla[n] = c >>> 0;
    }
  }
  c = 0xffffffff;
  for (const b of buf) c = tabla[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function trozo(tipo, datos) {
  const t = Buffer.from(tipo, "ascii");
  const largo = Buffer.alloc(4); largo.writeUInt32BE(datos.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, datos])));
  return Buffer.concat([largo, t, datos, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8;    // 8 bits por muestra
ihdr[9] = 0;    // escala de grises
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  trozo("IHDR", ihdr),
  trozo("IDAT", zlib.deflateSync(filas, { level: 9 })),
  trozo("IEND", Buffer.alloc(0)),
]);
fs.writeFileSync("public/cumple/og.png", png);
console.log("public/cumple/og.png  " + W + "x" + H + "  " + (png.length / 1024).toFixed(1) + " KB");
