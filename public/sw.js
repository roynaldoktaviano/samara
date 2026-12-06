// Minimal service worker — exists purely to satisfy "installable PWA" criteria.
// This ERP is data-heavy and near-always used online, so we deliberately do NOT
// cache API responses or HTML pages (stale bookings/inventory would be worse than
// no offline support at all). Only static, hashed build assets and icons are cached.
const CACHE_NAME = 'samara-erp-static-v1'
const STATIC_PATH_PREFIXES = ['/_next/static/', '/app-icons/', '/logo.svg']

self.addEventListener('install', (event) => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    ).then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (!STATIC_PATH_PREFIXES.some((p) => url.pathname.startsWith(p))) return

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(request)
      if (cached) return cached
      const response = await fetch(request)
      if (response.ok) cache.put(request, response.clone())
      return response
    })
  )
})

// ── Web Push ────────────────────────────────────────────────────────────────────────────
// Payload is JSON: { title, body, url, tag? } — sent by src/lib/push.ts (sendPushToUser).
//
// Behaves like a native messaging app:
//  • One notification per conversation / record (`tag`): a second WhatsApp message from the
//    same guest replaces the first and lists the last few lines with a count, instead of
//    stacking five separate cards. `renotify` still buzzes for each new message.
//  • Monochrome `badge` — Android paints the status-bar icon from its alpha channel only,
//    so the full-colour app icon showed up as a plain white square.
//  • No OS notification while the ERP is open and in front of the user: the page's own
//    toast + chime already covers it (the page is told to refresh its bell immediately).
//    Not on Safari/iOS: WebKit revokes the subscription of a site whose push events don't
//    show a notification, so there we always show it.
const ICON = '/app-icons/icon-192.png'
const BADGE = '/app-icons/badge-96.png'
const MAX_LINES = 5
// Fold only onto a card from the last half hour — an old card still in the tray (chat answered in
// the app since) would otherwise get new lines appended under already-handled ones.
const FOLD_WINDOW_MS = 30 * 60 * 1000
let showChain = Promise.resolve()
const ua = self.navigator.userAgent || ''
// Every browser on iPhone / iPad is WebKit (Chrome there says CriOS); desktop Safari too. iPadOS
// reports a Mac user agent, which the second test catches.
const IS_WEBKIT = /iPhone|iPad|iPod/.test(ua) || (/AppleWebKit/.test(ua) && !/Chrome|Chromium|Edg|Android|Firefox/.test(ua))

function parsePush(event) {
  let data = { title: 'Samara ERP', body: 'You have a new notification.' }
  try {
    if (event.data) data = { ...data, ...event.data.json() }
  } catch {
    if (event.data) data.body = event.data.text()
  }
  return data
}

async function windowClients() {
  const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  return list.filter((c) => c.url.startsWith(self.location.origin))
}

// Delivery receipt → POST /api/push/ack. The push service's "accepted" on send doesn't prove the
// phone got anything (an iPhone kept "accepting" for days while showing nothing); this does. The
// ERP uses it to spot dead registrations and re-create them (src/lib/push-health.ts).
async function confirmDelivery() {
  try {
    const sub = await self.registration.pushManager.getSubscription()
    if (!sub) return
    await fetch('/api/push/ack', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    })
  } catch { /* offline / logged out — the next push confirms */ }
}

self.addEventListener('push', (event) => {
  const data = parsePush(event)
  const url = data.url || '/'

  // Shown one at a time: three quick messages from one guest arrive as three concurrent push events,
  // and folding them in parallel loses lines (each reads the same previous card). Every push still
  // gets its own showNotification call (iOS requires one per push).
  const shown = (showChain = showChain.then(() => showPush(data, url)).catch(() => {}))
  event.waitUntil(Promise.all([confirmDelivery(), shown]))
})

// Shows (or folds) the OS notification — skipped while the ERP is in front, see above.
async function showPush(data, url) {
  const clients = await windowClients()
  for (const c of clients) c.postMessage({ type: 'push-received', url })

  // Skipped only when the main ERP page ('/', the one that toasts + chimes on 'push-received') is in
  // front — any other page (login after an expired session, a print view, a portal) shows nothing
  // itself, so the OS notification must still appear. The test push always shows: it exists to
  // prove the OS notification works on the very device the rep tapped "Send test" on.
  const erpInFront = clients.some((c) => c.focused && c.visibilityState === 'visible' && new URL(c.url).pathname === '/')
  if (!IS_WEBKIT && !data.force && data.tag !== 'push-test' && erpInFront) return

  const options = {
    body: data.body,
    icon: ICON,
    badge: BADGE,
    timestamp: Date.now(),
    data: { url, lines: [data.body], baseTitle: data.title, at: Date.now() },
  }

  if (data.tag) {
    options.tag = data.tag
    options.renotify = true
    // Fold into the notification already showing for this conversation / record.
    const existing = await self.registration.getNotifications({ tag: data.tag })
    const prev = existing[0]?.data
    // Fold on the tag alone: the title changes between the first message and the next ones
    // ("New Instagram DM: x" → "Instagram: x", "New email" → "Email from"), and requiring the same
    // title made the second card silently replace the first and drop its text.
    if (prev?.lines?.length && Date.now() - (prev.at || 0) < FOLD_WINDOW_MS) {
      const lines = [...prev.lines, data.body].slice(-MAX_LINES)
      const count = (prev.count || prev.lines.length) + 1
      options.body = lines.join('\n')
      options.data = { url, lines, baseTitle: data.title, count, at: Date.now() }
      for (const n of existing) n.close()
      return self.registration.showNotification(`${data.title} (${count})`, options)
    }
  }

  return self.registration.showNotification(data.title, options)
}

// Tap → bring the ERP to the front and open what the notice is about. An open window is told
// to open it in place (src/app/page.tsx listens for 'open-url'), so nothing reloads and a
// half-filled form isn't thrown away. No open window → launch one on the push's URL.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const targetUrl = event.notification.data?.url || '/'

  event.waitUntil((async () => {
    const clients = await windowClients()
    const client = clients.find((c) => c.focused) || clients.find((c) => c.visibilityState === 'visible') || clients[0]
    if (client) {
      // Only the main ERP page ('/') listens for 'open-url'; any other page (login, a portal
      // screen) is sent to the target instead.
      if (new URL(client.url).pathname === '/') client.postMessage({ type: 'open-url', url: targetUrl })
      else if ('navigate' in client) { try { await client.navigate(targetUrl) } catch { /* uncontrolled client */ } }
      try { return await client.focus() } catch { /* iOS may refuse focus() — fall through */ }
    }
    if (self.clients.openWindow) return self.clients.openWindow(targetUrl)
  })())
})

// The push service rotated this device's subscription (FCM does it now and then). Without
// this the server keeps sending to the dead endpoint until the user next opens the app.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const key = event.oldSubscription?.options?.applicationServerKey
    const sub = event.newSubscription || (key ? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }) : null)
    if (!sub) return
    const json = sub.toJSON()
    await fetch('/api/push/subscribe', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys, userAgent: ua }),
    })
  })())
})
