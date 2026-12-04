import type { PrismaClient, WhatsappBrand } from '@prisma/client'
import { getDistributionPool, pickNextSalesUserId, type LeadDistributionChannel } from '@/lib/whatsapp-distribution'
import { sendPushToUser } from '@/lib/push'
import { leadLink, leadPushUrl } from '@/lib/chat-link'
import { brandForInquiry, setLeadOwner } from '@/lib/whatsapp-lead'

export const STAGNANT_HOURS = 24
// Off until the Sales Pipeline is actually in use (Roy, 2026-10-12): while it isn't, every lead
// "goes stagnant" and gets bounced between reps with a notification each time. Set
// LEAD_STAGNANT_CHECK=on to turn the 24h reassign + its notifications back on.
export const LEAD_STAGNANT_ENABLED = process.env.LEAD_STAGNANT_CHECK === 'on'

// 24h no-follow-up rule for the Sales Pipeline — polled by src/instrumentation-node.ts via
// /api/leads/stagnant-check. A Lead is stagnant when its current owner has held it 24h
// (clock = Lead.ownerAssignedAt, restarted on every hand-over) and:
//   • it has a SALES WhatsApp chat whose latest customer message has gone 24h unanswered, or
//   • it has no such chat (website form / manual) and is still NEW.
// Stagnant leads move to the next rep in that brand's pool (skipping everyone who already
// lost it this way, so each rep gets one chance); their WhatsApp chats move along. When
// nobody's left, admins are told instead and the clock restarts (reminds again in 24h).
// Leads with no ownerAssignedAt (owned before this rule existed) are exempt from the
// no-chat rule until they next change hands.
export async function runLeadStagnantCheck(db: PrismaClient): Promise<{ reassigned: number; escalated: number }> {
  const cutoff = new Date(Date.now() - STAGNANT_HOURS * 60 * 60 * 1000)
  const openLead = { deletedAt: null, stage: { notIn: ['CLOSED_WON', 'CLOSED_LOST'] as ('CLOSED_WON' | 'CLOSED_LOST')[] } }

  const stagnant = new Map<string, { brand: WhatsappBrand; channel: LeadDistributionChannel; why: string }>()

  // Chat-based: customer waiting 24h+ for a reply.
  const chats = await db.whatsappConversation.findMany({
    where: {
      category: 'SALES', leadId: { not: null }, assignedToId: { not: null },
      lastInboundAt: { lt: cutoff },
      lead: { ...openLead, OR: [{ ownerAssignedAt: null }, { ownerAssignedAt: { lt: cutoff } }] },
    },
    select: { leadId: true, brand: true, lastInboundAt: true, lastOutboundAt: true },
  })
  for (const c of chats) {
    if (c.lastOutboundAt && c.lastInboundAt && c.lastOutboundAt >= c.lastInboundAt) continue
    if (c.leadId && !stagnant.has(c.leadId)) stagnant.set(c.leadId, { brand: c.brand, channel: 'WHATSAPP', why: `WhatsApp chat unanswered for ${STAGNANT_HOURS} hours` })
  }

  // No chat: still NEW 24h after being assigned.
  const idle = await db.lead.findMany({
    where: {
      deletedAt: null, stage: 'NEW', ownerId: { not: null }, ownerAssignedAt: { lt: cutoff },
      whatsappConversations: { none: { category: 'SALES' } },
    },
    select: { id: true, inquiries: { orderBy: { createdAt: 'desc' }, take: 1, select: { website: true, tripType: true } } },
  })
  for (const l of idle) {
    if (!stagnant.has(l.id)) stagnant.set(l.id, { brand: brandForInquiry(l.inquiries[0]?.website, l.inquiries[0]?.tripType), channel: 'WEBSITE', why: `still New ${STAGNANT_HOURS} hours after assignment` })
  }

  if (stagnant.size === 0) return { reassigned: 0, escalated: 0 }
  const admins = await db.user.findMany({ where: { role: { in: ['ADMIN', 'OWNER'] } }, select: { id: true } })
  let reassigned = 0
  let escalated = 0

  for (const [leadId, { brand, channel, why }] of stagnant) {
    const lead = await db.lead.findUnique({
      where: { id: leadId },
      select: {
        name: true, ownerId: true, owner: { select: { name: true, email: true } },
        assignmentLogs: { where: { reason: 'STAGNANT' }, select: { fromUserId: true } },
      },
    })
    if (!lead?.ownerId) continue
    const alreadyTried = new Set([lead.ownerId, ...lead.assignmentLogs.map(l => l.fromUserId).filter((id): id is string => !!id)])

    const nextOwner = await pickFromPoolExcluding(db, brand, channel, alreadyTried)
    const oldOwnerName = lead.owner?.name ?? lead.owner?.email ?? 'sales'

    if (!nextOwner) {
      // Everyone in the pool has had it — hand it to a human decision, remind again in 24h.
      await db.lead.update({ where: { id: leadId }, data: { ownerAssignedAt: new Date() } })
      for (const a of admins) {
        db.notification.create({ data: { userId: a.id, type: 'LEAD_STAGNANT', title: `Stagnant lead: ${lead.name}`, body: `${why} (held by ${oldOwnerName}); every sales rep in the pool has already had it — needs an admin decision` } }).catch(() => {})
      }
      escalated++
      continue
    }

    await setLeadOwner(db, leadId, nextOwner, 'STAGNANT')
    reassigned++

    const newTitle = `Lead reassigned to you: ${lead.name}`
    const newBody = `From ${oldOwnerName} — ${why}. Please follow up soon.`
    db.notification.create({ data: { userId: nextOwner, type: 'LEAD_ASSIGNED', title: newTitle, body: newBody, link: leadLink(leadId) } }).catch(() => {})
    sendPushToUser(db, nextOwner, { title: newTitle, body: newBody, url: leadPushUrl(leadId) }).catch(() => {})
    db.notification.create({ data: { userId: lead.ownerId, type: 'LEAD_STAGNANT', title: `Lead reassigned: ${lead.name}`, body: `Moved to another sales rep: ${why}.` } }).catch(() => {})
    for (const a of admins) {
      db.notification.create({ data: { userId: a.id, type: 'LEAD_STAGNANT', title: `Lead auto-reassigned: ${lead.name}`, body: `${oldOwnerName} → next sales rep (${why})` } }).catch(() => {})
    }
  }

  return { reassigned, escalated }
}

// Next rep from the channel/brand's pool (falling back to Samara's if empty) who isn't
// excluded. Walks the rotation on its own STAGNANT counter so reassignments don't use up the
// channel's normal turns; gives up after one full lap.
async function pickFromPoolExcluding(db: PrismaClient, brand: WhatsappBrand, channel: LeadDistributionChannel, exclude: Set<string>): Promise<string | null> {
  let poolBrand = brand
  let size = (await getDistributionPool(db, brand, channel)).participants.length
  if (size === 0 && brand !== 'SAMARA') {
    poolBrand = 'SAMARA'
    size = (await getDistributionPool(db, 'SAMARA', channel)).participants.length
  }
  for (let i = 0; i < size; i++) {
    const candidate = await pickNextSalesUserId(db, poolBrand, channel, 'STAGNANT')
    if (candidate && !exclude.has(candidate)) return candidate
  }
  return null
}
