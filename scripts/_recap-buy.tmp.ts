/** Read-only: open purchases (POs not fully received) and purchase plans (PR lines bound for Purchasing, no PO yet). Writes beli.json to argv[2]. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
import { writeFileSync } from 'fs'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient()
const d = (x: Date | null | undefined) => x ? x.toISOString().slice(0, 10) : ''
;(async () => {
  const pos = await db.purchaseOrder.findMany({
    where: { status: { in: ['DRAFT', 'ORDERED', 'IN_TRANSIT', 'PARTIALLY_RECEIVED'] }, orderType: 'GOODS' },
    select: { poNumber: true, status: true, supplierName: true, createdAt: true, expectedAt: true, deliveryLocation: { select: { name: true } }, transitStops: { orderBy: { sequence: 'asc' }, select: { location: { select: { name: true } } } },
      request: { select: { prNumber: true } }, items: { select: { itemId: true, itemName: true, orderedQty: true, receivedQty: true, unit: true } } },
    orderBy: { createdAt: 'asc' },
  })
  const poRows = pos.flatMap(p => p.items.filter(i => i.orderedQty - i.receivedQty > 1e-9).map(i => ({
    kind: 'PO', doc: p.poNumber ?? '', pr: p.request?.prNumber ?? '', status: p.status, supplier: p.supplierName ?? '', date: d(p.createdAt), eta: d(p.expectedAt),
    to: [...p.transitStops.map(s => s.location.name), p.deliveryLocation?.name].filter(Boolean).join(' → '),
    itemId: i.itemId, name: i.itemName, qty: i.orderedQty - i.receivedQty, ordered: i.orderedQty, received: i.receivedQty, unit: i.unit,
  })))
  const prItems = await db.purchaseRequestItem.findMany({
    where: { convertedPoId: null, request: { status: { in: ['DRAFT', 'PENDING_APPROVAL', 'ON_PROCESS'] } }, OR: [{ viaWarehouse: false }, { warehouseDecision: 'PURCHASE' }] },
    select: { itemId: true, itemName: true, quantity: true, unit: true, warehouseDecision: true, viaWarehouse: true, backorderQty: true, supplierName: true,
      request: { select: { prNumber: true, status: true, createdAt: true, notes: true, deliveryLocation: { select: { name: true } } } } },
  })
  const prRows = prItems.map(i => ({ kind: 'PR', doc: i.request.prNumber, pr: i.request.prNumber, status: i.request.status, supplier: i.supplierName ?? '', date: d(i.request.createdAt), eta: '',
    to: i.request.deliveryLocation?.name ?? '', itemId: i.itemId, name: i.itemName, qty: i.quantity, ordered: i.quantity, received: 0, unit: i.unit, note: i.request.notes ?? '' }))
  const ids = [...new Set([...poRows, ...prRows].map(r => r.itemId).filter(Boolean) as string[])]
  const items = new Map((await db.purchaseItem.findMany({ where: { id: { in: ids } }, select: { id: true, sku: true, type: true } })).map(i => [i.id, i]))
  const rows = [...poRows, ...prRows].map((r, n) => ({ id: n + 1, ...r, sku: r.itemId ? items.get(r.itemId)?.sku ?? '' : '', category: r.itemId ? items.get(r.itemId)?.type ?? '' : '' }))
  writeFileSync(`${process.argv[2]}/beli.json`, JSON.stringify({ rows }))
  const by = new Map<string, number>(); for (const r of rows) by.set(`${r.kind} ${r.doc} ${r.status} ${r.supplier} → ${r.to} (eta ${r.eta || '-'}, ${r.date})`, (by.get(`${r.kind} ${r.doc} ${r.status} ${r.supplier} → ${r.to} (eta ${r.eta || '-'}, ${r.date})`) ?? 0) + 1)
  for (const [k, v] of by) console.log(k, '|', v, 'lines')
  await db.$disconnect()
})()
