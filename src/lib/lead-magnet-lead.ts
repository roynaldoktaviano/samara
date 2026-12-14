import type { Prisma, PrismaClient, WhatsappBrand } from '@prisma/client'
import { formPageUrl, formTouchColumns } from '@/lib/website-form-intake'
import { readFormAttribution, type FormAttribution } from '@/lib/form-attribution'
import { finalizeInquiry } from '@/lib/contact-attribution'
import { claimVisitorPageViews } from '@/lib/page-view-attribution'
import { visitorIdOf } from '@/lib/subscriber-journey'

// A lead-magnet guest is a subscriber, not a lead (src/lib/lead-magnet.ts) — until they turn into one
// (Roy, 14 Dec 2026: Fiona answered the PDF email and became a lead). From then on their PDF
// request(s) belong to the lead:
//   - LeadMagnetSend.leadId → the lead (Marketing › Lead Magnet links to it);
//   - each request becomes an Inquiry (source LEAD_MAGNET) with the same attribution columns an
//     enquiry form gets (src/lib/website-form-intake.ts formTouchColumns) — so it shows in the lead's
//     Submissions, and the ad that brought them (UTMs, fbclid / gclid, Meta cookies, consent) reaches
//     their deals' attribution, Won Attribution and the offline-conversion feeds;
//   - the browser's page views (website journey) move to the lead.
// Called wherever a lead with an email appears or hears from us by email: the email thread's
// "Create lead", an inbound email from a lead, and a website enquiry form. Idempotent.

export const LEAD_MAGNET_INQUIRY_SOURCE = 'LEAD_MAGNET'

type SendRow = {
  id: string; email: string; brand: WhatsappBrand; destinationName: string | null
  pageUrl: string | null; tracking: Prisma.JsonValue; rawPayload: Prisma.JsonValue; subscriberId: string | null; createdAt: Date
}

const asObject = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null

/** A stored attribution summary back to form-field names, so formTouchColumns can read it. */
function payloadFromAttribution(a: FormAttribution, pageUrl: string | null): Record<string, unknown> {
  const c = a.current, f = a.firstTouch
  return {
    'page-url': pageUrl ?? a.pageUrl ?? '',
    utm_source: c.source, utm_medium: c.medium, utm_campaign: c.campaign, utm_term: c.term, utm_content: c.content,
    gclid: c.gclid, gbraid: c.gbraid, wbraid: c.wbraid, fbclid: c.fbclid, msclkid: c.msclkid,
    ...(f ? {
      ft_utm_source: f.source, ft_utm_medium: f.medium, ft_utm_campaign: f.campaign, ft_utm_term: f.term, ft_utm_content: f.content,
      ft_ts: f.at, ft_gclid: f.gclid, ft_fbclid: f.fbclid, ft_landing_url: f.landingUrl, ft_referrer: f.referrer,
    } : {}),
    landing_url: a.landingUrl, referrer: a.referrer, visitor_ip: a.ipAddress, user_agent: a.userAgent,
    ad_consent: a.adConsent, country: a.country, visitorId: a.visitorId,
  }
}

/**
 * The form payload of one request: its own raw copy (kept since 14 Dec 2026), else the subscriber's
 * sign-up payload when it is this same request (same form page), else rebuilt from the stored
 * attribution summary (no Meta cookies / session attributes then).
 */
async function requestPayload(db: PrismaClient, send: SendRow): Promise<Record<string, unknown>> {
  const own = asObject(send.rawPayload)
  if (own) return own
  const sub = send.subscriberId
    ? await db.newsletterSubscriber.findUnique({ where: { id: send.subscriberId }, select: { rawPayload: true } })
    : await db.newsletterSubscriber.findFirst({ where: { email: { equals: send.email, mode: 'insensitive' } }, select: { rawPayload: true } })
  const signup = asObject(sub?.rawPayload)
  if (signup && send.pageUrl && formPageUrl(signup) === send.pageUrl) return signup
  const a = readFormAttribution(send.tracking)
  return a ? payloadFromAttribution(a, send.pageUrl) : { 'page-url': send.pageUrl ?? '' }
}

/** Links this lead's lead-magnet requests (same email) to it — see the top of the file. Returns how many were new. */
export async function attachLeadMagnetToLead(db: PrismaClient, leadId: string): Promise<number> {
  const lead = await db.lead.findUnique({ where: { id: leadId }, select: { email: true, deletedAt: true } })
  const email = lead?.email?.trim()
  if (!email || lead?.deletedAt) return 0
  const sends = await db.leadMagnetSend.findMany({
    where: { email: { equals: email, mode: 'insensitive' }, OR: [{ leadId: null }, { leadId }] },
    orderBy: { createdAt: 'asc' },
    select: { id: true, email: true, brand: true, destinationName: true, pageUrl: true, tracking: true, rawPayload: true, subscriberId: true, createdAt: true, leadId: true },
  })
  let added = 0
  for (const send of sends) {
    if (send.leadId !== leadId) await db.leadMagnetSend.update({ where: { id: send.id }, data: { leadId } })
    const existing = await db.inquiry.findFirst({
      where: { source: LEAD_MAGNET_INQUIRY_SOURCE, rawPayload: { path: ['leadMagnetSendId'], equals: send.id } },
      select: { id: true },
    })
    if (existing) continue

    const raw = await requestPayload(db, send)
    const url = send.pageUrl || formPageUrl(raw) || null
    let website: string | null = null
    try { website = url ? new URL(url).hostname : null } catch { website = null }
    const { columns } = formTouchColumns(raw)
    const inquiry = await db.inquiry.create({
      select: { id: true },
      data: {
        source: LEAD_MAGNET_INQUIRY_SOURCE,
        leadId,
        tripType: `Lead magnet – ${send.destinationName || 'PDF'}`,
        website, url,
        ...columns,
        brand: send.brand,
        rawPayload: { ...raw, leadMagnetSendId: send.id } as Prisma.InputJsonValue,
        createdAt: send.createdAt,
      },
    })
    added++
    await finalizeInquiry(db, inquiry.id, { brand: send.brand })
    const visitorId = visitorIdOf(raw)
    if (visitorId) await claimVisitorPageViews(db, visitorId, { leadId }, send.createdAt)
  }
  return added
}
