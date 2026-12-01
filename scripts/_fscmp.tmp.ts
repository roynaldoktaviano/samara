/** READ-ONLY: Freshsales deals vs ERP Deal, per stage + per deal diffs */
import { PrismaClient } from '@prisma/client'
import * as fsys from 'fs'
const db = new PrismaClient()
const STAGE: Record<string, string> = {
  'new enquiry': 'NEW', 'new': 'NEW', 'initial message sent': 'INITIAL_MESSAGE_SENT', 'in active communication': 'ACTIVE_COMMUNICATION',
  'in communication': 'ACTIVE_COMMUNICATION', 'quote': 'ACTIVE_COMMUNICATION', '1st follow-up': 'FOLLOW_UP_1', '2nd follow-up': 'FOLLOW_UP_2',
  'send booking confirmation': 'BOOKING_CONFIRMATION', 'verbally confirmed': 'BOOKING_CONFIRMATION', 'send invoice 1': 'INVOICE_SENT',
  'won': 'CLOSED_WON', 'closed won': 'CLOSED_WON', 'lost': 'CLOSED_LOST', 'closed lost': 'CLOSED_LOST',
  'qualified leads': 'ACTIVE_COMMUNICATION', 'proposal sent': 'ACTIVE_COMMUNICATION', 'negotiation': 'ACTIVE_COMMUNICATION',
  'unresponsive': 'FOLLOW_UP_2', 'deposit received / booking confirmed': 'CLOSED_WON', 'won/full payment received': 'CLOSED_WON',
}
const OPEN = ['NEW','INITIAL_MESSAGE_SENT','ACTIVE_COMMUNICATION','FOLLOW_UP_1','FOLLOW_UP_2','BOOKING_CONFIRMATION','INVOICE_SENT']
async function main() {
  const [deals, lookups, fsUsers, users, erp] = await Promise.all([
    db.freshsalesDeal.findMany({ where: { isDeleted: false }, select: { id: true, name: true, amount: true, stageFsId: true, pipelineFsId: true, ownerFsId: true, stageUpdatedAt: true, closedDate: true, fsUpdatedAt: true } }),
    db.freshsalesLookup.findMany({ where: { kind: { in: ['DEAL_STAGE', 'DEAL_PIPELINE'] } } }),
    db.freshsalesUser.findMany(), db.user.findMany({ select: { id: true, email: true, name: true } }),
    db.deal.findMany({ select: { id: true, lead: { select: { name: true } }, stage: true, ownerId: true, amount: true, freshsalesDealId: true, deletedAt: true, isTest: true, createdAt: true, stageUpdatedAt: true } }),
  ])
  const stage = new Map(lookups.filter(l => l.kind === 'DEAL_STAGE').map(l => [l.fsId, l.name]))
  const pipe = new Map(lookups.filter(l => l.kind === 'DEAL_PIPELINE').map(l => [l.fsId, l.name]))
  const byEmail = new Map(users.map(u => [u.email.toLowerCase(), u.id]))
  const uname = new Map(users.map(u => [u.id, u.name]))
  const fsU = new Map(fsUsers.map(u => [u.id, { name: u.name, erp: u.userId ?? byEmail.get((u.email ?? '').toLowerCase()) ?? null }]))
  const erpByFs = new Map(erp.filter(d => d.freshsalesDealId).map(d => [d.freshsalesDealId!, d]))
  const fsIds = new Set(deals.map(d => d.id))
  const board: Record<string, { fs: number; erp: number; sama: number }> = {}
  for (const s of [...OPEN, 'CLOSED_WON', 'CLOSED_LOST']) board[s] = { fs: 0, erp: 0, sama: 0 }
  const R: Record<string, number> = {}; const inc = (k: string) => { R[k] = (R[k] ?? 0) + 1 }
  const rows: string[] = ['issue,fsDealId,deal,fsPipeline,fsStage,fsOwner,erpStage,erpOwner,fsAmount,erpAmount,fsUpdated,erpStageUpdated']
  const row = (issue: string, d: any, e: any) => { inc(issue); rows.push([issue, d?.id, d?.name ?? e?.lead?.name, pipe.get(d?.pipelineFsId ?? ''), stage.get(d?.stageFsId ?? ''), fsU.get(d?.ownerFsId ?? '')?.name, e?.stage, uname.get(e?.ownerId ?? ''), d?.amount, e?.amount, d?.fsUpdatedAt?.toISOString(), e?.stageUpdatedAt?.toISOString()].map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')) }
  for (const d of deals) {
    const p = pipe.get(d.pipelineFsId ?? '')
    if (p === 'Agent Outreach Pipeline') { inc('FS Agent Outreach (sengaja tidak di ERP)'); continue }
    const sn = stage.get(d.stageFsId ?? '') ?? ''
    const want = STAGE[sn.toLowerCase()]
    if (!want) { row(`FS stage tidak terpetakan: ${p} / ${sn}`, d, null); continue }
    board[want].fs++
    const e = erpByFs.get(d.id)
    if (!e || e.deletedAt) { row(e ? 'ada di FS, di ERP terhapus' : 'ada di FS, tidak ada di ERP', d, e); continue }
    board[e.stage].erp++
    if (e.stage === want) board[want].sama++
    else row('stage beda', d, e)
    const o = fsU.get(d.ownerFsId ?? '')
    if (OPEN.includes(want) && (o?.erp ?? null) !== (e.ownerId ?? null)) row('owner beda (deal open)', d, e)
    if (d.amount != null && e.amount != null && Math.abs(d.amount - e.amount) > 0.5) row('amount beda', d, e)
  }
  for (const e of erp) {
    if (e.deletedAt) continue
    if (!e.freshsalesDealId) { board[e.stage].erp++; row(e.isTest ? 'hanya di ERP (test)' : 'hanya di ERP (deal baru ERP)', null, e); continue }
    if (!fsIds.has(e.freshsalesDealId)) { board[e.stage].erp++; row('ERP link ke deal FS yg sudah dihapus', { id: e.freshsalesDealId }, e) }
  }
  fsys.writeFileSync(process.argv[2] + '/fs_vs_erp_deals.csv', rows.join('\n'))
  console.log('STAGE            FS    ERP   sama')
  for (const [k, v] of Object.entries(board)) console.log(k.padEnd(22), String(v.fs).padStart(5), String(v.erp).padStart(5), String(v.sama).padStart(5))
  console.log(R)
}
main().finally(() => db.$disconnect())
