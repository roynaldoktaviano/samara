/** One-off: bypass manager approval on PR-202612-004 (Otium, waiting on Pantun) — approved by Roy, same as the approval route. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
import { initialPrStatus, notifyPrRouted } from '../src/lib/purchasing/requestItems'
import { notifyRequester } from '../src/lib/notify-purchasing'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient()
const ROY = 'cmpxhypio002qqqim054d47tq'
;(async () => {
  const r = await db.purchaseRequest.findUniqueOrThrow({ where: { prNumber: 'PR-202612-004' }, select: { id: true, prNumber: true, status: true, division: true, items: { select: { viaWarehouse: true } } } })
  if (r.status !== 'PENDING_APPROVAL') throw new Error(`Not pending: ${r.status}`)
  const via = r.items.map(i => i.viaWarehouse)
  const now = new Date()
  await db.purchaseRequest.update({ where: { id: r.id, status: 'PENDING_APPROVAL' }, data: { status: initialPrStatus(via), approvedById: ROY, approvedAt: now, updatedAt: now } })
  await notifyRequester(db as any, r.id, { type: 'PR_APPROVED', title: 'Request approved by manager',
    body: `${r.prNumber} was approved by your manager — ${!via.some(Boolean) ? 'forwarded to Purchasing' : via.every(Boolean) ? 'now being stock-checked by Warehouse' : 'being processed by Purchasing and stock-checked by Warehouse in parallel'}.`, skipUserId: ROY })
  await notifyPrRouted(db as any, { id: r.id, prNumber: r.prNumber, division: r.division ?? null }, via, { type: 'REQUEST_ORDER_SUBMITTED' })
  console.log('DONE', JSON.stringify(await db.purchaseRequest.findUnique({ where: { id: r.id }, select: { prNumber: true, status: true, approvedAt: true, approvedBy: { select: { name: true } } } })))
})().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => db.$disconnect())
