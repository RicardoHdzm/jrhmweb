// ===== Web Push (RFC 8291, aes128gcm) =====
//
// Hecho a mano con Web Crypto. En un Worker no corre la libreria de siempre, y
// lo que hace falta de ella cabe aqui: cifrar el aviso con las claves que deja
// el navegador al suscribirse, y firmar un JWT que diga quien lo manda.
//
// Lo delicado es que un fallo aqui NO SE VE: el aviso simplemente no llega, sin
// error en ninguna parte. Por eso lo prueba scripts/prueba-cumple.mjs cifrando
// y descifrando contra si mismo.

const texto = (s) => new TextEncoder().encode(s);

export const b64 = {
  aBytes(s){
    s = String(s).replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    const bin = atob(s);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  },
  aTexto(u){
    let s = '';
    for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
};

function junta(...trozos){
  let n = 0;
  for (const t of trozos) n += t.length;
  const fuera = new Uint8Array(n);
  let i = 0;
  for (const t of trozos){ fuera.set(t, i); i += t.length; }
  return fuera;
}

// HKDF entero (extraer + expandir) de una sentada: deriveBits hace las dos.
async function hkdf(sal, ikm, info, bytes){
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const b = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: sal, info }, k, bytes * 8);
  return new Uint8Array(b);
}

// El cuerpo cifrado que sabe abrir el navegador de la otra punta.
export async function cifra(p256dh, auth, mensaje){
  const ua = b64.aBytes(p256dh);       // su clave publica, 65 bytes
  const secreto = b64.aBytes(auth);    // su secreto de autenticacion, 16 bytes

  // Un par efimero POR MENSAJE: es lo que hace que dos avisos iguales no
  // salgan iguales por el cable, y que uno viejo no sirva para leer otro.
  const mio = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const miPub = new Uint8Array(await crypto.subtle.exportKey('raw', mio.publicKey));

  const suya = await crypto.subtle.importKey(
    'raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const compartido = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: suya }, mio.privateKey, 256));

  // El orden de las dos claves no es simetrico: primero la suya, luego la mia.
  const infoClave = junta(texto('WebPush: info'), new Uint8Array([0]), ua, miPub);
  const ikm = await hkdf(secreto, compartido, infoClave, 32);

  const sal = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(sal, ikm,
    junta(texto('Content-Encoding: aes128gcm'), new Uint8Array([0])), 16);
  const nonce = await hkdf(sal, ikm,
    junta(texto('Content-Encoding: nonce'), new Uint8Array([0])), 12);

  // El 0x02 del final dice "este es el ultimo trozo". Sin el, la otra punta
  // espera otro que no llega y tira el aviso entero sin decir nada.
  const conRelleno = junta(texto(mensaje), new Uint8Array([2]));
  const llave = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cifrado = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce }, llave, conRelleno));

  // sal(16) + tamaño de trozo(4) + cuanto ocupa mi clave(1) + mi clave(65)
  const rs = new Uint8Array([0, 0, 0x10, 0]); // 4096
  return junta(sal, rs, new Uint8Array([miPub.length]), miPub, cifrado);
}

// El JWT que prueba quien manda, firmado con la privada VAPID.
export async function autoriza(endpoint, jwkPrivada, quienSoy){
  const cab = b64.aTexto(texto(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const cuerpo = b64.aTexto(texto(JSON.stringify({
    // El ORIGEN del endpoint, no la ruta entera: con la ruta, el servicio de
    // push lo rechaza sin mas explicacion.
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    // Un https basta y no deja ningun correo escrito en ninguna parte.
    sub: quienSoy
  })));
  const sinFirmar = cab + '.' + cuerpo;

  const k = await crypto.subtle.importKey(
    'jwk', jwkPrivada, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  // Web Crypto firma ECDSA devolviendo r||s en crudo, que es justo lo que pide
  // JWS; con DER habria que desmontarlo a mano.
  const firma = new Uint8Array(await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' }, k, texto(sinFirmar)));
  return sinFirmar + '.' + b64.aTexto(firma);
}

// Manda UN aviso a UNA suscripcion. Devuelve el codigo que conteste el
// servicio de push, o 0 si no se pudo ni preguntar.
//
// 404 y 410 significan "esa suscripcion ya no existe": el telefono desinstalo
// la app, limpio los datos o revoco el permiso. Quien llama las borra.
export async function manda(sus, mensaje, env){
  let jwk;
  try {
    jwk = JSON.parse(env.VAPID_PRIVADA);
  } catch {
    return 0; // sin clave configurada no hay avisos, y no se rompe nada
  }
  try {
    const cuerpo = await cifra(sus.p256dh, sus.auth, mensaje);
    const jwt = await autoriza(sus.endpoint, jwk, 'https://jrhm.studio');
    const r = await fetch(sus.endpoint, {
      method: 'POST',
      headers: {
        'Authorization': 'vapid t=' + jwt + ', k=' + env.VAPID_PUBLICA,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        // Si el telefono esta apagado, que lo guarden medio dia y no un mes:
        // un aviso de "te propusieron un intercambio" de hace tres semanas no
        // le sirve a nadie.
        'TTL': '43200'
      },
      body: cuerpo
    });
    return r.status;
  } catch {
    return 0;
  }
}
