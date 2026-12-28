/** One-off: ml-based drinks (base=ml, purchase=bottle) carry a PER-BOTTLE price in stockLot.costPerUnit / standardCost /
 * transfer lines / movements from the Nov stock-count import. Divide by conversionFactor so it's per ml. Dry run unless --apply. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient({ transactionOptions: { timeout: 300_000, maxWait: 60_000 } })
const APPLY = process.argv.includes('--apply')
// No drink costs more than this per ml (Rp 2.000/ml = Rp 1,5 jt per 750 ml bottle); anything above is a bottle price.
const PER_ML_MAX = 2000
const rp = (n: number) => 'Rp ' + Math.round(n).toLocaleString('id-ID')

;(async () => {
  const items = await db.purchaseItem.findMany({ where: { baseUnit: 'ml', conversionFactor: { gt: 1 } }, select: { id: true, name: true, conversionFactor: true, standardCost: true } })
  const locs = new Map((await db.stockLocation.findMany({ select: { id: true, name: true, yacht: { select: { name: true } } } })).map(l => [l.id, l.yacht ? `${l.name} (${l.yacht.name})` : l.name]))
  const ids = items.map(i => i.id)
  const lots = await db.stockLot.findMany({ where: { itemId: { in: ids }, costPerUnit: { gt: PER_ML_MAX } } })
  const tris = await db.stockTransferItem.findMany({ where: { itemId: { in: ids }, unitCost: { gt: PER_ML_MAX } }, include: { transfer: { select: { transferNumber: true } } } })
  // Only ml-scale movements — legacy CariStok rows count bottles at a bottle price, so their totals are already right.
  const mvs = await db.stockMovement.findMany({ where: { itemId: { in: ids }, unitCost: { gt: PER_ML_MAX }, referenceType: 'StockTransfer', quantity: { gte: 100 } } })
  const cf = new Map(items.map(i => [i.id, i.conversionFactor]))
  const name = new Map(items.map(i => [i.id, i.name]))

  let before = 0, after = 0
  console.log('== Item standard cost ==')
  const stdFix = items.filter(i => i.standardCost > PER_ML_MAX)
  for (const i of stdFix) console.log(`  ${i.name}: ${rp(i.standardCost)} → ${(i.standardCost / i.conversionFactor).toFixed(2)}/ml`)
  console.log('== Stock lots ==')
  for (const l of lots) {
    const f = cf.get(l.itemId!)!; const v0 = l.quantity * l.costPerUnit, v1 = v0 / f
    before += v0; after += v1
    console.log(`  ${name.get(l.itemId!)?.slice(0, 40)} @ ${locs.get(l.locationId)}: qty ${l.quantity} ml, ${rp(l.costPerUnit)} → ${(l.costPerUnit / f).toFixed(2)}/ml | value ${rp(v0)} → ${rp(v1)}`)
  }
  console.log('== Transfer lines ==')
  for (const t of tris) console.log(`  ${t.transfer.transferNumber} ${t.itemName}: ${rp(t.unitCost)} → ${(t.unitCost / cf.get(t.itemId!)!).toFixed(2)}/ml`)
  console.log('== Movements ==')
  for (const m of mvs) console.log(`  ${m.type} ${name.get(m.itemId!)} qty ${m.quantity}: total ${rp(m.totalCost ?? 0)} → ${rp((m.totalCost ?? 0) / cf.get(m.itemId!)!)}`)
  console.log(`\nInventory value of affected lots: ${rp(before)} → ${rp(after)}`)
  console.log(`Counts: ${stdFix.length} items, ${lots.length} lots, ${tris.length} transfer lines, ${mvs.length} movements`)

  // Lots counted in BOTTLES (qty < 100 "ml", from the Nov bar opname / legacy imports): qty × conversionFactor so
  // they're in ml like every other lot. Skipped if that item+location ever had an ml-scale movement (ambiguous).
  const small = await db.stockLot.findMany({ where: { itemId: { in: ids }, quantity: { gt: 0, lt: 100 } } })
  const smallItems = await db.purchaseItem.findMany({ where: { id: { in: small.map(l => l.itemId!) } }, select: { id: true, name: true, conversionFactor: true } })
  for (const i of smallItems) { cf.set(i.id, i.conversionFactor); name.set(i.id, i.name) }
  const bottleLots: typeof small = []
  console.log('\n== Bottle-counted lots → ml ==')
  for (const l of small) {
    const mlScale = await db.stockMovement.count({ where: { itemId: l.itemId, quantity: { gte: 100 }, OR: [{ toLocationId: l.locationId }, { fromLocationId: l.locationId }] } })
    if (mlScale) { console.log(`  SKIP ${name.get(l.itemId!)} @ ${locs.get(l.locationId)}: qty ${l.quantity} (has ${mlScale} ml-scale movements)`); continue }
    bottleLots.push(l)
    console.log(`  ${name.get(l.itemId!)?.slice(0, 40)} @ ${locs.get(l.locationId)}: ${l.quantity} btl → ${+(l.quantity * cf.get(l.itemId!)!).toFixed(2)} ml`)
  }
  console.log(`Bottle lots to convert: ${bottleLots.length}`)

  if (APPLY) {
    await db.$transaction(async tx => {
      for (const i of stdFix) await tx.purchaseItem.update({ where: { id: i.id }, data: { standardCost: i.standardCost / i.conversionFactor } })
      for (const l of lots) await tx.stockLot.update({ where: { id: l.id }, data: { costPerUnit: l.costPerUnit / cf.get(l.itemId!)! } })
      for (const t of tris) await tx.stockTransferItem.update({ where: { id: t.id }, data: { unitCost: t.unitCost / cf.get(t.itemId!)! } })
      for (const l of bottleLots) await tx.stockLot.update({ where: { id: l.id }, data: { quantity: l.quantity * cf.get(l.itemId!)! } })
      for (const m of mvs) { const f = cf.get(m.itemId!)!; await tx.stockMovement.update({ where: { id: m.id }, data: { unitCost: (m.unitCost ?? 0) / f, totalCost: (m.totalCost ?? 0) / f } }) }
    })
    console.log('APPLIED.')
  } else console.log('DRY RUN — nothing written.')

  await db.$disconnect(); process.exit(0)
})().catch(async e => { console.error(e); await db.$disconnect(); process.exit(1) })
