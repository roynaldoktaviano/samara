import type { PrismaClient } from '@prisma/client'
import { assertFreshsalesConnected } from './freshsales-cutover'
import { inactiveSalesUserIds } from './sales-availability'

// Who holds a chat in the ERP (Roy, 1 Dec 2026: "samakan dengan freshsales dan freshchat"):
//  • Lead / Deal / Guest owner = Freshsales, exactly (src/lib/freshsales-erp-sync.ts).
//  • A WhatsApp / Instagram / Messenger thread that has a copy of a Freshchat conversation
//    (src/lib/freshchat-mirror.ts) is held by that conversation's Freshchat assignee — even when it
//    differs from the lead's Freshsales owner. Latest assigned Freshchat conversation wins. An inactive
//    rep (Helena, Philippe Benoist) only takes a thread nobody holds — they can't log in.
//  • The ERP's own threads (no Freshchat copy, e.g. the Mischief / Otium Cloud API numbers) follow
//    their lead's owner, as before.
// Replaces the 19–20 Nov "owner = the rep who chats" rule. Freshsales/Freshchat are never written.

// Freshsales user email → ERP login, where they differ (Efrinda works in Freshsales as indah@).
export const OWNER_EMAIL_OVERRIDE: Record<string, string> = { 'indah@samarayachting.com': 'efrinda@samarayachting.com' }

const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

/** Freshchat agent display name ("Wulan Maharani") → ERP user id, via the Freshsales user list. */
export async function freshchatAgentResolver(db: PrismaClient): Promise<(name: string | null | undefined) => string | null> {
  const [users, fsUsers] = await Promise.all([
    db.user.findMany({ select: { id: true, name: true, email: true, role: true } }),
    db.freshsalesUser.findMany({ select: { name: true, email: true, userId: true } }),
  ])
  const ids = new Set(users.map(u => u.id))
  const byEmail = new Map(users.map(u => [u.email.toLowerCase(), u.id]))
  const byAgentName = new Map<string, string>()
  for (const f of fsUsers) {
    const em = (f.email ?? '').toLowerCase()
    const id = (f.userId && ids.has(f.userId) ? f.userId : null) ?? byEmail.get(OWNER_EMAIL_OVERRIDE[em] ?? em)
    if (f.name && id) byAgentName.set(norm(f.name), id)
  }
  // Agents missing from the Freshsales user list: a SALES user with the same first name
  const byFirstName = new Map<string, string>()
  for (const u of users) if (u.role === 'SALES') byFirstName.set(norm(u.name).split(' ')[0], u.id)
  return name => (name ? byAgentName.get(norm(name)) ?? byFirstName.get(norm(name).split(' ')[0]) ?? null : null)
}

/** Sets every Freshchat-copied ERP thread's holder to its Freshchat assignee. Returns how many threads moved. */
export async function syncChatAssigneesFromFreshchat(db: PrismaClient, log: (m: string) => void = () => {}, opts: { apply?: boolean } = {}): Promise<number> {
  const apply = opts.apply ?? true
  if (apply) assertFreshsalesConnected()
  const [agentUser, inactive] = await Promise.all([freshchatAgentResolver(db), inactiveSalesUserIds(db)])
  // Latest assigned Freshchat conversation per ERP thread
  const rows = await db.$queryRawUnsafe<{ kind: string; tid: string; ag: string; cur: string | null }[]>(`
    SELECT DISTINCT ON (f."erpThreadKind", f."erpThreadId") f."erpThreadKind" kind, f."erpThreadId" tid, f."assignedAgentName" ag,
           COALESCE(w."assignedToId", i."assignedToId") cur
      FROM "FreshchatConversation" f
      LEFT JOIN "WhatsappConversation" w ON f."erpThreadKind" = 'whatsapp' AND w.id = f."erpThreadId"
      LEFT JOIN "InstagramConversation" i ON f."erpThreadKind" = 'instagram' AND i.id = f."erpThreadId"
     WHERE f."erpThreadId" IS NOT NULL AND f."assignedAgentName" IS NOT NULL AND (w.id IS NOT NULL OR i.id IS NOT NULL)
     ORDER BY f."erpThreadKind", f."erpThreadId", f."lastMessageAt" DESC NULLS LAST, f."fcUpdatedAt" DESC NULLS LAST`)
  const moves = new Map<string, { wa: string[]; ig: string[] }>()
  for (const r of rows) {
    const to = agentUser(r.ag)
    if (!to || to === r.cur || (r.cur && inactive.has(to))) continue
    const m = moves.get(to) ?? { wa: [], ig: [] }
    ;(r.kind === 'whatsapp' ? m.wa : m.ig).push(r.tid)
    moves.set(to, m)
  }
  let moved = 0
  for (const [to, m] of moves) {
    moved += m.wa.length + m.ig.length
    if (!apply) continue
    if (m.wa.length) await db.whatsappConversation.updateMany({ where: { id: { in: m.wa } }, data: { assignedToId: to } })
    if (m.ig.length) await db.instagramConversation.updateMany({ where: { id: { in: m.ig } }, data: { assignedToId: to } })
  }
  if (moved) log(`chat owners: ${moved} thread(s) ${apply ? 'moved' : 'to move'} to their Freshchat assignee`)
  return moved
}
