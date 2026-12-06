import type { LeadAssignmentReason, Prisma, PrismaClient, WhatsappBrand } from '@prisma/client'
import { pickNextSalesUserId } from '@/lib/whatsapp-distribution'
import { isSalesUserStillEmployed } from '@/lib/sales-availability'
import { sendPushToUser } from '@/lib/push'
import { recordLeadOutbound } from '@/lib/lead-stage-auto'
import { findChatLeadByName } from '@/lib/lead-name-match'
import { findCustomerIdByPhone, findLeadByIdentity, toE164 } from '@/lib/contact-identity'
import { NO_LEAD_CHAT_CATEGORIES, isNoLeadChatCategory } from '@/lib/whatsapp-chat-category'

// Links WhatsApp chats into the Lead pipeline. The pipeline stage lives on Lead only —
// a chat just points at its Lead (WhatsappConversation.leadId) and carries a triage
// `category`. A Lead is only created once a chat is categorised SALES, so spam/vendor/
// guest chats never clutter the Leads list. Chat owner = lead owner: whenever a chat's
// assignedToId changes, syncLeadOwner() moves the Lead with it.

export { WHATSAPP_CHAT_CATEGORIES, WHATSAPP_CHAT_CATEGORY_LABEL, isWhatsappChatCategory, type WhatsappChatCategory } from '@/lib/whatsapp-chat-category'

// A WhatsApp number (wa_id, digits with country code) is matched to Leads/Guests by its exact
// E.164 form only — never by a partial / last-N-digits search (src/lib/contact-identity.ts).
// A lead/guest whose stored phone has no country code ("0812…") therefore can't match by phone.
function waE164(phone: string): string | null {
  return toE164(phone, { international: true })
}

async function findLeadIdByPhone(db: PrismaClient, phone: string): Promise<string | null> {
  return findLeadByIdentity(db, { phoneE164: waE164(phone) })
}

async function customerExistsByPhone(db: PrismaClient, phone: string): Promise<boolean> {
  return !!(await findCustomerIdByPhone(db, waE164(phone)))
}

// Writes a Lead's new owner + restarts its 24h stagnant clock + logs the hand-over. No-op
// (returns false) when the owner doesn't actually change. Every owner change goes through here.
export async function recordLeadOwner(db: PrismaClient, leadId: string, toUserId: string | null, reason: LeadAssignmentReason): Promise<boolean> {
  const lead = await db.lead.findUnique({ where: { id: leadId }, select: { ownerId: true } })
  if (!lead || lead.ownerId === toUserId) return false
  await db.lead.update({ where: { id: leadId }, data: { ownerId: toUserId, ownerAssignedAt: toUserId ? new Date() : null } })
  await db.leadAssignmentLog.create({ data: { leadId, fromUserId: lead.ownerId, toUserId, reason } })
  return true
}

// Chat owner = lead owner when a chat gets linked to a Lead: a Lead that already has an
// owner pulls the chat to that owner (the rep already working this person keeps them);
// an unowned Lead takes the chat's holder. An inactive owner (resigned / deactivated in
// Freshsales, e.g. Helena) can't open the chat, so it stays with whoever the pool gave it to.
async function reconcileOwnership(db: PrismaClient, conversationId: string, leadId: string): Promise<void> {
  const [lead, conv] = await Promise.all([
    db.lead.findUnique({ where: { id: leadId }, select: { ownerId: true } }),
    db.whatsappConversation.findUnique({ where: { id: conversationId }, select: { assignedToId: true } }),
  ])
  if (!lead || !conv) return
  if (lead.ownerId && lead.ownerId !== conv.assignedToId) {
    // Gone owner: the lead follows the chat's holder instead (one rep holds chat + lead + deal,
    // and the deal maker then reuses that rep rather than spending a second round-robin turn).
    // With no holder the chat stays unassigned, so the "unassigned → admins" notice still fires.
    if (!(await isSalesUserStillEmployed(db, lead.ownerId))) {
      if (conv.assignedToId) await recordLeadOwner(db, leadId, conv.assignedToId, 'AUTO_DISTRIBUTION')
      return
    }
    await db.whatsappConversation.update({ where: { id: conversationId }, data: { assignedToId: lead.ownerId } })
  } else if (!lead.ownerId && conv.assignedToId) {
    await recordLeadOwner(db, leadId, conv.assignedToId, 'AUTO_DISTRIBUTION')
  }
}

// Run once when a conversation is first created (inbound webhook or "New Chat"). An
// existing Lead with the same number → linked + SALES straight away; an existing Guest →
// GUEST. An unknown number: with `createLead` (inbound webhook) it becomes SALES with a new
// Lead named after the WhatsApp profile name (sales edit the details later, or re-triage the
// chat if it's spam/vendor); otherwise ("New Chat" started by staff) it stays UNSORTED for a
// human to triage. Also used by the webhook for an older chat still sitting UNSORTED without
// a Lead. Best-effort by design. Returns the linked Lead (if any) and whether it was just created.
export async function autoLinkNewConversation(db: PrismaClient, conversationId: string, opts: { createLead?: boolean } = {}): Promise<{ leadId: string | null; created: boolean }> {
  const conv = await db.whatsappConversation.findUnique({
    where: { id: conversationId },
    select: { phone: true, contactName: true, brand: true, assignedToId: true, category: true, leadId: true },
  })
  if (!conv || conv.leadId || conv.category !== 'UNSORTED') return { leadId: conv?.leadId ?? null, created: false }

  const leadId = await findLeadIdByPhone(db, conv.phone)
  if (leadId) {
    await db.whatsappConversation.update({ where: { id: conversationId }, data: { leadId, category: 'SALES' } })
    await reconcileOwnership(db, conversationId, leadId)
    return { leadId, created: false }
  }
  if (await customerExistsByPhone(db, conv.phone)) {
    await db.whatsappConversation.update({ where: { id: conversationId }, data: { category: 'GUEST' } })
    return { leadId: null, created: false }
  }
  // Unknown number but the same name as someone already chatting on IG/Messenger/another brand.
  const byName = opts.createLead ? await findChatLeadByName(db, conv.contactName, 'WHATSAPP', conv.brand) : null
  if (byName) {
    await db.lead.updateMany({ where: { id: byName.id, phone: null }, data: { phone: `+${conv.phone}` } })
    await db.whatsappConversation.update({ where: { id: conversationId }, data: { leadId: byName.id, category: 'SALES' } })
    await reconcileOwnership(db, conversationId, byName.id)
    return { leadId: byName.id, created: false }
  }
  if (opts.createLead) {
    await db.whatsappConversation.update({ where: { id: conversationId }, data: { category: 'SALES' } })
    return { leadId: await ensureLeadForConversation(db, conversationId), created: true }
  }
  return { leadId: null, created: false }
}

// Makes sure a SALES chat has a Lead — reusing one with the same number, else creating a
// new one owned by the chat's holder. If staff already replied, the new Lead starts at
// INITIAL_MESSAGE_SENT rather than NEW. Returns the lead id.
export async function ensureLeadForConversation(db: PrismaClient, conversationId: string, actingUserId?: string): Promise<string | null> {
  const conv = await db.whatsappConversation.findUnique({
    where: { id: conversationId },
    select: { phone: true, contactName: true, brand: true, assignedToId: true, leadId: true, firstResponseAt: true, lastInboundAt: true, lastOutboundAt: true },
  })
  if (!conv) return null
  if (conv.leadId) return conv.leadId

  let leadId = await findLeadIdByPhone(db, conv.phone)
  if (!leadId) {
    // Same person already a lead from Instagram/Messenger or another brand's number (same name)?
    const byName = await findChatLeadByName(db, conv.contactName, 'WHATSAPP', conv.brand)
    if (byName) {
      leadId = byName.id
      // Remember the number so this chat matches by phone from now on.
      await db.lead.updateMany({ where: { id: leadId, phone: null }, data: { phone: `+${conv.phone}` } })
    }
  }
  if (!leadId) {
    const name = conv.contactName?.trim() || `+${conv.phone}`
    const parts = name.split(/\s+/)
    const lead = await db.lead.create({
      data: {
        name,
        firstName: conv.contactName?.trim() ? parts[0] : null,
        lastName: conv.contactName?.trim() && parts.length > 1 ? parts.slice(1).join(' ') : null,
        phone: `+${conv.phone}`,
        source: whatsappLeadSource(conv.brand),
        ownerId: conv.assignedToId,
        ownerAssignedAt: conv.assignedToId ? new Date() : null,
        stage: conv.firstResponseAt ? 'INITIAL_MESSAGE_SENT' : 'NEW',
        lastInboundAt: conv.lastInboundAt,
        lastOutboundAt: conv.lastOutboundAt,
        stageUpdatedAt: new Date(),
        stageUpdatedById: actingUserId ?? null,
      },
      select: { id: true },
    })
    leadId = lead.id
    await db.whatsappConversation.update({ where: { id: conversationId }, data: { leadId } })
    if (conv.assignedToId) {
      await db.leadAssignmentLog.create({ data: { leadId, toUserId: conv.assignedToId, reason: 'AUTO_DISTRIBUTION' } })
    }
    return leadId
  }
  await db.whatsappConversation.update({ where: { id: conversationId }, data: { leadId } })
  await reconcileOwnership(db, conversationId, leadId)
  return leadId
}

export function whatsappLeadSource(brand: WhatsappBrand): string {
  return `WHATSAPP_${brand}`
}

// Chat owner = lead owner — call after any change to a conversation's assignedToId. Moves
// the Lead (and the Lead's other chats, e.g. on another brand's number) to the same person.
// A CLAIM (a sales rep taking a chat) never takes the lead from another rep who still works here —
// only an Owner / Admin moves a lead between reps; the claim routes refuse those up front
// (claimBlockedByLeadOwner, src/lib/chat-notice.ts), this is the backstop.
export async function syncLeadOwner(db: PrismaClient, conversationId: string, reason: LeadAssignmentReason): Promise<void> {
  const conv = await db.whatsappConversation.findUnique({ where: { id: conversationId }, select: { leadId: true, assignedToId: true } })
  if (!conv?.leadId) return
  if (reason === 'CLAIM') {
    const lead = await db.lead.findUnique({ where: { id: conv.leadId }, select: { ownerId: true } })
    if (lead?.ownerId && lead.ownerId !== conv.assignedToId && await isSalesUserStillEmployed(db, lead.ownerId)) return
  }
  if (await recordLeadOwner(db, conv.leadId, conv.assignedToId, reason)) {
    await db.whatsappConversation.updateMany({ where: { leadId: conv.leadId, id: { not: conversationId } }, data: { assignedToId: conv.assignedToId } })
  }
}

// Called after every successful staff send. Stamps the reply timestamps and moves the Lead
// along the pipeline (New Enquiry → Initial Message Sent → Follow-ups, see lead-stage-auto.ts).
export async function recordStaffReply(db: PrismaClient, conversationId: string, userId: string): Promise<void> {
  const now = new Date()
  const conv = await db.whatsappConversation.findUnique({ where: { id: conversationId }, select: { firstResponseAt: true, leadId: true, category: true } })
  if (!conv) return
  await db.whatsappConversation.update({
    where: { id: conversationId },
    data: { lastOutboundAt: now, ...(conv.firstResponseAt ? {} : { firstResponseAt: now }) },
  })
  // A Spam / Vendor chat moves no pipeline (retireSpamChatLead)
  if (conv.leadId && !isNoLeadChatCategory(conv.category)) await recordLeadOutbound(db, conv.leadId, userId, now)
}

// Deal stages a spam chat's deal can be in — booked / Won / Lost deals are never touched.
const SPAM_RETIRABLE_STAGES = ['NEW', 'INITIAL_MESSAGE_SENT', 'ACTIVE_COMMUNICATION', 'FOLLOW_UP_1', 'FOLLOW_UP_2'] as const

/**
 * Chat triaged Spam / wrong number or Vendor / Partner (Roy, 3 Dec 2026: no deal, off the pipeline, no lead panel):
 * the open WhatsApp deals this chat opened for its brand are removed, and the Lead itself is
 * archived when this chat was all it had (no other live chat, deal, booking or Freshsales contact).
 * The chat keeps its leadId so moving it back to Sales restores the Lead (restoreChatLead).
 */
export async function retireSpamChatLead(db: PrismaClient, conversationId: string): Promise<{ deals: number; leadArchived: boolean }> {
  const conv = await db.whatsappConversation.findUnique({ where: { id: conversationId }, select: { leadId: true, brand: true } })
  if (!conv?.leadId) return { deals: 0, leadArchived: false }
  const leadId = conv.leadId
  const now = new Date()
  const { count: deals } = await db.deal.updateMany({
    where: { leadId, brand: conv.brand, channel: 'WHATSAPP', deletedAt: null, bookingId: null, stage: { in: [...SPAM_RETIRABLE_STAGES] } },
    data: { deletedAt: now },
  })
  const [lead, otherDeals, otherWa, ig] = await Promise.all([
    db.lead.findUnique({ where: { id: leadId }, select: { deletedAt: true, bookingId: true, freshsalesContactId: true } }),
    db.deal.count({ where: { leadId, deletedAt: null } }),
    db.whatsappConversation.count({ where: { leadId, id: { not: conversationId }, category: { notIn: [...NO_LEAD_CHAT_CATEGORIES] } } }),
    db.instagramConversation.count({ where: { leadId } }),
  ])
  const alone = !!lead && !lead.deletedAt && !lead.bookingId && !lead.freshsalesContactId && !otherDeals && !otherWa && !ig
  if (alone) await db.lead.update({ where: { id: leadId }, data: { deletedAt: now } })
  return { deals, leadArchived: alone }
}

/** Chat moved back out of Spam / Vendor to Sales — its archived Lead (never a booked one) comes back. */
export async function restoreChatLead(db: PrismaClient, conversationId: string): Promise<void> {
  const conv = await db.whatsappConversation.findUnique({ where: { id: conversationId }, select: { leadId: true } })
  if (!conv?.leadId) return
  await db.lead.updateMany({ where: { id: conv.leadId, deletedAt: { not: null }, bookingId: null }, data: { deletedAt: null } })
}

// The other direction of chat owner = lead owner: when a Lead changes hands (claimed or
// reassigned from the Sales Pipeline), its WhatsApp/Instagram chats move with it so the new owner
// can reply. Returns false when `onlyIfUnowned` and someone else got it first.
export async function setLeadOwner(db: PrismaClient, leadId: string, ownerId: string | null, reason: LeadAssignmentReason, onlyIfUnowned = false): Promise<boolean> {
  if (onlyIfUnowned) {
    // Atomic claim — two reps clicking at once can't both win.
    const { count } = await db.lead.updateMany({ where: { id: leadId, ownerId: null }, data: { ownerId, ownerAssignedAt: new Date() } })
    if (count === 0) {
      const current = await db.lead.findUnique({ where: { id: leadId }, select: { ownerId: true } })
      if (current?.ownerId !== ownerId) return false
    } else {
      await db.leadAssignmentLog.create({ data: { leadId, toUserId: ownerId, reason } })
    }
  } else {
    await recordLeadOwner(db, leadId, ownerId, reason)
  }
  await db.whatsappConversation.updateMany({ where: { leadId }, data: { assignedToId: ownerId } })
  await db.instagramConversation.updateMany({ where: { leadId }, data: { assignedToId: ownerId } })
  return true
}

// Which brand's sales pool a website inquiry belongs to. A brand-tagged trip type wins over
// the page's hostname — Otium ("OTIUM - Komodo", "OTIUM (#SL)" picked on the Samara site's
// form, "… #OT") first, then Mischief ("Mischief (#SL)", "Leisure (#MC)", "Diving (MC)");
// otherwise it goes by hostname. Unknown or missing hosts (older forms / Freshsales imports
// don't send a URL) fall back to Samara, the main brand. A bare "OT" trip type is NOT Otium —
// it's what old (2022) Freshsales imports used for Open Trip.
const OTIUM_TRIP_TYPE = /otium|#OT\b/
const OTIUM_TRIP_TYPE_CI = /otium/i
const MISCHIEF_TRIP_TYPE_CI = /mischief/i
const MISCHIEF_TAG = /#MC|\(MC\)/

export function brandForInquiry(hostname: string | null | undefined, tripType?: string | null, fallback: WhatsappBrand = 'SAMARA'): WhatsappBrand {
  if (tripType && /siloina/i.test(tripType)) return 'SILOINA'
  if (tripType && (OTIUM_TRIP_TYPE_CI.test(tripType) || OTIUM_TRIP_TYPE.test(tripType))) return 'OTIUM'
  if (tripType && (MISCHIEF_TRIP_TYPE_CI.test(tripType) || MISCHIEF_TAG.test(tripType))) return 'MISCHIEF'
  const host = (hostname ?? '').toLowerCase()
  if (host.includes('siloina')) return 'SILOINA'
  if (host.includes('otium')) return 'OTIUM'
  if (host.includes('mischief')) return 'MISCHIEF'
  return fallback
}

// Prisma mirror of brandForInquiry — matches the inquiries that resolve to `brand`. Nullable
// columns are spelled as `null OR NOT …`, since a bare NOT(...) on NULL drops the row.
export function inquiryBrandWhere(brand: WhatsappBrand): Prisma.InquiryWhereInput {
  const otiumTrip: Prisma.InquiryWhereInput = { OR: [
    { tripType: { contains: 'otium', mode: 'insensitive' } },
    { tripType: { contains: '#OT' } },
  ] }
  const mischiefTrip: Prisma.InquiryWhereInput = { OR: [
    { tripType: { contains: 'mischief', mode: 'insensitive' } },
    { tripType: { contains: '#MC' } },
    { tripType: { contains: '(MC)' } },
  ] }
  const not = (w: Prisma.InquiryWhereInput): Prisma.InquiryWhereInput => ({ OR: [{ tripType: null }, { NOT: w }] })
  const hostIs = (s: string): Prisma.InquiryWhereInput => ({ website: { contains: s, mode: 'insensitive' } })
  const hostIsNot = (s: string): Prisma.InquiryWhereInput => ({ OR: [{ website: null }, { NOT: hostIs(s) }] })
  const siloinaTrip: Prisma.InquiryWhereInput = { tripType: { contains: 'siloina', mode: 'insensitive' } }
  if (brand === 'SILOINA') return { OR: [siloinaTrip, hostIs('siloina')] }
  const notSiloina: Prisma.InquiryWhereInput = { AND: [not(siloinaTrip), hostIsNot('siloina')] }
  if (brand === 'OTIUM') return { AND: [notSiloina, { OR: [otiumTrip, { AND: [not(mischiefTrip), hostIs('otium')] }] }] }
  if (brand === 'MISCHIEF') return { AND: [notSiloina, not(otiumTrip), { OR: [mischiefTrip, { AND: [hostIsNot('otium'), hostIs('mischief')] }] }] }
  return { AND: [notSiloina, not(otiumTrip), not(mischiefTrip), hostIsNot('otium'), hostIsNot('mischief')] }
}
