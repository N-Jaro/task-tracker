// PWA service worker: enables Home Screen install + Web Push notifications without caching auth/API.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.mode === 'navigate') e.respondWith(fetch(e.request));
});

self.addEventListener('push', e => {
  let d = { title: 'ระบบติดตามงาน', body: '', url: '/#tasks', tag: 'tracker' };
  try { if (e.data) d = { ...d, ...e.data.json() }; } catch (_) { d.body = e.data ? e.data.text() : ''; }
  e.waitUntil(self.registration.showNotification(d.title, {
    body: d.body,
    icon: '/icon-192.png',
    badge: '/badge-96.png',
    tag: d.tag || 'tracker',
    data: { url: d.url || '/#tasks' }
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const target = e.notification.data?.url || '/#tasks';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) {
      if (c.url.startsWith(self.location.origin) && 'focus' in c) return c.focus();
    }
    return self.clients.openWindow(target);
  }));
});
