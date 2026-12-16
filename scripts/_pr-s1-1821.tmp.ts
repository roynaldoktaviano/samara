/** One-off: orderan bar trip 18–21/12/26 Samara I → PR for Aris, captain approval bypassed (approved by Roy). Dry run unless --apply. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
import crypto from 'crypto'
import { generatePrNumber } from '../src/lib/purchasing/docNumber'
import { routePrLines, initialPrStatus, notifyPrRouted } from '../src/lib/purchasing/requestItems'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient()
const APPLY = process.argv.includes('--apply')
const ROY = 'cmpxhypio002qqqim054d47tq'
const S1_LOC = 'c49fef8d-a21f-4f79-9666-0cb3e350c960'
const NOTES = 'Orderan trip 18–21 Des Samara 1 — trip belum ada di ERP, di-link setelah trip dibuat'
const LINES = [
  { sku: 'TIS 01', quantity: 2, unit: 'bottle', notes: 'Chardonnay 2 btl' },
  { sku: 'CAN 03', quantity: 48, unit: 'can', notes: 'Soda 2 dos (48 can)' },
  { sku: 'CAN 07', quantity: 48, unit: 'can', notes: 'Cola Zero 2 dos (48 can)' },
]
;(async () => {
  const dup = await db.purchaseRequest.findFirst({ where: { deliveryLocationId: S1_LOC, notes: NOTES }, select: { prNumber: true } })
  if (dup) throw new Error(`Already created: ${dup.prNumber}`)
  const emp = await db.employee.findUniqueOrThrow({ where: { employeeNumber: 'SYM 01 - 02' }, select: { id: true, fullName: true } })
  const items = await Promise.all(LINES.map(async l => {
    const it = await db.purchaseItem.findUniqueOrThrow({ where: { sku: l.sku }, select: { id: true, name: true } })
    return { itemId: it.id, itemName: it.name, quantity: l.quantity, unit: l.unit, notes: l.notes }
  }))
  const via = await routePrLines(db as any, S1_LOC, items)
  const status = initialPrStatus(via)
  const prNumber = await generatePrNumber(db as any)
  console.log(`${prNumber} → Samara I, ${status}, requested by ${emp.fullName}, notes "${NOTES}"`)
  items.forEach((i, n) => console.log(`  ${i.itemName} × ${i.quantity} ${i.unit} viaWarehouse=${via[n]}`))
  if (!APPLY) return console.log('DRY RUN')
  const now = new Date()
  const pr = await db.purchaseRequest.create({ data: {
    id: crypto.randomUUID(), prNumber, requestedById: ROY, requestedByEmployeeId: emp.id, deliveryLocationId: S1_LOC,
    purpose: 'TRIP', notes: NOTES, status, approvedById: ROY, approvedAt: now, updatedAt: now,
    items: { create: items.map((i, n) => ({ id: crypto.randomUUID(), viaWarehouse: via[n], ...i })) },
  } })
  await notifyPrRouted(db as any, { id: pr.id, prNumber, division: null }, via, { type: 'REQUEST_ORDER_SUBMITTED' })
  console.log('CREATED', JSON.stringify(await db.purchaseRequest.findUnique({ where: { id: pr.id }, select: { prNumber: true, status: true, approvedAt: true, deliveryLocation: { select: { name: true } }, requestedByEmployee: { select: { fullName: true } }, _count: { select: { items: true, notifications: true } } } })))
})().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => db.$disconnect())
