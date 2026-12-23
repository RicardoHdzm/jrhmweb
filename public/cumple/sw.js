/* El service worker del juego. SOLO AVISOS.
   =========================================
   NO guarda nada en cache y NO tiene manejador de fetch, y eso es a proposito.
   Un service worker que cachea puede dejar a alguien clavado en una version
   vieja de la pagina hasta que borre los datos del navegador, y aqui se
   despliega varias veces al dia. Sin fetch no hay nada que se pueda quedar
   viejo: todo sigue saliendo de la red como siempre.

   Lo unico que hace es recibir avisos y abrir la pagina al tocarlos. */

// Mandar al frente al que acaba de instalarse, sin esperar a que se cierren
// todas las pestañas. Si no, un cambio en este archivo no entra hasta que la
// persona cierre la app del todo, que en un telefono puede no pasar en dias.
self.addEventListener('install', (ev) => { self.skipWaiting(); });
self.addEventListener('activate', (ev) => { ev.waitUntil(self.clients.claim()); });

self.addEventListener('push', (ev) => {
  let d = {};
  try { d = ev.data ? ev.data.json() : {}; } catch (e) { d = {}; }

  const titulo = d.t || 'RICKSTAR TCG';
  const opciones = {
    body: d.c || '',
    icon: '/icono-192.png',
    badge: '/icono-192.png',
    // La etiqueta hace que un aviso nuevo del mismo tipo SUSTITUYA al anterior
    // en vez de apilarse. Con sesenta jugadores, quien juega mucho se
    // encontraria la pantalla llena de "te propusieron un intercambio".
    tag: d.g || 'rickstar',
    renotify: true,
    data: { ir: d.u || '/cumple/' }
  };
  ev.waitUntil(self.registration.showNotification(titulo, opciones));
});

self.addEventListener('notificationclick', (ev) => {
  ev.notification.close();
  const destino = (ev.notification.data && ev.notification.data.ir) || '/cumple/';

  // Si el juego ya esta abierto en alguna parte, se trae esa ventana al frente
  // en vez de abrir otra. Abrir una segunda deja a la persona con dos copias
  // del juego y los sobres contandose en las dos.
  ev.waitUntil((async () => {
    const abiertas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of abiertas) {
      if (c.url.indexOf('/cumple/') >= 0) {
        await c.focus();
        if (c.navigate && destino !== '/cumple/') { try { await c.navigate(destino); } catch (e) {} }
        return;
      }
    }
    await self.clients.openWindow(destino);
  })());
});
