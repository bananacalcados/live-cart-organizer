// Push notification service worker (Live LP + PDV mobile). One notification per `tag` (conversation), replaced on update.
self.addEventListener('push', function(event) {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { body: event.data ? event.data.text() : '' }; }
  const title = data.title || 'Banana Calçados';
  const options = {
    body: data.body || '',
    icon: '/images/banana-logo.png',
    badge: '/icons/icon-192.png',
    image: data.image || undefined,
    data: { url: data.url || '/' },
    vibrate: [200, 100, 200],
    timestamp: data.timestamp || Date.now(),
    silent: false,
  };
  if (data.tag) { options.tag = data.tag; options.renotify = true; }
  else if (data.url) options.actions = [{ action: 'open', title: 'Abrir' }];
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function(event) {
  event.notification.close();
  const url = event.notification.data && event.notification.data.url ? event.notification.data.url : '/';
  event.waitUntil((async function() {
    const target = new URL(url, self.location.origin).href;
    const list = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) {
      if (new URL(c.url).origin === self.location.origin && 'focus' in c) {
        try { await c.navigate(target); } catch (e) { /* navigate unavailable on uncontrolled clients */ }
        return c.focus();
      }
    }
    return clients.openWindow(target);
  })());
});
