import type { PrismaClient } from '@prisma/client'
import { recordLeadOwner } from '@/lib/whatsapp-lead'
import { recordLeadContact } from '@/lib/lead-contact'
import { attachSubscriberHistoryToLead } from '@/lib/lead-magnet-lead'

// An email thread has no leadId column — its Lead is the one with the sender's address
// (the inbound webhook routes and moves pipeline stages by that same match, see
// src/app/api/webhooks/email-inbox/route.ts). So changing the lead's email in the panel
// unlinks it from this thread.

/** The thread's Lead: same email, preferring one held by the thread's owner, else the newest. */
export async function findEmailThreadLeadId(db: PrismaClient, fromEmail: string, assignedToId: string | null): Promise<string | null> {
  const email = fromEmail.trim()
  if (!email) return null
  const where = { deletedAt: null, email: { equals: email, mode: 'insensitive' as const } }
  const own = assignedToId
    ? await db.lead.findFirst({ where: { ...where, ownerId: assignedToId }, orderBy: { updatedAt: 'desc' }, select: { id: true } })
    : null
  if (own) return own.id
  const any = await db.lead.findFirst({ where, orderBy: { updatedAt: 'desc' }, select: { id: true } })
  if (any) return any.id
  // A lead is archived once it becomes a booking, but its deal stays on the board until Won —
  // show that lead (and its Booking Confirmation / Send Invoice 1 deal) rather than "Create lead".
  const booked = await db.lead.findFirst({
    where: {
      deletedAt: { not: null }, bookingId: { not: null }, email: where.email,
      deals: { some: { deletedAt: null, bookingId: { not: null }, stage: { in: ['BOOKING_CONFIRMATION', 'INVOICE_SENT'] } } },
    },
    orderBy: { updatedAt: 'desc' },
    select: { id: true },
  })
  return booked?.id ?? null
}

/**
 * The email panel's "Create lead": reuses a Lead with the sender's address, otherwise makes one
 * from the From name/address, owned by whoever holds the thread (as for WA/IG chats), with their
 * latest email as its first contact. Either way their lead-magnet requests are linked to it
 * (src/lib/lead-magnet-lead.ts).
 */
export async function ensureLeadForEmailConversation(db: PrismaClient, conversationId: string): Promise<string | null> {
  const conv = await db.emailInboxConversation.findUnique({
    where: { id: conversationId },
    select: { fromEmail: true, fromName: true, assignedToId: true },
  })
  if (!conv) return null

  const existingId = await findEmailThreadLeadId(db, conv.fromEmail, conv.assignedToId)
  if (existingId) {
    const lead = await db.lead.findUnique({ where: { id: existingId }, select: { ownerId: true } })
    if (lead && !lead.ownerId && conv.assignedToId) await recordLeadOwner(db, existingId, conv.assignedToId, 'AUTO_DISTRIBUTION')
    await attachSubscriberHistoryToLead(db, existingId).catch(e => console.error('[email lead] subscriber history link failed', e))
    return existingId
  }

  // "Rina Tan" → Rina / Tan; no display name → the address' local part ("rina.tan") as first name.
  const displayName = conv.fromName?.trim().replace(/^["']|["']$/g, '') || null
  const parts = displayName?.split(/\s+/) ?? []
  const firstName = displayName ? parts[0] : conv.fromEmail.split('@')[0]
  const lead = await db.lead.create({
    data: {
      name: displayName || conv.fromEmail,
      firstName,
      lastName: displayName && parts.length > 1 ? parts.slice(1).join(' ') : null,
      email: conv.fromEmail.toLowerCase(),
      source: 'EMAIL_SAMARA',
      entrySource: 'EMAIL',
      ownerId: conv.assignedToId,
      ownerAssignedAt: conv.assignedToId ? new Date() : null,
      stage: 'NEW',
      stageUpdatedAt: new Date(),
    },
    select: { id: true },
  })
  if (conv.assignedToId) {
    await db.leadAssignmentLog.create({ data: { leadId: lead.id, toUserId: conv.assignedToId, reason: 'AUTO_DISTRIBUTION' } })
  }
  // The email that made them a lead → their first contact in Submissions (src/lib/lead-contact.ts)
  const firstIn = await db.emailInboxMessage.findFirst({
    where: { conversationId, direction: 'IN' }, orderBy: { createdAt: 'desc' }, select: { body: true, createdAt: true },
  })
  if (firstIn) {
    await recordLeadContact(db, { leadId: lead.id, channel: 'EMAIL', emailConversationId: conversationId, message: firstIn.body, isFirstContact: true, createdAt: firstIn.createdAt })
    await db.lead.update({ where: { id: lead.id }, data: { lastInboundAt: firstIn.createdAt } })
  }
  // A lead-magnet guest's PDF request(s) + ad attribution + page views come with them
  await attachSubscriberHistoryToLead(db, lead.id).catch(e => console.error('[email lead] subscriber history link failed', e))
  return lead.id
}
