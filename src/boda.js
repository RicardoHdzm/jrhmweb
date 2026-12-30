// Confirmaciones de la boda de Karla y Rodolfo (/karlayrodolfo/).
//
// La página manda aquí y el Worker lo pasa a un Apps Script pegado a la hoja
// de Google (scripts/boda-hoja.gs), que agrega la fila. Pasa por el Worker y no
// directo del navegador para que la dirección del script no quede a la vista:
// quien la tenga puede escribir en la hoja.
//
// Secreto: BODA_HOJA_URL, la URL /exec del script (wrangler secret put).

const responde = (cuerpo, status = 200, headers = {}) =>
  new Response(JSON.stringify(cuerpo), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });

export async function confirmaBoda(request, env) {
  if (request.method !== 'POST') return responde({ error: 'Método no permitido.' }, 405);

  let d;
  try {
    d = await request.json();
  } catch {
    d = null;
  }
  if (!d || typeof d !== 'object') return responde({ error: 'Petición inválida.' }, 400);

  const nombre = typeof d.nombre === 'string' ? d.nombre.replace(/\s+/g, ' ').trim() : '';
  if (nombre.length < 3 || nombre.length > 100) return responde({ error: 'Escribe tu nombre completo.' }, 400);
  if (typeof d.asiste !== 'boolean') return responde({ error: 'Dinos si nos acompañas.' }, 400);
  const personas = d.asiste ? d.personas : 0;
  if (d.asiste && !(Number.isInteger(personas) && personas >= 1 && personas <= 2)) {
    return responde({ error: 'La invitación es para una o dos personas.' }, 400);
  }

  const acompanante = typeof d.acompanante === 'string' ? d.acompanante.replace(/\s+/g, ' ').trim() : '';
  if (personas === 2 && (acompanante.length < 3 || acompanante.length > 100)) {
    return responde({ error: 'Escribe el nombre completo de tu acompañante.' }, 400);
  }
  // Los dos en la misma celda, para no tener que tocar el script de la hoja, que
  // corta el nombre a 100 letras.
  const enHoja = personas === 2 ? `${nombre} (con ${acompanante})` : nombre;
  if (enHoja.length > 100) return responde({ error: 'Los nombres son muy largos. Escríbelos más cortos.' }, 400);

  const falla = 'No pudimos guardar tu respuesta. Intenta de nuevo en un momento.';
  if (!env.BODA_HOJA_URL) {
    console.error('Falta el secreto BODA_HOJA_URL');
    return responde({ error: falla }, 503);
  }
  if (env.CONTACT_LIMITER) {
    const ip = request.headers.get('CF-Connecting-IP') || 'desconocida';
    const { success } = await env.CONTACT_LIMITER.limit({ key: 'boda:' + ip });
    if (!success) return responde({ error: 'Espera un minuto y vuelve a intentarlo.' }, 429, { 'Retry-After': '60' });
  }

  try {
    const r = await fetch(env.BODA_HOJA_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nombre: enHoja, asiste: d.asiste, personas }),
      signal: AbortSignal.timeout(20000),
    });
    // Apps Script contesta 200 hasta cuando truena (con una página HTML), así
    // que solo cuenta como guardado si vuelve nuestro {ok:true}.
    const v = JSON.parse(await r.text());
    if (v.ok !== true) throw new Error(v.error || 'respuesta sin ok');
    return responde({ ok: true });
  } catch (e) {
    console.error('La hoja de la boda no guardó:', e.message);
    return responde({ error: falla }, 502);
  }
}
