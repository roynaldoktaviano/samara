import type { PrismaClient } from '@prisma/client'
import { isSalesUserStillEmployed, unavailableSalesUsers } from '@/lib/sales-availability'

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

