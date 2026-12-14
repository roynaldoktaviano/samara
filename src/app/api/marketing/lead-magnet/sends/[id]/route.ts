import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'
import { formAttribution, readFormAttribution } from '@/lib/form-attribution'
import { journeyPageViews, visitorIdOf } from '@/lib/subscriber-journey'
import { leadMagnetScope } from '@/lib/lead-magnet'

// Lead Magnet › one request's detail page: the send, its attribution (this request's own, else the
// subscriber's first sign-up — trackingFrom says which), the links clicked in the email and the visit
// that ended in this request.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { id } = await params
  const send = await db.leadMagnetSend.findUnique({ where: { id } })
  if (!send) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const byEmail = { equals: send.email, mode: 'insensitive' as const }
  const [subscriber, leads, clicks, rule] = await Promise.all([
    send.subscriberId
      ? db.newsletterSubscriber.findUnique({ where: { id: send.subscriberId }, select: { id: true, rawPayload: true } })
      : db.newsletterSubscriber.findFirst({ where: { email: byEmail }, select: { id: true, rawPayload: true } }),
    db.lead.findMany({ where: { email: byEmail, deletedAt: null }, orderBy: { updatedAt: 'desc' }, select: { id: true, name: true, owner: { select: { name: true } } }, take: 5 }),
    db.leadMagnetClick.findMany({ where: { sendId: send.id }, orderBy: { clickedAt: 'desc' }, take: 100, select: { id: true, url: true, clickedAt: true } }),
    send.destinationRuleId ? db.leadMagnetDestination.findUnique({ where: { id: send.destinationRuleId }, select: { urlMatch: true } }) : null,
  ])

  const own = readFormAttribution(send.tracking)
  const signup = !own && subscriber ? formAttribution(subscriber.rawPayload) : null
  // This request's browser first; the sign-up's too, since it's usually the same person browsing on.
  const visitorIds = [visitorIdOf(send.tracking), visitorIdOf(subscriber?.rawPayload)]
  const pageViews = await journeyPageViews(db, { visitorIds, leadIds: leads.map(l => l.id), submittedAt: [send.createdAt] })

  // The guest's Lead (linked when they became one — src/lib/lead-magnet-lead.ts; else same email) and
  // who holds the Chat › Email thread the PDF email was filed in.
  const lead = (send.leadId && leads.find(l => l.id === send.leadId)) || leads[0] || null
  const thread = send.conversationId
    ? await db.emailInboxConversation.findUnique({ where: { id: send.conversationId }, select: { id: true, assignedTo: { select: { name: true } } } })
    : null

  return NextResponse.json({
    lead: lead ? { id: lead.id, name: lead.name, ownerName: lead.owner?.name ?? null, linked: lead.id === send.leadId } : null,
    thread: thread ? { id: thread.id, assignedToName: thread.assignedTo?.name ?? null } : null,
    send: { ...send, tracking: own ?? signup, trackingFrom: own ? 'request' : signup ? 'signup' : null, subscriberId: send.subscriberId ?? subscriber?.id ?? null, scope: leadMagnetScope(rule, send.pageUrl) },
    clicks,
    pageViews,
    journeyTracked: visitorIds.some(Boolean) || leads.length > 0,
  })
}
