/** One-off: orderan galley trip 19–21/12/26 Samara II → PR for Oscar, captain approval bypassed (approved by Roy). Dry run unless --apply. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
import crypto from 'crypto'
import { generatePrNumber } from '../src/lib/purchasing/docNumber'
import { routePrLines, initialPrStatus, notifyPrRouted } from '../src/lib/purchasing/requestItems'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient()
const APPLY = process.argv.includes('--apply')
const ROY = 'cmpxhypio002qqqim054d47tq'
const S2_LOC = 'de4e8c93-9051-47cc-a65f-6ae82e68a1f5'
const TRIP = 'cmrj7vm7900foq0jkrez1wt6h' // SL2-PC-0002, 19–21 Dec
const NOTES = 'Order barang Samara 2 tgl 19–21 Des (galley)'
const L = (sku: string, quantity: number, notes: string) => ({ sku, quantity, notes })
const LINES = [
  L('PS 04', 2, 'Saos bolones'), L('TP 02', 1, 'Tepung maizena'), L('PS 02', 1, 'Spageti'), L('BF 07', 1, 'Firming kitchen'),
  L('SP 05', 3, 'Gula'), L('HK 03', 3, 'Tisu kitchen'), L('FR 05', 4, 'Tuna'), L('FR 07', 2, 'Fish finger'), L('FR 06', 2, 'Dori'),
  L('FR 04', 3, 'Udang'), L('FR 02', 5, 'Daging steak'), L('TP 04', 1, 'Terigu'), L('TP 10', 2, 'Sajiku'), L('SP 03', 2, 'Jagung kaleng'),
  L('TP 06', 2, 'Tepung pisang goreng'), L('SP 04', 2, 'Garam'), L('SC 04', 3, 'Saus tomat'), L('SC 03', 2, 'Saus sambal'),
  L('SC 02', 1, 'Kecap manis'), L('SC 08', 1, 'Minyak kelapa murni'),
]
;(async () => {
  for (const n of ['PR-202612-007', 'PR-202612-006', 'PR-202612-008']) {
    const p = await db.purchaseRequest.findUnique({ where: { prNumber: n }, select: { prNumber: true, notes: true, status: true, deliveryLocation: { select: { name: true } }, requestedByEmployee: { select: { fullName: true } }, items: { select: { itemName: true, quantity: true, unit: true, notes: true } } } })
    if (p && !APPLY) console.log(JSON.stringify(p))
  }
  const trip = await db.booking.findUniqueOrThrow({ where: { id: TRIP }, select: { bookingCode: true, status: true, yacht: { select: { name: true } } } })
  const dup = await db.purchaseRequest.findFirst({ where: { deliveryLocationId: S2_LOC, notes: NOTES }, select: { prNumber: true } })
  if (dup) throw new Error(`Already created: ${dup.prNumber}`)
  const emp = await db.employee.findUniqueOrThrow({ where: { employeeNumber: 'SYM 02 - 05' }, select: { id: true, fullName: true } })
  const items = await Promise.all(LINES.map(async l => {
    const it = await db.purchaseItem.findUniqueOrThrow({ where: { sku: l.sku }, select: { id: true, name: true, baseUnit: true } })
    return { itemId: it.id, itemName: it.name, quantity: l.quantity, unit: it.baseUnit, notes: l.notes }
  }))
  const via = await routePrLines(db as any, S2_LOC, items)
  const status = initialPrStatus(via)
  const prNumber = await generatePrNumber(db as any)
  console.log(`${prNumber} → Samara II, ${status}, trip ${trip.bookingCode} (${trip.yacht?.name}, ${trip.status}), requested by ${emp.fullName}, notes "${NOTES}"`)
  items.forEach((i, n) => console.log(`  ${i.notes} → ${i.itemName} × ${i.quantity} ${i.unit} viaWarehouse=${via[n]}`))
  if (!APPLY) return console.log('DRY RUN', items.length)
  const now = new Date()
  const pr = await db.purchaseRequest.create({ data: {
    id: crypto.randomUUID(), prNumber, requestedById: ROY, requestedByEmployeeId: emp.id, deliveryLocationId: S2_LOC,
    purpose: 'TRIP', tripBookingId: TRIP, notes: NOTES, status, approvedById: ROY, approvedAt: now, updatedAt: now,
    items: { create: items.map((i, n) => ({ id: crypto.randomUUID(), viaWarehouse: via[n], ...i })) },
  } })
  await notifyPrRouted(db as any, { id: pr.id, prNumber, division: null }, via, { type: 'REQUEST_ORDER_SUBMITTED' })
  console.log('CREATED', JSON.stringify(await db.purchaseRequest.findUnique({ where: { id: pr.id }, select: { prNumber: true, status: true, approvedAt: true, requestedByEmployee: { select: { fullName: true } }, _count: { select: { items: true, notifications: true } } } })))
})().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => db.$disconnect())
