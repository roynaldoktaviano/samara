/** One-off: mark the PENDING transfers from the Transfers list RECEIVED in full (dispatch → receive, same logic as
 * PATCH /api/purchasing/transfers/[id]), so stock leaves the source and lands at the destination. Dry run unless --apply. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
import crypto from 'crypto'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient({ transactionOptions: { timeout: 300_000, maxWait: 60_000 } })
const APPLY = process.argv.includes('--apply')
const ROY = 'cmpxhypio002qqqim054d47tq'
const PLACEHOLDER_PHOTO = 'backfill/no-photo'
// Oldest first, so shared source stock is drawn in creation order.
const NUMS = ['TR-202611-002', 'TR-202612-001', 'TR-202612-003', 'TR-202612-004', 'TR-202612-005', 'TR-202612-006']
const key = (it: { itemId: string | null; itemName: string }) => it.itemId ?? `name:${it.itemName}`

;(async () => {
  const roy = await db.user.findUnique({ where: { id: ROY }, select: { name: true, email: true } })
  if (!roy) throw new Error('Roy user not found in this DB')
  const locs = new Map((await db.stockLocation.findMany({ select: { id: true, name: true } })).map(l => [l.id, l.name]))
  const trs = await db.stockTransfer.findMany({ where: { transferNumber: { in: NUMS } }, include: { items: true } })
  trs.sort((a, b) => NUMS.indexOf(a.transferNumber) - NUMS.indexOf(b.transferNumber))

  // Pre-check: combined demand per source item vs on-hand.
  const demand = new Map<string, { qty: number; name: string; loc: string }>()
  for (const t of trs) {
    if (t.status !== 'PENDING') { console.log(`SKIP ${t.transferNumber}: status ${t.status}`); continue }
    for (const i of t.items) {
      const k = `${t.fromLocationId}|${key(i)}`
      const d = demand.get(k) ?? { qty: 0, name: i.itemName, loc: t.fromLocationId }
      d.qty += i.requestedQty; demand.set(k, d)
    }
  }
  let short = false
  for (const [k, d] of demand) {
    const [locId, ik] = k.split('|')
    const lots = await db.stockLot.findMany({ where: { locationId: locId, ...(ik.startsWith('name:') ? { itemId: null, itemName: ik.slice(5) } : { itemId: ik }) } })
    const have = lots.reduce((s, l) => s + l.quantity, 0)
    if (have + 1e-9 < d.qty) { short = true; console.log(`SHORT ${d.name} @ ${locs.get(locId)}: need ${d.qty}, have ${have}`) }
  }
  if (short) throw new Error('Not enough stock — aborting')

  const { receiveTransferLeg } = await import('../src/lib/purchasing/transferActions')
  for (const t of trs) {
    if (t.status !== 'PENDING') continue
    const lines = t.items.filter(i => i.requestedQty > 0)
    console.log(`\n${t.transferNumber}  ${locs.get(t.fromLocationId)} → ${locs.get(t.toLocationId)}  (${lines.length} items)`)
    const catalogIds = lines.map(i => i.itemId).filter(Boolean) as string[]
    const stdCost = new Map((await db.purchaseItem.findMany({ where: { id: { in: catalogIds } }, select: { id: true, standardCost: true } })).map(i => [i.id, i.standardCost]))
    let value = 0
    const plan: { line: typeof lines[number]; cost: number }[] = []
    for (const line of lines) {
      const lot = await db.stockLot.findFirst({ where: line.itemId ? { itemId: line.itemId, locationId: t.fromLocationId } : { itemId: null, itemName: line.itemName, locationId: t.fromLocationId } })
      const cost = line.unitCost || lot?.costPerUnit || (line.itemId ? stdCost.get(line.itemId) ?? 0 : 0)
      plan.push({ line, cost }); value += line.requestedQty * cost
      console.log(`  - ${line.itemName}: ${line.requestedQty} @ ${Math.round(cost)}`)
    }
    console.log(`  value ≈ Rp ${Math.round(value).toLocaleString('id-ID')}`)
    if (!APPLY) continue

    // 1) Dispatch — mirrors the API's dispatch action.
    await db.$transaction(async tx => {
      const claimed = await tx.stockTransfer.updateMany({
        where: { id: t.id, status: 'PENDING' },
        data: { status: 'DISPATCHED', dispatchedById: ROY, dispatchPhotoKey: PLACEHOLDER_PHOTO, dispatchedAt: new Date(), updatedAt: new Date() },
      })
      if (!claimed.count) throw new Error(`${t.transferNumber} no longer PENDING`)
      for (const { line, cost } of plan) {
        const lot = await tx.stockLot.findFirst({ where: line.itemId ? { itemId: line.itemId, locationId: t.fromLocationId } : { itemId: null, itemName: line.itemName, locationId: t.fromLocationId } })
        await tx.stockLot.update({ where: { id: lot!.id }, data: { quantity: { decrement: line.requestedQty }, updatedAt: new Date() } })
        await tx.stockMovement.create({
          data: {
            id: crypto.randomUUID(), fromLocationId: t.fromLocationId, quantity: line.requestedQty, type: 'TRANSFER_OUT', referenceId: t.id, referenceType: 'StockTransfer', createdById: ROY,
            ...(line.itemId ? { itemId: line.itemId } : { itemName: line.itemName }),
            unitCost: cost, totalCost: line.requestedQty * cost,
          },
        })
        await tx.stockTransferItem.update({ where: { id: line.id }, data: { dispatchedQty: line.requestedQty, unitCost: cost } })
      }
    })
    // 2) Receive in full — shared helper (destination lots, moving avg, usage, PO finalize, backorders).
    const res = await receiveTransferLeg(db as never, t.id, {
      items: plan.map(p => ({ itemId: p.line.itemId, itemName: p.line.itemName, receivedQty: p.line.requestedQty })),
      receivePhotoKey: PLACEHOLDER_PHOTO, receivedByName: roy.name ?? null, receivedById: ROY, movementCreatedById: ROY,
    })
    if (!res.ok) throw new Error(`${t.transferNumber} receive failed: ${res.error}`)
    // No real photos — clear the placeholder so the list shows "—" instead of a broken image.
    await db.stockTransfer.update({ where: { id: t.id }, data: { dispatchPhotoKey: null, receivePhotoKey: null, notes: [t.notes, 'Bulk-received by admin (backfill, no photos)'].filter(Boolean).join(' · ') } })
    console.log(`  ✓ RECEIVED`)
  }
  console.log(APPLY ? '\nDone.' : '\nDRY RUN — nothing written. Re-run with --apply.')
  await db.$disconnect()
  process.exit(0)
})().catch(async e => { console.error(e); await db.$disconnect(); process.exit(1) })
