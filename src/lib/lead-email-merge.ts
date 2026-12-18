import type { PrismaClient } from '@prisma/client'
import { normalizeEmail, isPlaceholderName } from '@/lib/contact-identity'
import { isSalesUserStillEmployed } from '@/lib/sales-availability'
import { OPEN_STAGES } from '@/lib/deal-maker'
import { sendPushToUser } from '@/lib/push'
import { chatLink, chatPushUrl, type ChatLinkChannel } from '@/lib/chat-link'

// A chat lead is matched by phone (WhatsApp) or @handle / name (Instagram, Messenger) — never by
// email, because the chat doesn't carry one. So a person already on file with only an email
// (e.g. a Freshsales contact "courtney@…", Dwi's) who then writes from a new WhatsApp number got a
// second, round-robined lead (Laika's) — and only afterwards did the email in their message land
// on it (Roy, 18 Dec 2026). When the email typed in the chat already belongs to another live lead,
// the chat lead is folded into that one: chats, contacts, inquiries and deals move over, the
// existing lead's owner keeps the person (unless they've left), and the chat lead is archived.

const CHAT_LEAD_SOURCE = /^(WHATSAPP|INSTAGRAM|MESSENGER)_/

// A fresh deal on the chat lead that only duplicates an open deal of the same brand on the
// existing lead — archived instead of moved, so the person doesn't sit twice in the pipeline.
const DUPLICATE_RETIRABLE_STAGES = ['NEW', 'INITIAL_MESSAGE_SENT'] as const

export type EmailMergeResult = { leadId: string; merged: boolean }

/**
 * Called with an email the customer typed in a chat, for the chat's lead. Returns the lead the
 * chat now belongs to: the existing lead with that email when the chat lead was merged into it,
 * else the same lead. Only a lead made by a chat, with nothing of its own (no booking, no
 * Freshsales record, no won / booked deal, no other email, no different phone), is ever merged.
 */
export async function mergeChatLeadByEmail(
  db: PrismaClient,
  leadId: string,
  rawEmail: string,
  opts: { chat?: { channel: ChatLinkChannel; conversationId: string } } = {},
): Promise<EmailMergeResult> {
  const email = normalizeEmail(rawEmail)
  const none = { leadId, merged: false }
  if (!email) return none

  const lead = await db.lead.findUnique({
    where: { id: leadId },
    select: {
      id: true, name: true, firstName: true, lastName: true, email: true, phone: true, phoneE164: true,
      instagram: true, productInterest: true, source: true, ownerId: true, deletedAt: true,
      bookingId: true, freshsalesContactId: true, freshsalesDealId: true, lastInboundAt: true, lastOutboundAt: true,
    },
  })
  if (!lead || lead.deletedAt) return none
  if (lead.email && normalizeEmail(lead.email) !== email) return none

  // The person's original lead: the oldest live one with this email.
  const target = await db.lead.findFirst({
    where: { deletedAt: null, id: { not: leadId }, email: { equals: email, mode: 'insensitive' } },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true, name: true, email: true, phone: true, phoneE164: true, instagram: true, productInterest: true,
      ownerId: true, lastInboundAt: true, lastOutboundAt: true,
    },
  })
  if (!target) return none

  if (!CHAT_LEAD_SOURCE.test(lead.source ?? '') || lead.bookingId || lead.freshsalesContactId || lead.freshsalesDealId) return none
  // Two different numbers behind one email (a shared agency / family inbox) — not proof it's one person.
  if (lead.phoneE164 && target.phoneE164 && lead.phoneE164 !== target.phoneE164) return none
  const [lockedDeal, fsContact] = await Promise.all([
    db.deal.findFirst({ where: { leadId, deletedAt: null, OR: [{ bookingId: { not: null } }, { stage: 'CLOSED_WON' }] }, select: { id: true } }),
    db.freshsalesContact.findFirst({ where: { leadId }, select: { id: true } }),
  ])
  if (lockedDeal || fsContact) return none

  // The existing owner keeps the person; one who has left hands it to whoever holds the chat.
  const targetOwnerActive = !!target.ownerId && await isSalesUserStillEmployed(db, target.ownerId)
  const owner = targetOwnerActive ? target.ownerId : (lead.ownerId ?? target.ownerId)

  const [dupDeals, targetOpenDeals, targetHasContacts] = await Promise.all([
    db.deal.findMany({ where: { leadId, deletedAt: null }, select: { id: true, brand: true, stage: true } }),
    db.deal.findMany({ where: { leadId: target.id, deletedAt: null, stage: { in: OPEN_STAGES } }, select: { brand: true } }),
    db.leadContact.count({ where: { leadId: target.id } }),
  ])
  const targetOpenBrands = new Set(targetOpenDeals.map(d => d.brand))
  const retireDealIds = dupDeals
    .filter(d => targetOpenBrands.has(d.brand) && (DUPLICATE_RETIRABLE_STAGES as readonly string[]).includes(d.stage))
    .map(d => d.id)
  const moveDeals = dupDeals.filter(d => !retireDealIds.includes(d.id))
  const moveOpenDealIds = moveDeals.filter(d => OPEN_STAGES.includes(d.stage)).map(d => d.id)

  const later = (a: Date | null, b: Date | null) => (!a ? b : !b ? a : a > b ? a : b)
  const takeName = isPlaceholderName(target.name, target) && !isPlaceholderName(lead.name, lead)
  const now = new Date()

  const merged = await db.$transaction(async tx => {
    // Claim the chat lead first — two messages handled at once must not both merge it.
    const { count } = await tx.lead.updateMany({ where: { id: leadId, deletedAt: null }, data: { deletedAt: now } })
    if (!count) return false

    await tx.lead.update({
      where: { id: target.id },
      data: {
        // Fill only what the existing lead lacks ("never overwrite", src/lib/contact-identity.ts).
        ...(!target.phone && lead.phone ? { phone: lead.phone } : {}),
        ...(!target.phoneE164 && lead.phoneE164 ? { phoneE164: lead.phoneE164 } : {}),
        ...(!target.instagram && lead.instagram ? { instagram: lead.instagram } : {}),
        ...(!target.productInterest && lead.productInterest ? { productInterest: lead.productInterest } : {}),
        ...(takeName ? { name: lead.name, firstName: lead.firstName, lastName: lead.lastName } : {}),
        lastInboundAt: later(target.lastInboundAt, lead.lastInboundAt),
        lastOutboundAt: later(target.lastOutboundAt, lead.lastOutboundAt),
        ...(owner !== target.ownerId ? { ownerId: owner, ownerAssignedAt: owner ? now : null } : {}),
      },
    })
    if (owner !== target.ownerId) {
      await tx.leadAssignmentLog.create({ data: { leadId: target.id, fromUserId: target.ownerId, toUserId: owner, reason: 'AUTO_DISTRIBUTION' } })
    }

    const chatData = { leadId: target.id, ...(owner ? { assignedToId: owner } : {}) }
    await tx.whatsappConversation.updateMany({ where: { leadId }, data: chatData })
    await tx.instagramConversation.updateMany({ where: { leadId }, data: chatData })
    await tx.freshchatConversation.updateMany({ where: { leadId }, data: { leadId: target.id } })
    await tx.leadContact.updateMany({ where: { leadId }, data: { leadId: target.id, ...(targetHasContacts ? { isFirstContact: false } : {}) } })
    await tx.inquiry.updateMany({ where: { leadId }, data: { leadId: target.id } })
    await tx.pageView.updateMany({ where: { leadId }, data: { leadId: target.id } })
    await tx.formCapture.updateMany({ where: { leadId }, data: { leadId: target.id } })
    await tx.leadMagnetSend.updateMany({ where: { leadId }, data: { leadId: target.id } })
    if (retireDealIds.length) await tx.deal.updateMany({ where: { id: { in: retireDealIds } }, data: { deletedAt: now } })
    if (moveDeals.length) await tx.deal.updateMany({ where: { id: { in: moveDeals.map(d => d.id) } }, data: { leadId: target.id } })
    if (owner && moveOpenDealIds.length) {
      await tx.deal.updateMany({ where: { id: { in: moveOpenDealIds }, ownerId: { not: owner } }, data: { ownerId: owner, ownerAssignedAt: now } })
    }
    return true
  })
  // Lost the race to a parallel message — that one already merged it into the same lead.
  if (!merged) return { leadId: target.id, merged: false }

  // The chat just moved to the existing lead's owner — tell them (the holder was already buzzed).
  if (owner && owner !== lead.ownerId) {
    const title = `Chat joined your lead: ${takeName ? lead.name : target.name}`.slice(0, 300)
    const body = `Same email (${email}) — merged from a new ${lead.source?.split('_')[0].toLowerCase() ?? 'chat'} lead`
    const link = opts.chat ? chatLink(opts.chat.channel, opts.chat.conversationId) : `lead:${target.id}`
    await db.notification.create({ data: { userId: owner, type: 'LEAD_ASSIGNED', title, body, link } }).catch(() => {})
    sendPushToUser(db, owner, { title, body, url: opts.chat ? chatPushUrl(opts.chat.channel, opts.chat.conversationId) : `/?open=${encodeURIComponent(link)}` }).catch(() => {})
  }
  return { leadId: target.id, merged: true }
}
