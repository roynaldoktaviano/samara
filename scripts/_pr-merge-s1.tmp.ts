import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
import crypto from 'crypto'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient()
;(async () => {
  const [a, b] = await Promise.all(['PR-202612-001', 'PR-202612-002'].map(n => db.purchaseRequest.findUniqueOrThrow({ where: { prNumber: n }, include: { items: true, transfers: { select: { id: true } }, orders: { select: { id: true } } } })))
  if (b.transfers.length || b.orders.length || b.items.some(i => i.warehouseApprovedAt || i.convertedAt || i.warehouseDecision)) throw new Error('PR-002 already touched by Warehouse')
  if (a.status !== 'ON_PROCESS' && a.status !== 'DRAFT') throw new Error('PR-001 status ' + a.status)
  console.log('PR-001', a.status, 'warehouseDoneAt', a.warehouseDoneAt)
  await db.$transaction(async tx => {
    await tx.purchaseRequestItem.updateMany({ where: { requestId: b.id }, data: { requestId: a.id } })
    await tx.purchaseRequest.update({ where: { id: a.id }, data: { warehouseDoneAt: null, updatedAt: new Date() } })
    await tx.notification.deleteMany({ where: { requestId: b.id } })
    await tx.purchaseRequest.delete({ where: { id: b.id } })
  })
  const wh = await db.user.findMany({ where: { role: { in: ['WAREHOUSE', 'ADMIN', 'SUPER_ADMIN', 'OWNER'] as never[] } }, select: { id: true } })
  await db.notification.createMany({ data: wh.filter(u => u.id !== a.requestedById).map(u => ({ id: crypto.randomUUID(), userId: u.id, type: 'REQUEST_ORDER_SUBMITTED', title: 'Purchase request needs a stock check', body: `PR-202612-001 — ${b.items.length} items added, waiting for a stock check.`, requestId: a.id })) })
  const now = await db.purchaseRequest.findUniqueOrThrow({ where: { id: a.id }, select: { status: true, warehouseDoneAt: true, items: { where: { convertedAt: null }, select: { itemName: true, quantity: true, notes: true } } } })
  console.log(JSON.stringify(now, null, 1))
  console.log('PR-002 exists?', !!(await db.purchaseRequest.findUnique({ where: { prNumber: 'PR-202612-002' } })))
})().catch(e => { console.error(e); process.exit(1) }).finally(() => db.$disconnect())
