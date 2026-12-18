// Pone a cada ilustracion del catalogo una marca sacada de su propio
// contenido, asi: img/karoke.webp?v=a3f91c2d
//
// Por que existe: cuando se reemplaza una ilustracion, el archivo se sigue
// llamando igual. Para un navegador que ya la tiene guardada eso significa
// que no ha pasado nada, y sigue enseñando la vieja. Las imagenes se sirven
// con max-age=86400 y stale-while-revalidate=604800, asi que la vieja puede
// durar un dia, y en el peor caso estirarse a una semana.
//
// Con la marca, cambiar los bytes cambia la URL, y una URL que no se ha visto
// nunca se pide siempre. Al reves tambien importa: si la imagen no cambia, la
// marca tampoco, asi que a nadie se le vuelve a bajar lo que ya tiene.
//
// Se corre despues de cambiar cualquier ilustracion:
//
//   node scripts/versiona-imagenes.mjs
//
// La prueba comprueba que las marcas esten al dia, por si alguien se olvida.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const RAIZ = join(fileURLToPath(new URL(".", import.meta.url)), "..");
export const CATALOGO = join(RAIZ, "public/cumple/cartas.json");

// Ocho caracteres bastan: son 4 mil millones de combinaciones para 31
// archivos. Lo que se evita aqui es una coincidencia con la version anterior
// de la MISMA imagen, no con las otras treinta.
export function marcaDe(bytes) {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 8);
}

// La ruta sin la marca. Se parte por "?" para poder recalcular encima de un
// catalogo ya versionado sin ir acumulando marcas.
export function sinMarca(img) {
  return img.split("?")[0];
}

export function marcaEsperada(img) {
  const ruta = sinMarca(img);
  return ruta + "?v=" + marcaDe(readFileSync(join(RAIZ, "public/cumple", ruta)));
}

export function versiona() {
  const crudo = readFileSync(CATALOGO, "utf8");
  const doc = JSON.parse(crudo);
  const cambiadas = [];
  for (const c of doc.cartas) {
    const nuevo = marcaEsperada(c.img);
    if (c.img !== nuevo) {
      cambiadas.push({ num: c.num, antes: c.img, ahora: nuevo });
      c.img = nuevo;
    }
  }
  // Se respeta el fin de linea que ya tuviera el archivo: en este repo
  // .gitattributes lo normaliza, y reescribirlo entero ensuciaria el diff.
  const salida = JSON.stringify(doc, null, 2) + "\n";
  writeFileSync(CATALOGO, crudo.includes("\r\n") ? salida.split("\n").join("\r\n") : salida);
  return cambiadas;
}

// Las dos pistas de musica van en index.html y no en el catalogo, pero el
// problema es el mismo y aqui peor: el audio se sirve con
// "max-age=31536000, immutable", asi que un navegador que ya tenga theme.mp3
// no lo vuelve a pedir NUNCA en un año. Sin marca, cambiar los bytes no le
// llega a nadie que ya haya entrado una vez.
export const PAGINA = join(RAIZ, "public/cumple/index.html");

export function versionaAudio() {
  const crudo = readFileSync(PAGINA, "utf8");
  const cambiadas = [];
  // Se escribe de vuelta la misma cadena con los src sustituidos, asi que los
  // fines de linea del archivo se quedan como estaban.
  const salida = crudo.replace(
    /src="(audio\/[^"?]+\.mp3)(\?v=[0-9a-f]{8})?"/g,
    (todo, ruta) => {
      const nuevo = 'src="' + marcaEsperada(ruta) + '"';
      if (todo !== nuevo) cambiadas.push({ num: ruta, antes: todo, ahora: nuevo });
      return nuevo;
    }
  );
  if (salida !== crudo) writeFileSync(PAGINA, salida);
  return cambiadas;
}

// Solo corre si se le llama directamente, para que la prueba pueda importar
// marcaEsperada sin que esto reescriba el catalogo de paso.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cambiadas = versiona().concat(versionaAudio());
  if (cambiadas.length === 0) {
    console.log("las marcas ya estaban al dia; no se toco el catalogo");
  } else {
    for (const c of cambiadas) console.log("  " + c.num + "  " + c.antes + "  ->  " + c.ahora);
    console.log(cambiadas.length + (cambiadas.length === 1 ? " marca puesta al dia" : " marcas puestas al dia"));
  }
}
