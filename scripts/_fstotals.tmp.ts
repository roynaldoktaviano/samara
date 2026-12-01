/** READ-ONLY: totals per sales rep, Freshsales/Freshchat vs ERP — deals (open/won/lost), guests, chats. */
import { PrismaClient } from '@prisma/client'
import { freshchatAgentResolver } from '../src/lib/lead-chat-owner'
import { inactiveSalesUserIds } from '../src/lib/sales-availability'
const db = new PrismaClient()
const STAGE: Record<string, string> = {
  'new enquiry': 'NEW', 'new': 'NEW', 'initial message sent': 'INITIAL_MESSAGE_SENT', 'in active communication': 'ACTIVE_COMMUNICATION',
  'in communication': 'ACTIVE_COMMUNICATION', 'quote': 'ACTIVE_COMMUNICATION', '1st follow-up': 'FOLLOW_UP_1', '2nd follow-up': 'FOLLOW_UP_2',
  'send booking confirmation': 'BOOKING_CONFIRMATION', 'verbally confirmed': 'BOOKING_CONFIRMATION', 'send invoice 1': 'INVOICE_SENT',
  'won': 'CLOSED_WON', 'closed won': 'CLOSED_WON', 'lost': 'CLOSED_LOST', 'closed lost': 'CLOSED_LOST',
}
const bucket = (s: string) => s === 'CLOSED_WON' ? 'won' : s === 'CLOSED_LOST' ? 'lost' : 'open'
async function main() {
  const [deals, lookups, fsUsers, users, erpDeals, contacts, customers, inactive] = await Promise.all([
    db.freshsalesDeal.findMany({ where: { isDeleted: false }, select: { id: true, name: true, stageFsId: true, pipelineFsId: true, ownerFsId: true } }),
    db.freshsalesLookup.findMany({ where: { kind: { in: ['DEAL_STAGE', 'DEAL_PIPELINE'] } } }),
    db.freshsalesUser.findMany(), db.user.findMany({ select: { id: true, email: true, name: true } }),
    db.deal.findMany({ where: { deletedAt: null }, select: { id: true, stage: true, ownerId: true, freshsalesDealId: true, isTest: true } }),
    db.freshsalesContact.findMany({ where: { isDeleted: false }, select: { id: true, ownerFsId: true } }),
    db.customer.findMany({ where: { deletedAt: null, freshsalesContactId: { not: null } }, select: { id: true, ownerId: true, freshsalesContactId: true } }),
    inactiveSalesUserIds(db),
  ])
  const stage = new Map(lookups.filter(l => l.kind === 'DEAL_STAGE').map(l => [l.fsId, l.name]))
  const pipe = new Map(lookups.filter(l => l.kind === 'DEAL_PIPELINE').map(l => [l.fsId, l.name]))
  const byEmail = new Map(users.map(u => [u.email.toLowerCase(), u.id]))
  const uname = new Map(users.map(u => [u.id, u.name]))
  const fsErp = new Map(fsUsers.map(u => { const em = (u.email ?? '').toLowerCase(); return [u.id, u.userId ?? byEmail.get(em === 'indah@samarayachting.com' ? 'efrinda@samarayachting.com' : em) ?? null] }))
  const name = (id: string | null | undefined) => id ? (uname.get(id) ?? id) : '(no owner)'
  const erpByFs = new Map(erpDeals.filter(d => d.freshsalesDealId).map(d => [d.freshsalesDealId!, d]))

  // ── Deals per owner, FS vs ERP (deals that exist in Freshsales and are mirrored in ERP)
  const T = new Map<string, Record<string, number>>()
  const add = (who: string, k: string) => { const r = T.get(who) ?? {}; r[k] = (r[k] ?? 0) + 1; T.set(who, r) }
  let mirrored = 0, notInErp = 0, excluded = 0, ownerDiff = 0, stageDiff = 0
  const diffs: string[] = []
  for (const d of deals) {
    const p = pipe.get(d.pipelineFsId ?? '') ?? ''
    const want = STAGE[(stage.get(d.stageFsId ?? '') ?? '').toLowerCase()]
    if (p === 'Agent Outreach Pipeline' || !want) { excluded++; continue }
    const e = erpByFs.get(d.id)
    if (!e) { notInErp++; continue }
    mirrored++
    const fo = fsErp.get(d.ownerFsId ?? '') ?? null
    add(name(fo), `FS ${bucket(want)}`); add(name(e.ownerId), `ERP ${bucket(e.stage)}`)
    if (e.stage !== want) { stageDiff++; diffs.push(`stage ${d.name}: FS ${want} / ERP ${e.stage}`) }
    if (fo !== e.ownerId) {
      const kept = fo && inactive.has(fo) && e.ownerId // inactive FS owner never overwrites an existing ERP owner
      if (!kept) { ownerDiff++; diffs.push(`owner ${d.name} (${want}): FS ${name(fo)} / ERP ${name(e.ownerId)}`) }
    }
  }
  const erpOnly = erpDeals.filter(d => !d.freshsalesDealId)
  console.log(`\nDEALS mirrored ${mirrored} | FS not in ERP ${notInErp} | excluded (Agent Outreach/unmapped) ${excluded} | ERP-only deals ${erpOnly.length} (test ${erpOnly.filter(d => d.isTest).length})`)
  console.log(`stage diffs ${stageDiff} | owner diffs (excl. inactive-owner keeps) ${ownerDiff}`)
  console.log('OWNER'.padEnd(34), 'FS open', 'ERP open', ' FS won', 'ERP won', 'FS lost', 'ERP lost')
  for (const [w, r] of [...T].sort((a, b) => (b[1]['FS open'] ?? 0) - (a[1]['FS open'] ?? 0)))
    console.log(w.slice(0, 33).padEnd(34), ...['FS open', 'ERP open', 'FS won', 'ERP won', 'FS lost', 'ERP lost'].map(k => String(r[k] ?? 0).padStart(7)))

  // ── Guests per owner (FS contact owner vs ERP guest owner)
  const cOwner = new Map(contacts.map(c => [c.id, c.ownerFsId]))
  const G = new Map<string, [number, number]>(); let gDiff = 0, gKept = 0
  for (const g of customers) {
    const fo = fsErp.get(cOwner.get(g.freshsalesContactId!) ?? '') ?? null
    const a = G.get(name(fo)) ?? [0, 0]; a[0]++; G.set(name(fo), a)
    const b = G.get(name(g.ownerId)) ?? [0, 0]; b[1]++; G.set(name(g.ownerId), b)
    if (fo !== g.ownerId) { if (fo && inactive.has(fo) && g.ownerId) gKept++; else gDiff++ }
  }
  console.log(`\nGUESTS linked to FS ${customers.length} | owner diffs ${gDiff} | inactive-FS-owner kept ${gKept}`)
  for (const [w, [f, e]] of [...G].sort((a, b) => b[1][0] - a[1][0])) console.log(w.slice(0, 33).padEnd(34), String(f).padStart(6), String(e).padStart(6))

  // ── Chats: ERP threads copied from Freshchat vs Freshchat assignee
  const agent = await freshchatAgentResolver(db)
  const fc = await db.$queryRawUnsafe<{ kind: string; tid: string; ag: string | null }[]>(`
    SELECT DISTINCT ON (f."erpThreadKind", f."erpThreadId") f."erpThreadKind" kind, f."erpThreadId" tid, f."assignedAgentName" ag
      FROM "FreshchatConversation" f WHERE f."erpThreadId" IS NOT NULL AND f."assignedAgentName" IS NOT NULL
     ORDER BY f."erpThreadKind", f."erpThreadId", f."lastMessageAt" DESC NULLS LAST, f."fcUpdatedAt" DESC NULLS LAST`)
  const wa = new Map((await db.whatsappConversation.findMany({ select: { id: true, assignedToId: true } })).map(c => [`whatsapp:${c.id}`, c.assignedToId]))
  const ig = new Map((await db.instagramConversation.findMany({ select: { id: true, assignedToId: true } })).map(c => [`instagram:${c.id}`, c.assignedToId]))
  const C = new Map<string, [number, number]>(); let cDiff = 0, cKept = 0, cUnknown = 0
  for (const r of fc) {
    const key = `${r.kind}:${r.tid}`; const cur = wa.has(key) ? wa.get(key) : ig.get(key)
    if (cur === undefined) continue
    const want = agent(r.ag)
    if (!want) { cUnknown++; continue }
    const a = C.get(name(want)) ?? [0, 0]; a[0]++; C.set(name(want), a)
    const b = C.get(name(cur)) ?? [0, 0]; b[1]++; C.set(name(cur), b)
    if (want !== cur) { if (inactive.has(want) && cur) cKept++; else cDiff++ }
  }
  console.log(`\nCHATS from Freshchat ${fc.length} | assignee diffs ${cDiff} | inactive-agent kept ${cKept} | agent not mapped ${cUnknown}`)
  for (const [w, [f, e]] of [...C].sort((a, b) => b[1][0] - a[1][0])) console.log(w.slice(0, 33).padEnd(34), String(f).padStart(6), String(e).padStart(6))
  console.log('\nDIFF sample:'); diffs.slice(0, 40).forEach(x => console.log(' ', x))
}
main().finally(() => db.$disconnect())
