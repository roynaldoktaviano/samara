/** One-off: orderan gudang + barang kamar trip 28–31/12/26 Samara I (SL1-PC-0010) → 2 PRs (Oswal galley, Geri kamar), approval bypassed (approved by Roy). Dry run unless --apply. */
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
const TRIP = 'cmsbnqwm6008iqpo0tnjh58g8' // SL1-PC-0010, 28–31 Dec
type Line = { sku: string | null; quantity: number; unit?: string; name?: string; notes: string }
const L = (sku: string | null, quantity: number, notes: string, extra: Partial<Line> = {}): Line => ({ sku, quantity, notes, ...extra })
const ORDERS: { emp: string; notes: string; lines: Line[] }[] = [
  { emp: 'SYM 01 - 05', notes: 'Orderan gudang trip 28–31 Des Samara 1', lines: [
    L('HK 03', 4, 'Tisu kitchen'), L('D 04', 8, 'Susu Greenfield'), L('D 01', 3, 'Oat milk'), L('SP 01', 3, 'Kaldu jamur'),
    L('BF 06', 1, 'Verkade'), L('SP 05', 5, 'Gula'), L('PS 02', 1, 'Spageti no. 11'), L('BF 12', 2, 'Chamomile tea'),
    L('BF 03', 2, 'Breakfast tea'), L('TP 06', 2, 'Tepung pisang goreng'), L('SC 04', 3, 'Saus tomat'), L('BF 07', 3, 'Firming kitchen'),
    L('FR 05', 3, 'Tuna'), L('FR 08', 2, 'Bacon'), L('FR 09', 2, 'Salmon'), L('FR 06', 5, 'Dori'), L('FR 04', 6, 'Udang'),
    L('FR 07', 4, 'Fish finger'), L(null, 4, 'Beef angus — tidak ada di katalog', { unit: 'pcs', name: 'Beef Angus' }),
    L('PS 04', 1, 'San Remo'), L('SC 01', 1, 'Olive oil'), L('SP 04', 1, 'Garam'), L('PS 05', 1, 'Cirio'),
    L('SC 09', 2, 'Mayonaise'), L('TP 03', 2, 'Tepung tapioka'), L('TP 02', 2, 'Tepung jagung'), L('TP 10', 4, 'Tepung sajiku'),
    L('FR 10', 1, 'Minced beef / daging cincang'), L('FR 11', 2, 'Smoke ham'),
  ] },
  { emp: 'SYM 01 - 08', notes: 'Orderan barang kamar trip 28–31 Des Samara 1', lines: [
    L('HK 04', 4, 'Kamar — Tisu makan 4 pcs'), L('HK 02', 1, 'Kamar — Tisu rol 1 pcs'),
  ] },
]
;(async () => {
  const trip = await db.booking.findUniqueOrThrow({ where: { id: TRIP }, select: { bookingCode: true, startDate: true, endDate: true, yacht: { select: { name: true } } } })
  console.log(`Trip ${trip.bookingCode} ${trip.yacht?.name} ${trip.startDate.toISOString().slice(0, 10)}→${trip.endDate.toISOString().slice(0, 10)}`)
  for (const o of ORDERS) {
    const emp = await db.employee.findUniqueOrThrow({ where: { employeeNumber: o.emp }, select: { id: true, fullName: true } })
    const dup = await db.purchaseRequest.findFirst({ where: { tripBookingId: TRIP, requestedByEmployeeId: emp.id }, select: { prNumber: true } })
    if (dup) { console.log(`SKIP ${emp.fullName}: already ${dup.prNumber}`); continue }
    const items = await Promise.all(o.lines.map(async l => {
      const it = l.sku ? await db.purchaseItem.findUniqueOrThrow({ where: { sku: l.sku }, select: { id: true, name: true, baseUnit: true } }) : null
      return { itemId: it?.id ?? null, itemName: it?.name ?? l.name!, quantity: l.quantity, unit: l.unit ?? it!.baseUnit, notes: l.notes }
    }))
    const via = await routePrLines(db as any, S1_LOC, items)
    const status = initialPrStatus(via)
    const prNumber = await generatePrNumber(db as any)
    console.log(`\n${prNumber} → Samara I, ${status}, requested by ${emp.fullName}, ${items.length} lines`)
    for (const [n, i] of items.entries()) {
      const stock = i.itemId ? (await db.stockLot.aggregate({ where: { itemId: i.itemId, location: { name: 'Gudang Labuan Bajo' } }, _sum: { quantity: true } }))._sum.quantity ?? 0 : null
      console.log(`  ${n + 1}. ${i.notes} → ${i.itemName} × ${i.quantity} ${i.unit} | gudang ${stock ?? '-'}${stock !== null && stock < i.quantity ? ' SHORT' : ''} via=${via[n] ? 'WH' : 'PURCH'}`)
    }
    if (!APPLY) { console.log('DRY RUN'); continue }
    const now = new Date()
    const pr = await db.purchaseRequest.create({ data: {
      id: crypto.randomUUID(), prNumber, requestedById: ROY, requestedByEmployeeId: emp.id, deliveryLocationId: S1_LOC,
      purpose: 'TRIP', tripBookingId: TRIP, notes: o.notes, status, approvedById: ROY, approvedAt: now, updatedAt: now,
      items: { create: items.map((i, n) => ({ id: crypto.randomUUID(), viaWarehouse: via[n], ...i })) },
    } })
    await notifyPrRouted(db as any, { id: pr.id, prNumber, division: null }, via, { type: 'REQUEST_ORDER_SUBMITTED' })
    console.log('CREATED', JSON.stringify(await db.purchaseRequest.findUnique({ where: { id: pr.id }, select: { prNumber: true, status: true, approvedAt: true, tripBooking: { select: { bookingCode: true } }, requestedByEmployee: { select: { fullName: true } }, _count: { select: { items: true, notifications: true } } } })))
  }
})().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => db.$disconnect())
