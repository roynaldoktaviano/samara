/** One-off: orderan bar Samara I trip 28–31/12/26 (SL1-PC-0010) → 1 PR requested by Aris (Guest Officer), approval
 * bypassed (approved by Roy), routed to Warehouse (Gio) for the stock check. Dry run unless --apply. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
import crypto from 'crypto'
import { generatePrNumber } from '../src/lib/purchasing/docNumber'
import { routePrLines, initialPrStatus, notifyPrRouted } from '../src/lib/purchasing/requestItems'
import { toBaseQty } from '../src/lib/purchasing/transferActions'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient()
const APPLY = process.argv.includes('--apply')
const ROY = 'cmpxhypio002qqqim054d47tq'
const S1_LOC = 'c49fef8d-a21f-4f79-9666-0cb3e350c960'
const TRIP = 'cmsbnqwm6008iqpo0tnjh58g8' // SL1-PC-0010, 28–31 Dec
const EMP = 'SYM 01 - 02' // Aris, Guest Officer
const NOTES = 'Orderan bar trip 28–31 Des Samara 1'
// Quantities in the item's purchase unit (bottle / dozen = 24 cans).
const LINES: { sku: string; qty: number; notes: string }[] = [
  { sku: 'AL 16', qty: 2, notes: 'Gin Tanqueray 2 btl' },
  { sku: 'AL 19', qty: 2, notes: 'Triple sec 2 btl' },
  { sku: 'HB-01', qty: 3, notes: 'Beer 3 dos (Heineken)' },
  { sku: 'CAN 03', qty: 2, notes: 'Soda water 2 dos' },
  { sku: 'AL 06', qty: 2, notes: 'White rum 2 btl' },
  { sku: 'TIS 01', qty: 3, notes: 'Chardonnay sparkling 3 btl' },
]
;(async () => {
  const trip = await db.booking.findUniqueOrThrow({ where: { id: TRIP }, select: { bookingCode: true, startDate: true, endDate: true, yacht: { select: { name: true } } } })
  console.log(`Trip ${trip.bookingCode} ${trip.yacht?.name} ${trip.startDate.toISOString().slice(0, 10)}→${trip.endDate.toISOString().slice(0, 10)}`)
  const emp = await db.employee.findUniqueOrThrow({ where: { employeeNumber: EMP }, select: { id: true, fullName: true } })
  const dup = await db.purchaseRequest.findFirst({ where: { tripBookingId: TRIP, requestedByEmployeeId: emp.id }, select: { prNumber: true } })
  if (dup) { console.log(`SKIP: already ${dup.prNumber}`); return }
  const gudang = await db.stockLocation.findFirstOrThrow({ where: { name: 'Gudang Labuan Bajo' }, select: { id: true } })
  const items = await Promise.all(LINES.map(async l => {
    const it = await db.purchaseItem.findUniqueOrThrow({ where: { sku: l.sku }, select: { id: true, name: true, baseUnit: true, purchaseUnit: true, conversionFactor: true } })
    return { itemId: it.id, itemName: it.name, quantity: l.qty, unit: it.purchaseUnit, notes: l.notes, master: it }
  }))
  const via = await routePrLines(db as any, S1_LOC, items)
  const status = initialPrStatus(via)
  const prNumber = await generatePrNumber(db as any)
  console.log(`\n${prNumber} → Samara I, ${status}, requested by ${emp.fullName}, ${items.length} lines`)
  for (const [n, i] of items.entries()) {
    const need = toBaseQty(i.quantity, i.unit, i.master)
    const stock = (await db.stockLot.aggregate({ where: { itemId: i.itemId, locationId: gudang.id }, _sum: { quantity: true } }))._sum.quantity ?? 0
    console.log(`  ${n + 1}. ${i.notes} → ${i.itemName} × ${i.quantity} ${i.unit} (= ${need} ${i.master.baseUnit}) | gudang ${stock}${stock < need ? ' SHORT' : ''} via=${via[n] ? 'WH' : 'PURCH'}`)
  }
  if (!APPLY) { console.log('DRY RUN'); return }
  const now = new Date()
  const pr = await db.purchaseRequest.create({ data: {
    id: crypto.randomUUID(), prNumber, requestedById: ROY, requestedByEmployeeId: emp.id, deliveryLocationId: S1_LOC,
    purpose: 'TRIP', tripBookingId: TRIP, notes: NOTES, status, approvedById: ROY, approvedAt: now, updatedAt: now,
    items: { create: items.map(({ master, ...i }, n) => ({ id: crypto.randomUUID(), viaWarehouse: via[n], ...i })) },
  } })
  await notifyPrRouted(db as any, { id: pr.id, prNumber, division: null }, via, { type: 'REQUEST_ORDER_SUBMITTED' })
  console.log('CREATED', JSON.stringify(await db.purchaseRequest.findUnique({ where: { id: pr.id }, select: { prNumber: true, status: true, tripBooking: { select: { bookingCode: true } }, requestedByEmployee: { select: { fullName: true } }, _count: { select: { items: true } } } })))
})().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => db.$disconnect())
