/** One-off: undo the approval bypass on PR-202612-004 — back to PENDING_APPROVAL (Pantun), drop the notifications it sent. Dry run unless --apply. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient()
const APPLY = process.argv.includes('--apply')
const ROY = 'cmpxhypio002qqqim054d47tq'
const SINCE = new Date('2026-12-23T17:05:00Z')
;(async () => {
  const r = await db.purchaseRequest.findUniqueOrThrow({ where: { prNumber: 'PR-202612-004' }, select: { id: true, status: true, approvedById: true, approvedAt: true, verifiedAt: true, convertedAt: true, rejectedAt: true, cancelledAt: true, updatedAt: true, items: { select: { convertedAt: true, quotationSubmittedAt: true, supplierId: true } }, _count: { select: { transfers: true } } } as any }) as any
  console.log('PR', JSON.stringify(r))
  if (r.status !== 'ON_PROCESS' || r.approvedById !== ROY || r.verifiedAt || r.convertedAt || r.items.some((i: any) => i.convertedAt || i.quotationSubmittedAt)) throw new Error('PR moved on since the bypass — not reverting blindly')
  const notifs = await db.notification.findMany({ where: { requestId: r.id, createdAt: { gte: SINCE } }, select: { id: true, type: true, title: true, isRead: true, userId: true } as any })
  console.log('NOTIFS', notifs.length, JSON.stringify(notifs))
  if (!APPLY) return console.log('DRY RUN')
  await db.$transaction([
    db.purchaseRequest.update({ where: { id: r.id, status: 'ON_PROCESS' }, data: { status: 'PENDING_APPROVAL', approvedById: null, approvedAt: null, updatedAt: new Date() } }),
    db.notification.deleteMany({ where: { id: { in: notifs.map(n => n.id) } } }),
  ])
  console.log('REVERTED', JSON.stringify(await db.purchaseRequest.findUnique({ where: { id: r.id }, select: { prNumber: true, status: true, approvedAt: true, approverEmployee: { select: { fullName: true } } } })))
})().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => db.$disconnect())
