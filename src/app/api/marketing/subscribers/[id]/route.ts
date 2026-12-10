import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'
import { markEmailUnsubscribed, parseSubscriberBrand, subscriberCategory, upsertSubscriber } from '@/lib/subscribers'
import { formAttribution, readFormAttribution } from '@/lib/form-attribution'
import { journeyPageViews, visitorIdOf } from '@/lib/subscriber-journey'

// Subscriber detail panel (Marketing › Subscribers, click a row): the sign-up's attribution
// (UTMs / first touch / landing / device off the first form payload), every lead-magnet request
// with opened / downloaded / replied, the campaigns / newsletters mailed to them, and their website
// journey (the visits that ended in their forms — src/lib/subscriber-journey.ts).
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { id } = await params
  const sub = await db.newsletterSubscriber.findUnique({ where: { id } })
  if (!sub) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const byEmail = { equals: sub.email, mode: 'insensitive' as const }

  const [sends, campaigns, newsletters, leads, unsub] = await Promise.all([
    db.leadMagnetSend.findMany({
      where: { OR: [{ subscriberId: sub.id }, { email: byEmail }] }, orderBy: { createdAt: 'desc' }, take: 50,
      select: {
        id: true, brand: true, destinationName: true, pageUrl: true, status: true, error: true, sentAt: true, repliedAt: true, createdAt: true,
        openedAt: true, openCount: true, downloadedAt: true, lastDownloadedAt: true, downloadCount: true, pdfUrl: true, tracking: true, conversationId: true,
        clickedAt: true, clickCount: true, lastClickUrl: true,
      },
    }),
    db.campaignRecipient.findMany({
      where: { email: byEmail }, orderBy: { createdAt: 'desc' }, take: 50,
      select: { id: true, status: true, sentAt: true, openedAt: true, openCount: true, clickedAt: true, clickCount: true, lastClickUrl: true, unsubscribedAt: true, createdAt: true, campaign: { select: { name: true, subject: true } } },
    }),
    db.newsletterRecipient.findMany({
      where: { email: byEmail }, orderBy: { createdAt: 'desc' }, take: 50,
      select: { id: true, status: true, openedAt: true, openCount: true, clickedAt: true, clickCount: true, lastClickUrl: true, createdAt: true, newsletter: { select: { subject: true } } },
    }),
    db.lead.findMany({ where: { email: byEmail }, select: { id: true, name: true, createdAt: true }, take: 5 }),
    db.emailUnsubscribe.findFirst({ where: { email: byEmail }, select: { reason: true, createdAt: true } }),
  ])

  const { rawPayload, ...rest } = sub
  const visitorIds = [visitorIdOf(rawPayload), ...sends.map(s => visitorIdOf(s.tracking))]
  // The visit behind each form: their sign-up and every lead-magnet request
  const pageViews = await journeyPageViews(db, { visitorIds, leadIds: leads.map(l => l.id), submittedAt: [sub.createdAt, ...sends.map(s => s.createdAt)] })
  return NextResponse.json({
    subscriber: { ...rest, category: subscriberCategory(sub.subscribedAt), unsubscribed: sub.status === 'UNSUBSCRIBED' || !!unsub, unsubscribeReason: unsub?.reason ?? null },
    attribution: formAttribution(rawPayload),
    sends: sends.map(s => ({ ...s, tracking: readFormAttribution(s.tracking) })),
    campaigns: campaigns.map(c => ({ ...c, name: c.campaign.name, subject: c.campaign.subject, campaign: undefined })),
    newsletters: newsletters.map(n => ({ ...n, subject: n.newsletter.subject, newsletter: undefined })),
    leads,
    pageViews,
    journeyTracked: visitorIds.some(Boolean) || leads.length > 0,
  })
}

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
