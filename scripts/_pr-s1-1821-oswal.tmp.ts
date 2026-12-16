/** One-off: orderan gudang trip 18–21/12/26 Samara I → PR for Oswal, manager approval bypassed (approved by Roy). Dry run unless --apply. */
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
const TRIP = 'cmxpifkor0001q0icsr2o7lil' // Open Trip Samara I 18–21 Dec
const NOTES = 'Orderan gudang trip 18–21 Des Samara 1'
const LINES: { sku: string | null; quantity: number; unit?: string; notes: string }[] = [
  { sku: 'HK 03', quantity: 4, notes: 'Tisu kitchen' },
  { sku: 'D 04', quantity: 6, notes: 'Susu Greenfield' },
  { sku: 'D 01', quantity: 2, notes: 'Oat milk' },
  { sku: 'SP 01', quantity: 5, notes: 'Kaldu jamur' },
  { sku: 'BF 06', quantity: 1, notes: 'Verkade' },
  { sku: 'SP 05', quantity: 5, notes: 'Gula' },
  { sku: 'PS 02', quantity: 1, notes: 'Spageti no. 11' },
  { sku: 'BF 12', quantity: 2, notes: 'Chamomile tea' },
  { sku: 'BF 03', quantity: 1, notes: 'Breakfast tea' },
  { sku: 'TP 06', quantity: 1, notes: 'Tepung pisang goreng' },
  { sku: 'SC 04', quantity: 3, notes: 'Saus tomat' },
  { sku: 'BF 07', quantity: 2, notes: 'Firming kitchen' },
  { sku: 'FR 05', quantity: 1, notes: 'Tuna' },
  { sku: 'FR 08', quantity: 2, notes: 'Bacon' },
  { sku: 'FR 09', quantity: 1, notes: 'Salmon' },
  { sku: 'FR 06', quantity: 3, notes: 'Dori' },
  { sku: 'FR 04', quantity: 2, notes: 'Udang' },
  { sku: 'FR 07', quantity: 3, notes: 'Fish finger' },
  { sku: null, quantity: 2, unit: 'pcs', notes: 'Tidak ada di katalog' },
  { sku: 'PS 04', quantity: 1, notes: 'San Remo' },
  { sku: 'SC 01', quantity: 1, notes: 'Olive oil' },
  { sku: 'SP 04', quantity: 2, notes: 'Garam' },
  { sku: 'PS 05', quantity: 1, notes: 'Cirio' },
]
;(async () => {
  const emp = await db.employee.findUniqueOrThrow({ where: { employeeNumber: 'SYM 01 - 05' }, select: { id: true, fullName: true } })
  const dup = await db.purchaseRequest.findFirst({ where: { openTripId: TRIP, requestedByEmployeeId: emp.id }, select: { prNumber: true } })
  if (dup) throw new Error(`Already created: ${dup.prNumber}`)
  const items = await Promise.all(LINES.map(async l => {
    const it = l.sku ? await db.purchaseItem.findUniqueOrThrow({ where: { sku: l.sku }, select: { id: true, name: true, baseUnit: true } }) : null
    return { itemId: it?.id ?? null, itemName: it?.name ?? 'Beef Angus', quantity: l.quantity, unit: l.unit ?? it!.baseUnit, notes: l.notes }
  }))
  const via = await routePrLines(db as any, S1_LOC, items)
  const status = initialPrStatus(via)
  const prNumber = await generatePrNumber(db as any)
  console.log(`${prNumber} → Samara I, ${status}, requested by ${emp.fullName}, ${items.length} lines`)
  for (const [n, i] of items.entries()) {
    const stock = i.itemId ? (await db.stockLot.aggregate({ where: { itemId: i.itemId, location: { name: 'Gudang Labuan Bajo' } }, _sum: { quantity: true } }))._sum.quantity ?? 0 : null
    console.log(`  ${n + 1}. ${i.notes} → ${i.itemName} × ${i.quantity} ${i.unit} | stock ${stock} ${stock !== null && stock < i.quantity ? 'SHORT' : ''} via=${via[n]}`)
  }
  if (!APPLY) return console.log('DRY RUN')
  const now = new Date()
  const pr = await db.purchaseRequest.create({ data: {
    id: crypto.randomUUID(), prNumber, requestedById: ROY, requestedByEmployeeId: emp.id, deliveryLocationId: S1_LOC,
    purpose: 'TRIP', openTripId: TRIP, notes: NOTES, status, approvedById: ROY, approvedAt: now, updatedAt: now,
    items: { create: items.map((i, n) => ({ id: crypto.randomUUID(), viaWarehouse: via[n], ...i })) },
  } })
  await notifyPrRouted(db as any, { id: pr.id, prNumber, division: null }, via, { type: 'REQUEST_ORDER_SUBMITTED' })
  console.log('CREATED', JSON.stringify(await db.purchaseRequest.findUnique({ where: { id: pr.id }, select: { prNumber: true, status: true, openTrip: { select: { startDate: true, tripNumber: true } }, requestedByEmployee: { select: { fullName: true } }, _count: { select: { items: true, notifications: true } } } })))
})().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => db.$disconnect())
