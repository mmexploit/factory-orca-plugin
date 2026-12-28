// Runs in the browser without the page, also while the board is closed: shows alerts and opens the card one is about.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('push', (e) => {
  const m = e.data?.json() ?? {}
  // Only the phone knows its own time zone.
  const body = m.until ? `Available again at ${new Date(m.until).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}. Your cards go on by themselves.` : m.body
  e.waitUntil(self.registration.showNotification(m.title || 'Factory', { body, tag: m.tag, icon: '/icon.png', badge: '/badge.png', data: { url: m.url || '/' } }))
})
self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = new URL(e.notification.data.url, self.location.origin)
  e.waitUntil((async () => {
    if (url.origin !== self.location.origin) return
    const tabs = await self.clients.matchAll({ type: 'window' }), tab = tabs.find((t) => new URL(t.url).pathname === url.pathname)
    if (!tab) return self.clients.openWindow(url.href)
    tab.postMessage({ card: url.hash.slice(1) })
    await tab.focus()
  })())
})
