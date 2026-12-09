import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'
import { markEmailUnsubscribed, parseSubscriberBrand, upsertSubscriber } from '@/lib/subscribers'

// Edit one subscriber: brand / name / junk flag, or (un)subscribe them.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { id } = await params
  const sub = await db.newsletterSubscriber.findUnique({ where: { id } })
  if (!sub) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const body = await req.json().catch(() => ({}))

  const data: Record<string, unknown> = {}
  if ('brand' in body) data.brand = body.brand ? parseSubscriberBrand(body.brand) : null
  if (typeof body.name === 'string') data.name = body.name.trim() || null
  if (typeof body.isJunk === 'boolean') { data.isJunk = body.isJunk; data.junkReason = body.isJunk ? (sub.junkReason ?? 'Marked by marketing') : null }
  if (Object.keys(data).length) await db.newsletterSubscriber.update({ where: { id }, data })

  if (body.status === 'UNSUBSCRIBED') {
    await db.emailUnsubscribe.upsert({ where: { email: sub.email }, update: {}, create: { email: sub.email, reason: `Unsubscribed by ${session.user.name ?? 'marketing'}` } })
    await markEmailUnsubscribed(db, sub.email)
  } else if (body.status === 'SUBSCRIBED') {
    await upsertSubscriber(db, { email: sub.email, source: 'MANUAL', consentText: `Re-subscribed by ${session.user.name ?? 'marketing'}` })
  }
  return NextResponse.json({ ok: true })
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { id } = await params
  await db.newsletterSubscriber.deleteMany({ where: { id } })
  return NextResponse.json({ ok: true })
}
