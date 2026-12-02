/** READ-ONLY: live Freshsales snapshot (live.json) vs ERP DB (archive + Lead/Guest/Deal/AgentLead). Usage: tsx _fs-live-compare.tmp.ts <dir> */
import { PrismaClient } from '@prisma/client'
import * as fsys from 'fs'
import { looksLikeTest, loadDealFixes } from '../src/lib/deal-quality'
import { inactiveSalesUserIds } from '../src/lib/sales-availability'
const db = new PrismaClient()
const STAGE_MAP: Record<string, string> = {
  'new enquiry': 'NEW', 'new': 'NEW', 'initial message sent': 'INITIAL_MESSAGE_SENT', 'in active communication': 'ACTIVE_COMMUNICATION', 'in communication': 'ACTIVE_COMMUNICATION', 'quote': 'ACTIVE_COMMUNICATION',
  '1st follow-up': 'FOLLOW_UP_1', '2nd follow-up': 'FOLLOW_UP_2', 'send booking confirmation': 'BOOKING_CONFIRMATION', 'verbally confirmed': 'BOOKING_CONFIRMATION', 'send invoice 1': 'INVOICE_SENT',
  'won': 'CLOSED_WON', 'closed won': 'CLOSED_WON', 'lost': 'CLOSED_LOST', 'closed lost': 'CLOSED_LOST',
  'qualified leads': 'ACTIVE_COMMUNICATION', 'proposal sent': 'ACTIVE_COMMUNICATION', 'negotiation': 'ACTIVE_COMMUNICATION', 'unresponsive': 'FOLLOW_UP_2',
  'deposit received / booking confirmed': 'CLOSED_WON', 'won/full payment received': 'CLOSED_WON',
}
const OVR: Record<string, string> = { 'indah@samarayachting.com': 'efrinda@samarayachting.com' }
async function main() {
  const dir = process.argv[2]
  const L = JSON.parse(fsys.readFileSync(dir + '/live.json', 'utf8'))
  console.log(`LIVE snapshot ${L.at}: deals ${L.deals.length} (meta ${L.dTotal}) | contacts ${L.contacts.length} (view ${L.cTotal}, all-contacts search ${L.csTotal})`)
  const stageName = new Map<string, string>(), stagePipe = new Map<string, string>(), forecast = new Map<string, string>()
  for (const p of L.pipes?.deal_pipelines ?? []) for (const s of p.deal_stages ?? []) { stageName.set(String(s.id), s.name); stagePipe.set(String(s.id), p.name); forecast.set(String(s.id), s.forecast_type) }
  const ownerName = new Map<string, string>((L.owners?.users ?? []).map((u: any) => [String(u.id), u.display_name ?? u.name]))

  const [aDeals, aContacts, fsUsers, users, erpDeals, leads, custs, agentC, fixes, inactive] = await Promise.all([
    db.freshsalesDeal.findMany({ select: { id: true, stageFsId: true, ownerFsId: true, isDeleted: true, amount: true } }),
    db.freshsalesContact.findMany({ select: { id: true, isDeleted: true, ownerFsId: true, conversationsSyncedAt: true, timelineSyncedAt: true } }),
    db.freshsalesUser.findMany(), db.user.findMany({ select: { id: true, email: true, name: true } }),
    db.deal.findMany({ select: { id: true, freshsalesDealId: true, stage: true, ownerId: true, amount: true, deletedAt: true, isTest: true, leadId: true } }),
    db.lead.findMany({ where: { freshsalesContactId: { not: null } }, select: { id: true, freshsalesContactId: true, deletedAt: true, ownerId: true } }),
    db.customer.findMany({ where: { freshsalesContactId: { not: null } }, select: { id: true, freshsalesContactId: true, deletedAt: true, ownerId: true } }),
    db.agentLeadContact.findMany({ select: { freshsalesContactId: true } }),
    loadDealFixes(db), inactiveSalesUserIds(db),
  ])
  const uname = new Map(users.map(u => [u.id, u.name])); const byEmail = new Map(users.map(u => [u.email.toLowerCase(), u.id]))
  const fsToErp = new Map(fsUsers.map(u => { const em = (u.email ?? '').toLowerCase(); return [u.id, u.userId ?? byEmail.get(OVR[em] ?? em) ?? null] }))
  const unmappedFsOwners = new Set<string>()
  const erpOwnerOf = (fs: string | null) => { if (!fs) return null; if (!fsToErp.has(fs)) unmappedFsOwners.add(fs); return fsToErp.get(fs) ?? null }
  const nm = (id: string | null | undefined) => id ? uname.get(id) ?? id : '(none)'

  const rows: string[] = ['area,issue,fsId,name,fsPipeline,fsStage,fsOwner,erpStage,erpOwner,fsAmount,erpAmount,fsUpdated']
  const R: Record<string, number> = {}
  const row = (area: string, issue: string, d: any, e?: any) => { const k = `${area}: ${issue}`; R[k] = (R[k] ?? 0) + 1
    rows.push([area, issue, d?.id, d?.name, stagePipe.get(d?.stage), stageName.get(d?.stage), ownerName.get(d?.owner) ?? d?.owner, e?.stage, nm(e?.ownerId), d?.amount, e?.amount, d?.updated].map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')) }

  // ── 1. live vs archive
  const aD = new Map(aDeals.map(d => [d.id, d])); const aC = new Map(aContacts.map(c => [c.id, c]))
  const liveDealIds = new Set(L.deals.map((d: any) => d.id)); const liveContactIds = new Set(L.contacts.map((c: any) => c.id))
  for (const d of L.deals) { const a = aD.get(d.id); if (!a) row('archive', 'deal not in archive', d); else if (a.isDeleted) row('archive', 'deal marked deleted in archive but live', d); else { if (a.stageFsId !== d.stage) row('archive', 'deal stage stale', d); if ((a.ownerFsId ?? null) !== d.owner) row('archive', 'deal owner stale', d) } }
  for (const a of aDeals) if (!a.isDeleted && !liveDealIds.has(a.id)) row('archive', 'archive deal no longer in FS (deleted in FS)', { id: a.id })
  for (const c of L.contacts) { const a = aC.get(c.id); if (!a) row('archive', 'contact not in archive', c); else if (a.isDeleted) row('archive', 'contact deleted in archive but live', c); else if ((a.ownerFsId ?? null) !== c.owner) row('archive', 'contact owner stale', c) }
  let archLiveDeleted = 0; for (const a of aContacts) if (!a.isDeleted && !liveContactIds.has(a.id)) archLiveDeleted++

  // ── 2. deals live vs ERP Deal
  const eByFs = new Map(erpDeals.filter(d => d.freshsalesDealId).map(d => [d.freshsalesDealId!, d]))
  const cName = new Map(L.contacts.map((c: any) => [c.id, c.name]))
  const agentSet = new Set(agentC.map(a => a.freshsalesContactId))
  const board: Record<string, { fs: number; erp: number }> = {}
  const bump = (s: string, k: 'fs' | 'erp') => { board[s] ??= { fs: 0, erp: 0 }; board[s][k]++ }
  let dealsOk = 0
  for (const d of L.deals) {
    const pipe = stagePipe.get(d.stage) ?? '?'; const sn = (stageName.get(d.stage) ?? '').toLowerCase(); const want = STAGE_MAP[sn]
    const open = (forecast.get(d.stage) ?? 'Open') === 'Open'
    if (/^agent outreach pipeline$/i.test(pipe)) { row('deal', d.contacts.some((c: string) => agentSet.has(c)) ? 'Agent Outreach → in Agent Leads' : 'Agent Outreach → contact NOT in Agent Leads', d); continue }
    if (/^old pipeline$/i.test(pipe) && open) { row('deal', 'open Old Pipeline (excluded by rule)', d); continue }
    if (!want) { row('deal', `unmapped FS stage ${pipe}/${sn}`, d); continue }
    const test = fixes.get(d.id)?.isTest ?? looksLikeTest(d.name, ...d.contacts.map((c: string) => cName.get(c)))
    const e = eByFs.get(d.id)
    if (test) { row('deal', e && !e.deletedAt ? 'test deal (in ERP, retired expected)' : 'test deal (skipped by rule)', d, e); continue }
    bump(want, 'fs')
    if (!e) { row('deal', !d.contacts.length ? (d.owner ? 'MISSING in ERP (contactless w/ owner)' : 'contactless no owner (spam rule)') : 'MISSING in ERP', d); continue }
    if (e.deletedAt) { row('deal', 'in ERP but deleted', d, e); continue }
    bump(e.stage, 'erp')
    let ok = true
    if (e.stage !== want) { ok = false; row('deal', 'stage differs', d, e) }
    const fo = erpOwnerOf(d.owner)
    if ((fo ?? null) !== (e.ownerId ?? null) && !(fo && inactive.has(fo) && e.ownerId)) { ok = false; row('deal', 'owner differs', d, e) }
    if (d.amount != null && Number(d.amount) !== 0 && e.amount != null && Math.abs(Number(d.amount) - e.amount) > 0.5) { ok = false; row('deal', 'amount differs', d, e) }
    if (d.amount != null && Number(d.amount) !== 0 && e.amount == null) { ok = false; row('deal', 'amount missing in ERP', d, e) }
    if (ok) dealsOk++
  }
  for (const e of erpDeals) if (!e.deletedAt && e.freshsalesDealId && !liveDealIds.has(e.freshsalesDealId)) row('deal', 'ERP deal linked to FS deal that no longer exists', { id: e.freshsalesDealId }, e)
  const erpOnly = erpDeals.filter(e => !e.deletedAt && !e.freshsalesDealId)

  // ── 3. contacts live vs ERP person
  const leadFs = new Map(leads.map(l => [l.freshsalesContactId!, l])); const custFs = new Map(custs.map(c => [c.freshsalesContactId!, c]))
  const hasDeal = new Set<string>(); for (const d of L.deals) d.contacts.forEach((c: string) => hasDeal.add(c))
  const C: Record<string, number> = {}; const ci = (k: string) => { C[k] = (C[k] ?? 0) + 1 }
  for (const c of L.contacts) {
    const lead = leadFs.get(c.id), cust = custFs.get(c.id)
    const inErp = (lead && !lead.deletedAt) || (cust && !cust.deletedAt) || agentSet.has(c.id)
    const cat = hasDeal.has(c.id) ? 'with deal' : (c.email || c.emails?.length) ? 'email only (no deal)' : 'no deal, no email'
    const where = lead && !lead.deletedAt ? 'Lead' : cust && !cust.deletedAt ? 'Guest' : agentSet.has(c.id) ? 'Agent Lead' : lead || cust ? 'ERP record soft-deleted' : 'archive only'
    ci(`${cat} → ${where}`)
    if (!inErp && cat !== 'no deal, no email' && !(lead || cust)) row('contact', `${cat}: no Lead/Guest/Agent in ERP`, c)
    // owner check for guests (FS contact owner = guest owner)
    if (cust && !cust.deletedAt) { const fo = erpOwnerOf(c.owner); if ((fo ?? null) !== (cust.ownerId ?? null) && !(fo && inactive.has(fo) && cust.ownerId)) row('contact', 'guest owner differs', c, { ownerId: cust.ownerId }) }
  }

  fsys.writeFileSync(dir + '/live_vs_erp.csv', rows.join('\n'))
  console.log('\nDEAL board (eligible FS deals vs their ERP copy)\nSTAGE                    FS    ERP'); for (const [k, v] of Object.entries(board)) console.log(k.padEnd(22), String(v.fs).padStart(6), String(v.erp).padStart(6))
  console.log(`deals fully equal (stage+owner+amount): ${dealsOk} | ERP-only deals (born in ERP): ${erpOnly.length} (test ${erpOnly.filter(d => d.isTest).length})`)
  console.log('\nCONTACTS live → ERP'); for (const [k, v] of Object.entries(C).sort()) console.log(' ', k.padEnd(50), v)
  console.log(`archive contacts not in live FS (deleted in FS since): ${archLiveDeleted}`)
  console.log('\nISSUES'); for (const [k, v] of Object.entries(R).sort()) console.log(' ', k.padEnd(70), v)
  console.log('FS owners with no ERP user mapping:', [...unmappedFsOwners].map(id => ownerName.get(id) ?? id))
  // archive history coverage
  const hist = await db.$queryRawUnsafe<any[]>(`SELECT (SELECT count(*) FROM "FreshsalesContact" WHERE NOT "isDeleted" AND "conversationsSyncedAt" IS NULL) conv_pending,
    (SELECT count(*) FROM "FreshsalesContact" WHERE NOT "isDeleted" AND "timelineSyncedAt" IS NULL) tl_pending,
    (SELECT count(*) FROM "FreshsalesDeal" WHERE NOT "isDeleted" AND "detailSyncedAt" IS NULL) detail_pending,
    (SELECT count(*) FROM "FreshsalesConversation") emails, (SELECT count(*) FROM "FreshsalesActivity") activities, (SELECT count(*) FROM "FreshsalesTimelineEvent") timeline,
    (SELECT count(*) FROM "FreshchatConversation") fc_conv, (SELECT count(*) FROM "FreshchatConversation" WHERE "messagesSyncedAt" IS NULL) fc_pending,
    (SELECT count(*) FROM "FreshchatConversation" WHERE "lastError" IS NOT NULL) fc_err, (SELECT count(*) FROM "FreshchatMessage") fc_msgs,
    (SELECT max("createdAt") FROM "FreshchatMessage") fc_last_msg, (SELECT max("fcUpdatedAt") FROM "FreshchatConversation") fc_last_upd`)
  console.log('\nARCHIVE HISTORY', JSON.stringify(hist[0], (_, v) => typeof v === 'bigint' ? Number(v) : v))
}
main().catch(e => { console.error(e); process.exit(1) }).finally(() => db.$disconnect())
