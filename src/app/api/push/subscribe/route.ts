import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { pushAccountState, pushDeviceInfo, pushDeviceState } from '@/lib/push-health'

// GET — the logged-in user's push health: how many devices, whether a phone is actually receiving
// (src/lib/push-health.ts), and — with ?endpoint= — this browser's own state. Drives the "enable
// notifications" prompt and the health banner (src/components/PushHealthBanner.tsx).
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)

  const subs = await db.pushSubscription.findMany({
    where: { userId: session.user.id },
    select: { endpoint: true, userAgent: true, lastSentAt: true, lastDeliveredAt: true },
  })
  const endpoint = req.nextUrl.searchParams.get('endpoint')
  const mine = endpoint ? subs.find(s => s.endpoint === endpoint) : undefined
  const lastDeliveredAt = subs.reduce<Date | null>((max, s) => (s.lastDeliveredAt && (!max || s.lastDeliveredAt > max) ? s.lastDeliveredAt : max), null)

  return NextResponse.json({
    devices: subs.length,
    phones: subs.filter(s => pushDeviceInfo(s.userAgent).kind !== 'desktop').length,
    account: pushAccountState(subs),
    lastDeliveredAt,
    thisDevice: endpoint ? (mine ? pushDeviceState(mine) : 'not-registered') : undefined,
  })
}

// POST — called by the browser on every app open (once notifications are allowed) and after
// pushManager.subscribe(). `endpoint` is globally unique per browser+site install, so upserting on
// it re-points a subscription to whoever is logged in now (e.g. a shared device).
// Answers { heal: true } when this exact registration has stopped receiving (accepted by the push
// service, never confirmed by the device) — the browser then throws it away and subscribes afresh
// (src/lib/push-client.ts), which is what fixed the silently-dead iPhone by hand.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)

  const body = await req.json()
  const { endpoint, keys, userAgent } = body as { endpoint?: string; keys?: { p256dh?: string; auth?: string }; userAgent?: string }
  if (!endpoint || !keys?.p256dh || !keys?.auth) {
    return NextResponse.json({ error: 'Invalid subscription payload' }, { status: 400 })
  }

  const before = await db.pushSubscription.findUnique({
    where: { endpoint },
    select: { userId: true, lastSentAt: true, lastDeliveredAt: true },
  })

  await db.pushSubscription.upsert({
    where: { endpoint },
    update: {
      userId: session.user.id, p256dh: keys.p256dh, auth: keys.auth, userAgent: userAgent ?? null,
      // Handed to another account: its old delivery record says nothing about this person.
      ...(before && before.userId !== session.user.id ? { lastSentAt: null, lastDeliveredAt: null } : {}),
    },
    create: { id: crypto.randomUUID(), userId: session.user.id, endpoint, p256dh: keys.p256dh, auth: keys.auth, userAgent: userAgent ?? null },
    select: { id: true },
  })

  const state = before && before.userId === session.user.id ? pushDeviceState(before) : 'unknown'
  // Auto-heal (tear down + re-subscribe without a tap) only a registration that HAS confirmed a push
  // before and then stopped. One that never confirmed may just run a service worker from before
  // delivery receipts existed (it updates on the next app open) — tearing that down could leave a
  // working phone with no registration at all if the re-subscribe needs a tap. Those get the
  // banner's "Repair now" button instead (a tap — works on iOS too).
  return NextResponse.json({ ok: true, state, heal: state === 'broken' && !!before?.lastDeliveredAt })
}

export async function DELETE(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)

  const body = await req.json()
  const { endpoint } = body as { endpoint?: string }
  if (!endpoint) return NextResponse.json({ error: 'endpoint is required' }, { status: 400 })

  await db.pushSubscription.deleteMany({ where: { endpoint, userId: session.user.id } })
  return NextResponse.json({ ok: true })
}
