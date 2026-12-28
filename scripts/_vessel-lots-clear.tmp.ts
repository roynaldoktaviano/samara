/** One-off: clear stock lots left at ship/galley (EXPENSE_ON_RECEIVE) locations — on a yacht only the POS bar
 * holds stock (beverages); everything else was already booked as usage on arrival. ASSET lots are kept (still
 * waiting to be registered in the ship Inventory). Each cleared lot gets an ADJUSTMENT movement (no usageType,
 * so no extra trip cost). Dry run unless --apply. Pass DATABASE_URL for another tenant. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
import { effectiveConsumptionMode } from '../src/lib/purchasing/consumptionMode'
import { normalizeTreatment } from '../src/lib/purchasing/treatment'
const db = new PrismaClient()
const APPLY = process.argv.includes('--apply')
const rp = (n: number) => 'Rp ' + Math.round(n).toLocaleString('id-ID')

;(async () => {
  const locs = await db.stockLocation.findMany({ select: { id: true, name: true, type: true, consumptionMode: true, isPosBar: true, yacht: { select: { name: true } } } })
  const expensed = new Map(locs.filter(l => effectiveConsumptionMode(l) === 'EXPENSE_ON_RECEIVE').map(l => [l.id, l.yacht && l.yacht.name !== l.name ? `${l.yacht.name} / ${l.name}` : l.name]))
  const lots = await db.stockLot.findMany({
    where: { locationId: { in: [...expensed.keys()] }, quantity: { not: 0 } },
    include: { item: { select: { name: true, treatment: true } } },
    orderBy: [{ locationId: 'asc' }, { itemName: 'asc' }],
  })
  const toClear = lots.filter(l => normalizeTreatment(l.item?.treatment) !== 'ASSET')
  const admin = await db.user.findFirst({ where: { role: 'SUPER_ADMIN' }, select: { id: true } })
  if (!admin) throw new Error('No SUPER_ADMIN user for createdById')

  let value = 0
  for (const l of toClear) {
    value += l.quantity * l.costPerUnit
    console.log(`${expensed.get(l.locationId)} | ${l.item?.name ?? l.itemName} | qty ${l.quantity} @ ${rp(l.costPerUnit)}`)
  }
  console.log(`\n${toClear.length} lots to clear (${lots.length - toClear.length} ASSET lots kept), value ${rp(value)}`)
  if (!APPLY) { console.log('Dry run — pass --apply to write.'); return db.$disconnect() }

  await db.$transaction(async tx => {
    for (const l of toClear) {
      await tx.stockLot.update({ where: { id: l.id }, data: { quantity: 0, updatedAt: new Date() } })
      await tx.stockMovement.create({
        data: {
          id: crypto.randomUUID(), fromLocationId: l.quantity > 0 ? l.locationId : null, toLocationId: l.quantity < 0 ? l.locationId : null,
          quantity: Math.abs(l.quantity), type: 'ADJUSTMENT', referenceId: l.id, referenceType: 'StockLot',
          notes: 'Ship holds no stock (only bar beverages) — cleared, already expensed on receive',
          createdById: admin.id, unitCost: l.costPerUnit, totalCost: 0,
          ...(l.itemId ? { itemId: l.itemId } : { itemName: l.itemName }),
        },
      })
    }
  }, { timeout: 120_000 })
  console.log('Applied.')
  await db.$disconnect()
})()
