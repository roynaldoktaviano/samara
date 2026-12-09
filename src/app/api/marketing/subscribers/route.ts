import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'
import {
  newSubscriberCutoff, readSubscriberFilter, subscriberCategory, subscriberWhere, unsubscribedEmailList, upsertSubscriber,
  parseSubscriberBrand, SUBSCRIBER_BRANDS,
} from '@/lib/subscribers'

// Marketing › Subscribers list (src/lib/subscribers.ts). Category / unsubscribed are worked out
// per request, so New → Old happens by itself as time passes.
export async function GET(req: NextRequest) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const sp = req.nextUrl.searchParams
  const filter = readSubscriberFilter(sp)
  const page = Math.max(1, parseInt(sp.get('page') ?? '1') || 1)
  const limit = Math.min(Math.max(parseInt(sp.get('limit') ?? '50') || 50, 1), 500)
  const now = new Date()
  const unsub = await unsubscribedEmailList(db)
  const unsubSet = new Set(unsub.map(e => e.toLowerCase()))
  const where = subscriberWhere(filter, unsub, now)

  const cutoff = newSubscriberCutoff(now)
  const activeBase = subscriberWhere({ status: 'SUBSCRIBED' }, unsub, now)
  const [rows, total, byBrandNew, byBrandOld, unsubscribedCount, junkCount] = await Promise.all([
    db.newsletterSubscriber.findMany({ where, orderBy: { subscribedAt: 'desc' }, skip: (page - 1) * limit, take: limit, select: {
      id: true, email: true, name: true, brand: true, source: true, subscribedAt: true, consent: true, consentText: true,
      website: true, pageUrl: true, status: true, unsubscribedAt: true, isJunk: true, junkReason: true,
    } }),
    db.newsletterSubscriber.count({ where }),
    db.newsletterSubscriber.groupBy({ by: ['brand'], where: { AND: [activeBase, { subscribedAt: { gte: cutoff } }] }, _count: { _all: true } }),
    db.newsletterSubscriber.groupBy({ by: ['brand'], where: { AND: [activeBase, { subscribedAt: { lt: cutoff } }] }, _count: { _all: true } }),
    db.newsletterSubscriber.count({ where: subscriberWhere({ status: 'UNSUBSCRIBED', includeJunk: true }, unsub, now) }),
    db.newsletterSubscriber.count({ where: { isJunk: true } }),
  ])
  // Active (subscribed, not junk) per brand: { SAMARA: { NEW: 12, OLD: 40 }, … }
  const counts: Record<string, { NEW: number; OLD: number }> = {}
  for (const g of byBrandNew) (counts[g.brand ?? 'NONE'] ??= { NEW: 0, OLD: 0 }).NEW = g._count._all
  for (const g of byBrandOld) (counts[g.brand ?? 'NONE'] ??= { NEW: 0, OLD: 0 }).OLD = g._count._all

  return NextResponse.json({
    rows: rows.map(r => ({
      ...r,
      category: subscriberCategory(r.subscribedAt, now),
      unsubscribed: r.status === 'UNSUBSCRIBED' || unsubSet.has(r.email.toLowerCase()),
    })),
    total, counts, unsubscribedCount, junkCount,
  })
}

// Add one by hand (Marketing › Subscribers › Add)
export async function POST(req: NextRequest) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const body = await req.json().catch(() => ({}))
  const email = String(body.email ?? '').trim()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: 'A valid email address is required' }, { status: 400 })
  const brand = parseSubscriberBrand(body.brand)
  if (body.brand && !brand) return NextResponse.json({ error: `Brand must be one of ${SUBSCRIBER_BRANDS.join(', ')}` }, { status: 400 })
  const date = body.subscribedAt ? new Date(body.subscribedAt) : null
  const res = await upsertSubscriber(db, {
    email, name: typeof body.name === 'string' ? body.name : null, brand, source: 'MANUAL',
    subscribedAt: date && !isNaN(date.getTime()) && date <= new Date() ? date : null,
    consentText: typeof body.consentText === 'string' && body.consentText.trim() ? body.consentText : `Added by ${session.user.name ?? session.user.email ?? 'staff'}`,
  })
  if (!res) return NextResponse.json({ error: 'Invalid email address' }, { status: 400 })
  return NextResponse.json(res)
}
