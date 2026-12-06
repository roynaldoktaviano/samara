import type { PrismaClient } from '@prisma/client'
import { isSalesUserStillEmployed, unavailableSalesUsers } from '@/lib/sales-availability'
import { sendPushToUser } from '@/lib/push'
import { chatLink, chatPushUrl } from '@/lib/chat-link'

// Who hears about a customer's message — shared by the WhatsApp webhook (src/lib/whatsapp-webhook.ts)
// and Instagram / Messenger (src/lib/meta-dm.ts), so both channels follow one rule:
//  - holder can work it          → the holder (bell + phone push)
//  - holder has left the company → the lead's owner takes the chat when still employed, else the pool
//                                  (go-live rule B5, handBackTarget); the new holder is told
//  - holder is Away / on leave   → the holder AND the admins (someone covers; the chat is not moved —
//                                  the relationship stays with the rep, Marc 14 Nov)
//  - nobody holds it             → the admins, on EVERY message (not just the first), so a customer's
//                                  "hello? still available?" never lands in silence

export type ChatHolderState = 'ok' | 'gone' | 'away'

export async function chatHolderState(db: PrismaClient, holderId: string): Promise<ChatHolderState> {
  const why = (await unavailableSalesUsers(db, [holderId]).catch(() => new Map<string, string>())).get(holderId)
  if (why === 'inactive' || why === 'user not found') return 'gone'
  if (why === 'away' || why === 'on leave') return 'away'
  return 'ok'
}

export async function adminUserIds(db: PrismaClient): Promise<string[]> {
  const admins = await db.user.findMany({ where: { role: { in: ['ADMIN', 'OWNER'] } }, select: { id: true } }).catch(() => [])
  return admins.map(a => a.id)
}

/**
 * Who takes over a chat whose holder has left. The lead's owner when they still work here — then only
 * this chat moves, the lead and its other chats stay put (chat holders come from Freshchat assignees
 * and can differ from the Freshsales lead owner; re-pooling would take an active rep's lead away).
 * Otherwise the next rep from the pool (`pick`), and the lead follows the chat (`moveLead`).
 * null = nobody employed → the chat goes unassigned and the admins are told.
 */
export async function handBackTarget(
  db: PrismaClient,
  leadId: string | null | undefined,
  goneHolderId: string,
  pick: () => Promise<string | null>,
): Promise<{ to: string | null; moveLead: boolean }> {
  const lead = leadId ? await db.lead.findUnique({ where: { id: leadId }, select: { ownerId: true } }).catch(() => null) : null
  if (lead?.ownerId && lead.ownerId !== goneHolderId && await isSalesUserStillEmployed(db, lead.ownerId)) {
    return { to: lead.ownerId, moveLead: false }
  }
  const next = await pick().catch(() => null)
  return { to: next && next !== goneHolderId ? next : null, moveLead: !!next && next !== goneHolderId }
}

// ── Only Owner / Admin move a lead between reps (Roy, 6 Dec 2026) ─────────────────────────────
// Chat holder = lead owner, so taking a chat normally takes its lead too. These guard the chat paths
// that are NOT Owner / Admin (a sales claim or reply, a Marketing Director's inbox reassign) from
// moving a lead that another rep who still works here already owns.

/** The lead's owner when it is a rep OTHER than `userId` who still works here; else null. */
export async function leadOwnedByOther(
  db: PrismaClient, leadId: string | null | undefined, userId: string | null,
): Promise<{ id: string; name: string | null } | null> {
  if (!leadId) return null
  const lead = await db.lead.findUnique({ where: { id: leadId }, select: { ownerId: true, deletedAt: true, owner: { select: { id: true, name: true } } } }).catch(() => null)
  if (!lead?.owner || lead.deletedAt || lead.ownerId === userId) return null
  return (await isSalesUserStillEmployed(db, lead.ownerId)) ? lead.owner : null
}

/**
 * A sales rep tries to take an unassigned chat (claim button, first reply, new template chat) whose
 * lead another active rep owns. Refused — and the chat goes to that owner, so it stops sitting
 * unassigned (the owner is told). Returns the error text for a 409, or null when the claim may go on.
 * The caller emits the 'chat' realtime event.
 */
export async function claimBlockedByLeadOwner(
  db: PrismaClient, kind: 'whatsapp' | 'instagram', conversationId: string, leadId: string | null | undefined, claimerId: string,
): Promise<string | null> {
  const owner = await leadOwnedByOther(db, leadId, claimerId)
  if (!owner) return null
  const where = { id: conversationId, assignedToId: null }
  const { count } = kind === 'whatsapp'
    ? await db.whatsappConversation.updateMany({ where, data: { assignedToId: owner.id } })
    : await db.instagramConversation.updateMany({ where, data: { assignedToId: owner.id } })
  if (count) {
    const title = `${kind === 'whatsapp' ? 'WhatsApp' : 'Instagram / Messenger'} chat moved to you — it belongs to your lead`
    const body = 'It was unassigned and another rep tried to take it.'
    await db.notification.create({ data: { userId: owner.id, type: 'WHATSAPP_MESSAGE', title, body, link: chatLink(kind, conversationId) } }).catch(() => {})
    sendPushToUser(db, owner.id, { title, body, url: chatPushUrl(kind, conversationId) }).catch(() => {})
  }
  return `This person is ${owner.name ?? 'another sales rep'}’s lead — the chat went to them. Ask an Owner or Admin if it should be yours.`
}
