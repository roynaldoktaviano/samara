/** One-off 2026-12-14: link PO-202611-027 custom almond line to catalog D 03, merge stock, link PR-202612-003 restock line. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
import { movingAverageCost } from '../src/lib/valuation'
const db = new PrismaClient()
const APPLY = process.argv.includes('--apply')
const D03 = '1c771f7c-307a-4b5e-947e-5a8254ff035b'
const NAME = "Australia's own org almond unsweet 1 L"
const PO = 'db0743e3-33c4-4346-b375-b49845c9b852'
const GR = '457e73d1-f630-4238-8a99-8a4088652481'
const LB = '55c30fe3-7bbe-4378-9c04-d1fc91d82edb'
const RESTOCK_LINE = '9ce9a49e-3383-400f-9291-f7074ff54af1'
const PR_LINE = 'e4fc6a5f-7dc6-4a9d-bfb4-feb2afc2ff3d'
const COST = 107500
;(async () => {
  const poItem = await db.purchaseOrderItem.findFirstOrThrow({ where: { orderId: PO, itemId: null, itemName: NAME } })
  const grItem = await db.goodsReceiptItem.findFirstOrThrow({ where: { receiptId: GR, itemId: null, itemName: NAME } })
  const mv = await db.stockMovement.findFirstOrThrow({ where: { referenceId: GR, itemId: null, itemName: NAME } })
  const custom = await db.stockLot.findFirstOrThrow({ where: { itemId: null, itemName: NAME, locationId: LB } })
  const lot = await db.stockLot.findFirstOrThrow({ where: { itemId: D03, locationId: LB } })
  const rl = await db.purchaseRequestItem.findUniqueOrThrow({ where: { id: RESTOCK_LINE } })
  const pr = await db.purchaseRequest.findUniqueOrThrow({ where: { id: rl.requestId }, select: { id: true, prNumber: true } })
  const po = await db.purchaseOrder.findUniqueOrThrow({ where: { id: PO }, select: { poNumber: true, requestId: true } })
  if (rl.convertedAt || rl.itemId !== D03) throw new Error('restock line changed')
  const newCost = movingAverageCost(lot.quantity, lot.costPerUnit, custom.quantity, COST)
  console.log(`rename D 03 → ${NAME}, standardCost → ${COST}`)
  console.log(`PO item ${poItem.id} → itemId D03; GR item → D03 (unitCost ${COST}); movement → D03 (cost ${COST}×${mv.quantity})`)
  console.log(`LB lot D03 ${lot.quantity} @ ${lot.costPerUnit} + custom ${custom.quantity} → ${lot.quantity + custom.quantity} @ ${newCost.toFixed(0)}; delete custom lot`)
  console.log(`${pr.prNumber} restock line 9 → 8, converted to ${po.poNumber}; PO.requestId ${po.requestId} → ${pr.id}`)
  if (!APPLY) return console.log('DRY RUN')
  const now = new Date()
  await db.$transaction(async tx => {
    await tx.purchaseItem.update({ where: { id: D03 }, data: { name: NAME, standardCost: COST } })
    await tx.purchaseOrderItem.update({ where: { id: poItem.id }, data: { itemId: D03, itemName: NAME } })
    await tx.goodsReceiptItem.update({ where: { id: grItem.id }, data: { itemId: D03, unitCost: grItem.unitCost || COST } })
    await tx.stockMovement.update({ where: { id: mv.id }, data: { itemId: D03, itemName: null, unitCost: COST, totalCost: COST * mv.quantity } })
    await tx.stockLot.update({ where: { id: lot.id }, data: { quantity: lot.quantity + custom.quantity, costPerUnit: newCost, updatedAt: now } })
    await tx.stockLot.delete({ where: { id: custom.id } })
    await tx.purchaseRequestItem.updateMany({ where: { requestId: pr.id, itemId: D03 }, data: { itemName: NAME } })
    await tx.purchaseRequestItem.update({ where: { id: RESTOCK_LINE }, data: { quantity: 8, estimatedCost: COST, convertedAt: now, convertedPoId: PO, notes: `Already bought — ${po.poNumber} (8 pcs, received 4 Dec, GR-202612-001)` } })
    if (!po.requestId) await tx.purchaseOrder.update({ where: { id: PO }, data: { requestId: pr.id } })
  })
  console.log('applied')
})().catch(e => { console.error(e); process.exit(1) }).finally(() => db.$disconnect())
