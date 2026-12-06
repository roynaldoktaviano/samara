import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

// Delivery receipt: public/sw.js calls this from its `push` handler, i.e. only once a push has
// physically reached the device. This is the one signal that a registration really works — the
// push service's 201 on send does not (see src/lib/push-health.ts). The service worker's fetch
// carries the session cookie; with no session (logged out 30+ days) the receipt is just lost.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)

  const { endpoint } = (await req.json().catch(() => ({}))) as { endpoint?: string }
  if (!endpoint) return NextResponse.json({ error: 'endpoint is required' }, { status: 400 })

  const { count } = await db.pushSubscription.updateMany({ where: { endpoint }, data: { lastDeliveredAt: new Date() } })
  return NextResponse.json({ ok: true, known: count > 0 })
}
