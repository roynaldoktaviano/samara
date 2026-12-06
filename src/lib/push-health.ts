// Is a device's web push actually arriving? Shared by the server (push routes, Notification
// Health report) and the browser (health banner) — no server-only imports here.
//
// The push service (Apple / Google / Mozilla) answers 201 "accepted" even for a registration the
// phone itself has silently dropped (seen 2026-12-05: an iPhone registered on 30 Nov kept getting
// 201s and never showed a thing). So "sent OK" proves nothing — only the device's own service
// worker confirming a push arrived (POST /api/push/ack → lastDeliveredAt) does.
//
// lastSentAt is the OLDEST push still waiting for that confirmation (src/lib/push.ts only stamps
// it when nothing is pending), so `now - lastSentAt` is how long the device has gone deaf.

export type PushDeviceState =
  | 'healthy'   // its last push was confirmed, nothing waiting
  | 'pending'   // a push is waiting for confirmation, but not for long (phone offline / asleep)
  | 'broken'    // pushes accepted by the push service but never confirmed for BROKEN_AFTER_MS
  | 'unknown'   // nothing sent to it since delivery tracking started

export const BROKEN_AFTER_MS = 60 * 60 * 1000

// Delivery receipts started with the 8 Dec 2026 deploy. A phone still running the previous service
// worker (no receipts) keeps showing pushes fine but never confirms one until it next opens the app
// and picks up the new worker — so until this date a device that has NEVER confirmed reads as
// 'unknown', not 'broken' (no false red banners / alarms for the whole team on go-live day).
export const RECEIPTS_GRACE_UNTIL = Date.parse('2026-12-10T00:00:00+08:00')

type Tracked = { lastSentAt: Date | string | null; lastDeliveredAt: Date | string | null }

const ms = (d: Date | string | null) => (d === null ? null : new Date(d).getTime())

export function pushDeviceState(s: Tracked, now = Date.now()): PushDeviceState {
  const sent = ms(s.lastSentAt)
  const delivered = ms(s.lastDeliveredAt)
  if (sent !== null && (delivered === null || sent > delivered)) {
    if (delivered === null && now < RECEIPTS_GRACE_UNTIL) return 'unknown'
    return now - sent > BROKEN_AFTER_MS ? 'broken' : 'pending'
  }
  return delivered !== null ? 'healthy' : 'unknown'
}

export type PushDeviceKind = 'phone' | 'tablet' | 'desktop'

// Browsers now freeze most of the user agent (Android Chrome always says "Android 10; K",
// iOS Safari a fixed iOS version), so only the device family and browser are worth showing.
export function pushDeviceInfo(userAgent: string | null | undefined): { kind: PushDeviceKind; label: string } {
  const ua = userAgent ?? ''
  if (/iPhone|iPod/.test(ua)) return { kind: 'phone', label: 'iPhone' }
  if (/iPad/.test(ua)) return { kind: 'tablet', label: 'iPad' }
  if (/Android/.test(ua)) {
    const browser = /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox/.test(ua) ? 'Firefox' : 'Chrome'
    return /Mobile/.test(ua) ? { kind: 'phone', label: `Android · ${browser}` } : { kind: 'tablet', label: `Android tablet · ${browser}` }
  }
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  const os = /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Computer'
  return { kind: 'desktop', label: `${os} · ${browser}` }
}

/** Account-level verdict, from the person's devices. */
export type PushAccountState =
  | 'ok'          // at least one phone confirmed receiving
  | 'unverified'  // has a phone, none confirmed yet (nothing sent since tracking began)
  | 'broken'      // has phones, every one of them stopped receiving
  | 'no-phone'    // only laptops/desktops — nothing reaches them away from the desk
  | 'none'        // no device at all

export function pushAccountState(devices: (Tracked & { userAgent: string | null })[], now = Date.now()): PushAccountState {
  if (!devices.length) return 'none'
  const mobile = devices.filter(d => pushDeviceInfo(d.userAgent).kind !== 'desktop')
  if (!mobile.length) return 'no-phone'
  const states = mobile.map(d => pushDeviceState(d, now))
  if (states.some(s => s === 'healthy' || s === 'pending')) return 'ok'
  // What's left is broken and/or unknown; a phone added after the others broke counts as unverified.
  return states.every(s => s === 'broken') ? 'broken' : 'unverified'
}
