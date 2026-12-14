import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
import { allocateBackorders } from '../src/lib/purchasing/backorders'
const db = new PrismaClient()
;(async () => {
  const r = null
  console.log('allocated', JSON.stringify(r))
  const l = await db.purchaseRequestItem.findMany({ where: { itemId: '1c771f7c-307a-4b5e-947e-5a8254ff035b', request: { prNumber: 'PR-202612-003' } }, select: { itemName: true, quantity: true, backorderQty: true, warehouseReserveQty: true, convertedPoId: true } })
  console.log(JSON.stringify(l))
  const tr = await db.stockTransfer.findMany({ where: { requestId: '14261de4-230e-47c5-832d-1159da295185' } as any, select: { transferNumber: true, status: true, items: { where: { itemId: '1c771f7c-307a-4b5e-947e-5a8254ff035b' }, select: { requestedQty: true } } } as any })
  console.log(JSON.stringify(tr))
  const lot = await db.stockLot.findMany({ where: { itemId: '1c771f7c-307a-4b5e-947e-5a8254ff035b', locationId: '55c30fe3-7bbe-4378-9c04-d1fc91d82edb' }, select: { quantity: true, costPerUnit: true } })
  console.log(JSON.stringify(lot))
})().catch(e => { console.error(e); process.exit(1) }).finally(() => db.$disconnect())
