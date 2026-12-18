import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { getDb } from '@/lib/get-db'
import { requireRole } from '@/lib/auth-guard'
import { resolveContactPerson } from '@/lib/contact-person'
import { journeyPageViews, visitorIdOf } from '@/lib/subscriber-journey'

/**
 * Contact profile › Marketing: everything marketing knows about this person, by their email
 * addresses (subscribers / lead magnets / campaigns are kept per address, not per lead):
 * newsletter subscriptions, lead-magnet PDF requests, welcome / campaign / newsletter emails,
 * unsubscribe, and the website visits behind their sign-up forms (subscribers' page views aren't
 * claimed onto a lead — src/lib/subscriber-journey.ts).
 * Same anchors as /api/contacts/profile.
 */
export async function GET(req: NextRequest) {
  const auth = await requireRole(['ADMIN', 'SUPER_ADMIN', 'SALES', 'MARKETING'])
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const sp = req.nextUrl.searchParams
  const anchor = { leadId: sp.get('leadId'), customerId: sp.get('customerId'), subscriberId: sp.get('subscriberId') }
  try {
    const person = await resolveContactPerson(db, (auth.session.user as { role?: string }).role, auth.session.user.id, anchor)
    if (!person) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const { emails } = person
    const leadIds = person.leads.map(l => l.id)
    const byEmail = emails.map(e => ({ email: { equals: e, mode: 'insensitive' as const } }))

    const [subscribers, leadMagnets, welcomes, unsubscribes, campaigns, newsletters] = await Promise.all([
      byEmail.length ? db.newsletterSubscriber.findMany({
        where: { OR: byEmail },
        orderBy: { subscribedAt: 'desc' },
        select: { id: true, email: true, brand: true, source: true, status: true, subscribedAt: true, unsubscribedAt: true, website: true, pageUrl: true, isJunk: true, rawPayload: true, createdAt: true },
      }) : [],
      db.leadMagnetSend.findMany({
        where: { OR: [
          ...byEmail,
          ...(leadIds.length ? [{ leadId: { in: leadIds } }] : []),
          ...(person.customer ? [{ customerId: person.customer.id }] : []),
        ] },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: {
          id: true, email: true, brand: true, destinationName: true, pageUrl: true, status: true, sentAt: true, createdAt: true,
          openedAt: true, openCount: true, downloadedAt: true, downloadCount: true, clickedAt: true, clickCount: true, repliedAt: true, tracking: true,
        },
      }), // an empty OR matches nothing
      byEmail.length ? db.subscriberWelcomeSend.findMany({
        where: { OR: byEmail },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: { id: true, email: true, brand: true, status: true, sentAt: true, createdAt: true },
      }) : [],
      byEmail.length ? db.emailUnsubscribe.findMany({
        where: { OR: byEmail },
        select: { email: true, reason: true, createdAt: true },
      }) : [],
      // Raw: lower(email) uses the CampaignRecipient_email_lower_idx index (scripts/migrate-lead-customer-link.ts)
      emails.length ? db.$queryRaw<{
        id: string; email: string; status: string; sentAt: Date | null; openedAt: Date | null; openCount: number
        clickedAt: Date | null; clickCount: number; lastClickUrl: string | null; unsubscribedAt: Date | null
        campaignId: string; campaignName: string; subject: string
      }[]>`
        SELECT r.id, r.email, r.status::text AS status, r."sentAt", r."openedAt", r."openCount", r."clickedAt", r."clickCount",
               r."lastClickUrl", r."unsubscribedAt", c.id AS "campaignId", c.name AS "campaignName", c.subject
        FROM "CampaignRecipient" r JOIN "EmailCampaign" c ON c.id = r."campaignId"
        WHERE lower(r.email) IN (${Prisma.join(emails)})
        ORDER BY coalesce(r."sentAt", r."createdAt") DESC
        LIMIT 100` : [],
      emails.length ? db.$queryRaw<{
        id: string; email: string; status: string; createdAt: Date; openedAt: Date | null; openCount: number
        clickedAt: Date | null; clickCount: number; lastClickUrl: string | null; subject: string
      }[]>`
        SELECT r.id, r.email, r.status, r."createdAt", r."openedAt", r."openCount", r."clickedAt", r."clickCount", r."lastClickUrl", n.subject
        FROM "NewsletterRecipient" r JOIN "NewsletterEmail" n ON n.id = r."newsletterId"
        WHERE lower(r.email) IN (${Prisma.join(emails)})
        ORDER BY r."createdAt" DESC
        LIMIT 100` : [],
    ])

    // The visits that ended in their newsletter / lead-magnet forms (browser visitorId off each form)
    const pageViews = await journeyPageViews(db, {
      visitorIds: [...subscribers.map(s => visitorIdOf(s.rawPayload)), ...leadMagnets.map(m => visitorIdOf(m.tracking))],
      submittedAt: [...subscribers.map(s => s.createdAt), ...leadMagnets.map(m => m.createdAt)],
    })

    return NextResponse.json({
      emails,
      subscribers: subscribers.map(({ rawPayload: _r, createdAt: _c, ...s }) => s),
      leadMagnets: leadMagnets.map(({ tracking: _t, ...m }) => m),
      welcomes, unsubscribes, campaigns, newsletters, pageViews,
    })
  } catch (error) {
    console.error('Error loading contact marketing data:', error)
    return NextResponse.json({ error: 'Failed to load marketing data' }, { status: 500 })
  }
}
