/** One-off: barang masuk Gudang Labuan Bajo 27 Des 2026 (cargo frozen Bali, laporan Gio): Dori 14, Udang 5, Wagyu 25 pcs.
 *  - Udang 5 + Dori 9 = susulan PO-202612-003 → GR baru
 *  - Dori 5 + Wagyu 25 = belum ada PO → RECEIPT movement + stok, tanpa GR
 * unitCost 0 on the GR (as GR-202612-003) → valued at standardCost; catalog prices untouched. Dry run unless --apply. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
import { nextSeq } from '../src/lib/purchasing/docNumber'
import { movingAverageCost } from '../src/lib/valuation'
const db = new PrismaClient({ transactionOptions: { timeout: 40_000, maxWait: 10_000 } })
const APPLY = process.argv.includes('--apply')
const AT = new Date('2026-12-27T01:00:00.000Z')
const GUDANG = '55c30fe3-7bbe-4378-9c04-d1fc91d82edb', GIO = 'c0061205-8f87-4c5c-a5f0-ad72716f3d62'
const TAG = 'Cargo frozen Bali 27 Des 2026'
const PO_LINES = [{ sku: 'FR 04', qty: 5 }, { sku: 'FR 06', qty: 9 }]
const NO_PO = [{ sku: 'FR 06', qty: 5 }, { sku: 'FR 02', qty: 25 }]
const EXPECT: Record<string, [number, number]> = { 'FR 02': [0, 25], 'FR 04': [8, 13], 'FR 06': [2, 16] }
const SKUS = Object.keys(EXPECT)
const show = async (c: any) => (await c.stockLot.findMany({ where: { locationId: GUDANG, item: { sku: { in: SKUS } } }, include: { item: { select: { sku: true, name: true } } } })).map((l: any) => `${l.item.sku} ${l.item.name}: ${l.quantity} @${l.costPerUnit}`)
;(async () => {
  const [items, gio, back, legs] = await Promise.all([
    db.purchaseItem.findMany({ where: { sku: { in: SKUS } } }),
    db.employee.findUnique({ where: { id: GIO } }) as any,
    db.purchaseRequestItem.findMany({ where: { backorderQty: { gt: 0 }, item: { sku: { in: SKUS } } }, include: { request: { select: { prNumber: true, status: true } } } }),
    db.stockTransfer.count({ where: { order: { poNumber: 'PO-202612-003' }, status: { in: ['PENDING', 'DISPATCHED'] } } as any }).catch(() => 'n/a'),
  ])
  console.log('Employee:', gio?.fullName ?? gio?.name ?? JSON.stringify(gio)?.slice(0, 150)); console.log('Open legs', legs)
  console.log('Backorders:', back.map(b => `${b.request.prNumber} ${b.request.status} ${b.itemName} ${b.backorderQty}`))
  console.log('Before', await show(db))
  const bySku = new Map(items.map(i => [i.sku, i]))
  try {
    await db.$transaction(async tx => {
      const [po0] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "PurchaseOrder" WHERE "poNumber" = 'PO-202612-003' FOR UPDATE`
      const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: po0.id }, include: { items: true, transitStops: true } })
      if (po.status !== 'PARTIALLY_RECEIVED' || po.transitStops.length) throw new Error('PO state changed')
      if (await tx.stockMovement.count({ where: { notes: { contains: TAG } } })) throw new Error('already recorded')
      const add = async (sku: string, qty: number, ref: { referenceId?: string; referenceType?: string; notes: string }) => {
        const it = bySku.get(sku)!, cost = it.standardCost
        const lot = await tx.stockLot.findFirstOrThrow({ where: { itemId: it.id, locationId: GUDANG } })
        await tx.stockLot.update({ where: { id: lot.id }, data: { quantity: { increment: qty }, costPerUnit: movingAverageCost(lot.quantity, lot.costPerUnit, qty, cost) } })
        await tx.stockMovement.create({ data: { id: crypto.randomUUID(), itemId: it.id, toLocationId: GUDANG, quantity: qty, type: 'RECEIPT', unitCost: cost, totalCost: qty * cost, createdById: po.createdById, createdAt: AT, ...ref } })
      }
      const nums = await tx.goodsReceipt.findMany({ where: { grNumber: { startsWith: 'GR-202612-' } }, select: { grNumber: true } })
      const grNumber = `GR-202612-${String(nextSeq(nums.map(n => n.grNumber))).padStart(3, '0')}`
      const gr = await tx.goodsReceipt.create({ data: { id: crypto.randomUUID(), grNumber, orderId: po.id, receivedByEmployeeId: GIO, receiverName: 'Gio', locationId: GUDANG, notes: `${TAG} — susulan, dicatat 29 Des dari laporan Gio`, receivedAt: AT, createdAt: AT,
        items: { create: PO_LINES.map(l => ({ id: crypto.randomUUID(), itemId: bySku.get(l.sku)!.id, itemName: bySku.get(l.sku)!.name, receivedQty: l.qty })) } } })
      for (const l of PO_LINES) {
        const line = po.items.find(p => p.itemId === bySku.get(l.sku)!.id)!
        if (line.orderedQty - line.receivedQty !== l.qty) throw new Error(`outstanding mismatch ${l.sku}`)
        await tx.purchaseOrderItem.update({ where: { id: line.id }, data: { receivedQty: { increment: l.qty } } })
        await add(l.sku, l.qty, { referenceId: gr.id, referenceType: 'GoodsReceipt', notes: TAG })
      }
      for (const l of NO_PO) await add(l.sku, l.qty, { notes: `${TAG} — belum ada PO, harga sementara dari standard cost` })
      const after = await tx.purchaseOrderItem.findMany({ where: { orderId: po.id } })
      const status = after.every(p => p.receivedQty >= p.orderedQty) ? 'RECEIVED' : 'PARTIALLY_RECEIVED'
      await tx.purchaseOrder.update({ where: { id: po.id }, data: { status } })
      for (const s of SKUS) { const l = await tx.stockLot.aggregate({ where: { itemId: bySku.get(s)!.id, locationId: GUDANG }, _sum: { quantity: true } }); if (l._sum.quantity !== EXPECT[s][1]) throw new Error(`unexpected stock ${s}: ${l._sum.quantity}`) }
      console.log('GR', grNumber, '| PO ->', status, after.map(p => `${p.itemName} ${p.receivedQty}/${p.orderedQty}`)); console.log('After', await show(tx))
      if (!APPLY) throw new Error('DRY RUN — rolled back')
    })
    console.log('APPLIED'); console.log('Verify', await show(db))
  } catch (e: any) { if (/DRY RUN/.test(e.message)) console.log(e.message); else throw e }
})().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => db.$disconnect())
