// Browser-side half of Web Push — pairs with src/lib/push.ts (server) and
// public/sw.js (the push/notificationclick handlers). Only called from client
// components; never imported into server code.

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const rawData = atob(base64)
  return Uint8Array.from([...rawData].map(char => char.charCodeAt(0)))
}

export function isPushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

// `navigator.serviceWorker.ready` only resolves once a worker is actively controlling the
// page — if registration (fired fire-and-forget from ServiceWorkerRegister on mount) never
// completes, e.g. it's still racing on a first-ever page load, or a previous deploy's worker
// is stuck waiting, this promise just hangs forever. It never rejects, so a plain try/catch
// around it doesn't help — the "Enable" button would sit on "Enabling…" indefinitely with no
// feedback. Racing it against a timeout guarantees the caller always gets an answer.
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(message)), ms)),
  ])
}

const HEALED_AT_KEY = 'push-healed-at'
const HEAL_EVERY_MS = 6 * 60 * 60 * 1000
export const PUSH_HEALTH_EVENT = 'push-health-changed'

function healedRecently(): boolean {
  try { return Date.now() - Number(localStorage.getItem(HEALED_AT_KEY) ?? 0) < HEAL_EVERY_MS } catch { return false }
}

async function postSubscription(subscription: PushSubscription): Promise<{ ok: boolean; heal?: boolean }> {
  const json = subscription.toJSON()
  const res = await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys, userAgent: navigator.userAgent }),
  })
  if (!res.ok) return { ok: false }
  return res.json().catch(() => ({ ok: true }))
}

function newSubscription(registration: ServiceWorkerRegistration, publicKey: string) {
  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
  })
}

/** This browser's push endpoint, if it has one (for asking the server about this device). */
export async function currentPushEndpoint(): Promise<string | null> {
  if (!isPushSupported()) return null
  const registration = await navigator.serviceWorker.getRegistration().catch(() => undefined)
  const subscription = await registration?.pushManager.getSubscription().catch(() => null)
  return subscription?.endpoint ?? null
}

// Registers this device for push (asking permission if needed) and tells the server — run on
// every app open once permission is granted, so the server always has the live registration.
// Self-repair: when the server says this registration has gone deaf (pushes accepted by Apple /
// Google but never confirmed by the device — src/lib/push-health.ts), it is thrown away and a
// fresh one made, at most once per HEAL_EVERY_MS. Re-registering is exactly what fixed a
// silently-dead iPhone by hand; this does it without anyone noticing.
// `fresh`: re-create the registration regardless (the "Repair now" button — a tap, so browsers
// that only allow subscribe() from a user gesture accept it).
export async function subscribeToPush(opts: { fresh?: boolean } = {}): Promise<{ ok: true; healed?: boolean } | { ok: false; error: string }> {
  if (!isPushSupported()) return { ok: false, error: 'Push notifications are not supported in this browser' }
  // ServiceWorkerRegister deliberately skips (and evicts) the worker in dev, so
  // `serviceWorker.ready` would never resolve — bail out instead of timing out.
  if (process.env.NODE_ENV !== 'production') return { ok: false, error: 'Push notifications are disabled in development' }

  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
  if (!publicKey) return { ok: false, error: 'Push is not configured' }

  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return { ok: false, error: 'Permission denied' }

  try {
    const registration = await withTimeout(navigator.serviceWorker.ready, 8000, 'Service worker did not become ready in time')
    let subscription = await registration.pushManager.getSubscription()
    if (!subscription) subscription = await newSubscription(registration, publicKey)

    const saved = await postSubscription(subscription)
    if (!saved.ok) return { ok: false, error: 'Failed to save subscription' }

    if (opts.fresh || (saved.heal && !healedRecently())) {
      try { localStorage.setItem(HEALED_AT_KEY, String(Date.now())) } catch {}
      const deadEndpoint = subscription.endpoint
      let freshEndpoint: string | null = null
      await subscription.unsubscribe().catch(() => false)
      try {
        const fresh = await newSubscription(registration, publicKey)
        freshEndpoint = fresh.endpoint
        const resaved = await postSubscription(fresh)
        if (!resaved.ok) return { ok: false, error: 'Failed to save subscription' }
      } catch (err) {
        // Some browsers only allow subscribe() from a tap — the health banner offers a button.
        console.error('[push-client] re-subscribe after a dead registration failed:', err)
        window.dispatchEvent(new Event(PUSH_HEALTH_EVENT))
        return { ok: false, error: 'Notifications on this device need to be turned on again — tap Enable' }
      } finally {
        if (deadEndpoint && deadEndpoint !== freshEndpoint) {
          fetch('/api/push/subscribe', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: deadEndpoint }) }).catch(() => {})
        }
      }
      window.dispatchEvent(new Event(PUSH_HEALTH_EVENT))
      return { ok: true, healed: true }
    }

    window.dispatchEvent(new Event(PUSH_HEALTH_EVENT))
    return { ok: true }
  } catch (err) {
    console.error('[push-client] subscribe failed:', err)
    const message = err instanceof Error ? err.message : 'Failed to subscribe'
    return { ok: false, error: message === 'Service worker did not become ready in time' ? `${message} — try reloading the page` : 'Failed to subscribe' }
  }
}
