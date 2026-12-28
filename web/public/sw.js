// Shows Kanto's alerts while the web app is closed. It caches nothing: pages always come from the Mac.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data?.json() ?? {}; } catch { /* Browsers require something to be shown for every push. */ }
  event.waitUntil(Promise.all([
    self.registration.showNotification(data.title || 'Kanto Bot', {
      body: data.text || 'Open Kanto to see what is new.',
      tag: data.id,
      icon: '/apple-touch-icon.png',
      silent: data.silent === true,
      data: { id: data.id, agentId: data.agentId, chatId: data.chatId },
    }),
    Number.isInteger(data.badge) ? self.navigator.setAppBadge?.(data.badge)?.catch(() => {}) : undefined,
  ]));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { id, agentId, chatId } = event.notification.data ?? {};
  event.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: 'window' });
    if (open) {
      await open.focus().catch(() => {});
      open.postMessage({ type: 'kano:open-notice', id, agentId, chatId });
      return;
    }
    const q = new URLSearchParams();
    for (const [key, value] of Object.entries({ notice: id, agent: agentId, chat: chatId })) if (value) q.set(key, value);
    await self.clients.openWindow('/' + (q.size ? '?' + q : ''));
  })());
});
