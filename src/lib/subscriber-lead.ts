import type { PrismaClient, WhatsappBrand } from '@prisma/client'
import { pickNextSalesUserId } from '@/lib/whatsapp-distribution'
import { ensureLeadForEmailConversation, findEmailThreadLeadId } from '@/lib/email-inbox-lead'
import { WHATSAPP_BRAND_LABELS } from '@/lib/whatsapp-brands'
import { formatDate } from '@/lib/format'

// A subscriber who answers our email becomes a lead (Roy, 14 Dec 2026 — after Fiona, a lead-magnet
// guest, replied to her PDF email and was made a lead by hand). When an inbound email
// (src/app/api/webhooks/email-inbox/route.ts) comes from someone who
//   - got our lead-magnet PDF email or subscriber welcome email in the last 180 days,
//   - has no Lead yet, and whose email no rep's address / own thread already claims,
//   - and isn't an auto-reply (out of office, bounce),
// then: a sales owner is picked by round-robin (Leads Distribution › Website pool of that email's
// brand, else Samara's), the Chat › Email thread goes to them (the unassigned one the PDF email was
// filed in, if any), and a Lead is made from the thread (src/lib/email-inbox-lead.ts — first
// contact = this email, + their sign-up / PDF requests with attribution, src/lib/lead-magnet-lead.ts)
// marked as a former subscriber (Lead.subscriberId → "Subscriber" pill). Email never opens a deal
// by itself — the owner does ("Create deal"), as for every email lead.

const REPLY_WINDOW_MS = 180 * 24 * 60 * 60 * 1000

export interface SubscriberReply {
  ownerId: string
  brand: WhatsappBrand
  /** Which of our emails they had: the lead-magnet PDF email or the welcome email */
  kind: 'LEAD_MAGNET' | 'WELCOME'
  destinationName: string | null
}

type InboundEmail = { subject?: string | null; headers?: Record<string, unknown> | null }

/** Out-of-office / vacation / bounce / list mail — never a person answering. */
export function isAutoReply(email: InboundEmail, fromEmail: string): boolean {
  const h = Object.fromEntries(Object.entries(email.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v ?? '').toLowerCase()]))
  if (h['auto-submitted'] && h['auto-submitted'] !== 'no') return true
  if (h['x-autoreply'] || h['x-autorespond'] || h['x-autoresponder'] || h['x-auto-response-suppress']?.includes('all')) return true
  if (/^(auto_reply|bulk|junk|list)$/.test((h['precedence'] ?? '').trim())) return true
  if (/^(mailer-daemon|postmaster|no-?reply|do-?not-?reply)@/i.test(fromEmail)) return true
  return /^\s*(auto(matic)?[\s-]*(reply|response)|out of (the )?office|autoreply|away from|undeliverable|delivery status notification|mail delivery (failed|subsystem))/i.test(email.subject ?? '')
}

/** Decides (and reserves a round-robin turn for) a subscriber's reply — null = not one, route as usual. */
export async function subscriberReplyRouting(db: PrismaClient, fromEmail: string, email: InboundEmail): Promise<SubscriberReply | null> {
  if (isAutoReply(email, fromEmail)) return null
  if (await findEmailThreadLeadId(db, fromEmail, null)) return null
  const since = new Date(Date.now() - REPLY_WINDOW_MS)
  const byEmail = { equals: fromEmail, mode: 'insensitive' as const }
  const [magnet, welcome] = await Promise.all([
    db.leadMagnetSend.findFirst({ where: { email: byEmail, status: 'SENT', sentAt: { gte: since } }, orderBy: { sentAt: 'desc' }, select: { brand: true, sentAt: true, destinationName: true } }),
    db.subscriberWelcomeSend.findFirst({ where: { email: byEmail, status: 'SENT', sentAt: { gte: since } }, orderBy: { sentAt: 'desc' }, select: { brand: true, sentAt: true } }),
  ])
  const latest = magnet && (!welcome || (magnet.sentAt ?? 0) >= (welcome.sentAt ?? 0))
    ? { brand: magnet.brand, kind: 'LEAD_MAGNET' as const, destinationName: magnet.destinationName }
    : welcome ? { brand: welcome.brand, kind: 'WELCOME' as const, destinationName: null } : null
  if (!latest) return null
  const ownerId = await pickNextSalesUserId(db, latest.brand, 'WEBSITE')
    ?? (latest.brand !== 'SAMARA' ? await pickNextSalesUserId(db, 'SAMARA', 'WEBSITE') : null)
  // Nobody in the pool → the thread stays unassigned and the admins are told, as for any email.
  if (!ownerId) return null
  return { ownerId, ...latest }
}

/** After the email is saved in its (now owned) thread: the Lead, marked as a former subscriber. */
export async function createSubscriberLead(db: PrismaClient, conversationId: string, reply: SubscriberReply): Promise<string | null> {
  const leadId = await ensureLeadForEmailConversation(db, conversationId)
  if (!leadId) return null
  const lead = await db.lead.findUnique({ where: { id: leadId }, select: { email: true, notes: true, subscriberId: true } })
  const sub = lead?.email
    ? await db.newsletterSubscriber.findFirst({ where: { email: { equals: lead.email, mode: 'insensitive' } }, select: { id: true, name: true, source: true, subscribedAt: true } })
    : null
  const brandName = WHATSAPP_BRAND_LABELS[reply.brand]
  const what = reply.kind === 'LEAD_MAGNET'
    ? `the ${brandName} lead-magnet PDF email${reply.destinationName ? ` (${reply.destinationName})` : ''}`
    : `the ${brandName} subscriber welcome email`
  const since = sub ? ` Subscribed ${formatDate(sub.subscribedAt)} via ${sub.source === 'LEAD_MAGNET' ? 'a lead-magnet form' : 'the newsletter form'}.` : ''
  const note = `Former subscriber — replied to ${what}; made a lead automatically (round-robin).${since}`
  const destination = reply.destinationName
    ? await db.destination.findFirst({ where: { name: { equals: reply.destinationName, mode: 'insensitive' } }, select: { id: true } })
    : null
  await db.lead.update({
    where: { id: leadId },
    data: {
      source: `EMAIL_${reply.brand}`,
      ...(destination ? { destinationId: destination.id } : {}),
      ...(sub ? { subscriberId: sub.id } : {}),
      ...(reply.brand !== 'SAMARA' && { productInterest: brandName }),
      notes: lead?.notes ? `${lead.notes}\n\n${note}` : note,
    },
  })
  return leadId
}
