/** One-off: Orderan gudang trip 05–08/12/26 — update PR-202612-001 (Samara I) + new PR Samara II, no approval. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
import crypto from 'crypto'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient()
const APPLY = process.argv.includes('--apply')
const ROY = 'cmpxhypio002qqqim054d47tq'
const S1_PR = 'PR-202612-001'
const S2_LOC = 'de4e8c93-9051-47cc-a65f-6ae82e68a1f5' // Samara II (VESSEL)
const TP_SKU = 'HK 11'
const S1_LOC = 'c49fef8d-a21f-4f79-9666-0cb3e350c960' // Samara I (VESSEL)
const S1_TRIP = 'cmplz59sp002wl404hzgrw7wr' // Open Trip Komodo 4D3N 5–8 Dec
const ARIS = '96a9ea14-4844-4415-a494-e8cca6e868df'

;(async () => {
  const bySku = async (sku: string) => {
    const it = await db.purchaseItem.findUnique({ where: { sku }, select: { id: true, name: true, baseUnit: true, purchaseUnit: true } })
    if (!it) throw new Error(`SKU ${sku} not found`)
    return it
  }
  // ── New catalog item: toilet paper 6 roll ──
  let tp = await db.purchaseItem.findUnique({ where: { sku: TP_SKU } })
  console.log(tp ? `Item ${TP_SKU} exists: ${tp.name}` : `CREATE item ${TP_SKU} "Toilet Paper 6 Roll" (SUPPLY/Housekeeping/CONSUMABLE, pcs)`)
  if (!tp && APPLY) {
    tp = await db.purchaseItem.create({ data: { sku: TP_SKU, name: 'Toilet Paper 6 Roll', type: 'SUPPLY', category: 'Housekeeping', treatment: 'CONSUMABLE', baseUnit: 'pcs', purchaseUnit: 'pcs', conversionFactor: 1, isStockTracked: true, isSoldInPos: true } as any })
  }

  // ── Samara II: new PR ──
  const s2Lines: { sku: string; qty: number; unit?: string; note?: string }[] = [
    { sku: 'PS 04', qty: 2 },                                  // Saos bolognese
    { sku: 'TP 02', qty: 1, note: 'Tepung maizena 1 kg' },     // Maizena 750gr
    { sku: 'PS 02', qty: 1 },                                  // Spageti
    { sku: 'BF 07', qty: 1 },                                  // Firming kitchen
    { sku: 'SP 05', qty: 3 },                                  // Gula
    { sku: 'HK 03', qty: 3, note: 'Tisu kitchen 1 pcs (3 roll)' },
    { sku: 'FR 05', qty: 5 },                                  // Tuna
    { sku: 'FR 07', qty: 2 },                                  // Fish finger
    { sku: 'FR 06', qty: 1 },                                  // Dori
    { sku: 'FR 02', qty: 2 },                                  // Wagyu
    { sku: 'TP 04', qty: 1 },                                  // Segitiga Biru
    { sku: 'TP 01', qty: 1 },                                  // Kobe crispy
    { sku: 'SP 03', qty: 2 },                                  // Corn kernel
    { sku: 'TP 06', qty: 2 },                                  // Pisang goreng Mamasuka
    { sku: 'SP 04', qty: 2 },                                  // Garam Dolphin
    { sku: 'SP 06', qty: 1 },                                  // Bawang goreng
    { sku: 'HK 05', qty: 1, note: 'Mama Lemon 5 Liter' },      // Mama Lime 5 L
    { sku: 'CAN 04', qty: 24, note: 'Bar — Tonic water 1 dos (24 can)' },
    { sku: 'D 08', qty: 4, note: 'Bar' },                      // Ultra milk
    { sku: 'D 02', qty: 2, note: 'Bar — unsweetened soy' },
    { sku: 'D 03', qty: 2, note: 'Bar — unsweetened almond' },
    { sku: 'AL 06', qty: 1, unit: 'bottle', note: 'Bar' },     // Bacardi white rum
    { sku: 'HK 04', qty: 6, note: 'HK' },                      // Facial tissue
    { sku: TP_SKU, qty: 1, note: 'HK — Toilet paper 1 pcs (6 roll)' },
  ]
  const lines = []
  for (const l of s2Lines) {
    const it = l.sku === TP_SKU ? (tp ?? { id: 'NEW', name: 'Toilet Paper 6 Roll', baseUnit: 'pcs', purchaseUnit: 'pcs' }) : await bySku(l.sku)
    lines.push({ itemId: it.id, itemName: it.name, quantity: l.qty, unit: l.unit ?? it.baseUnit, notes: l.note ?? null })
  }
  const s1Lines: { sku: string; qty: number; unit?: string; note?: string }[] = [
    { sku: 'TP 09', qty: 1, note: 'Tepung roti' },
    { sku: 'FR 10', qty: 2 },                                  // Mince beef
    { sku: 'SP 02', qty: 1, note: 'Santan: order 3, PR-202612-001 had 2' },
    { sku: 'FR 04', qty: 1, note: 'Udang: order 2, PR-202612-001 had 1' },
    { sku: TP_SKU, qty: 1, note: 'HK — Toilet paper 1 pcs (6 roll)' },
  ]
  const s1 = []
  for (const l of s1Lines) {
    const it = l.sku === TP_SKU ? (tp ?? { id: 'NEW', name: 'Toilet Paper 6 Roll', baseUnit: 'pcs', purchaseUnit: 'pcs' }) : await bySku(l.sku)
    s1.push({ itemId: it.id, itemName: it.name, quantity: l.qty, unit: l.unit ?? it.baseUnit, notes: l.note ?? null })
  }
  await makePr('Samara I', S1_LOC, s1, 'Tambahan PR-202612-001 (trip 05–08/12/26) — item yang belum masuk di PR tersebut', { openTripId: S1_TRIP, requestedByEmployeeId: ARIS })
  await makePr('Samara II', S2_LOC, lines, 'Order barang Samara 2 tgl 6–8 Des — trip belum ada di ERP, di-link setelah trip dibuat', {})
  await db.$disconnect()
})().catch(e => { console.error(e); process.exit(1) })

async function makePr(label: string, loc: string, lines: any[], notes: string, extra: { openTripId?: string; requestedByEmployeeId?: string }) {
  const exists = await db.purchaseRequest.findFirst({ where: { deliveryLocationId: loc, notes }, select: { prNumber: true } })
  if (exists) { console.log(`${label} PR already created: ${exists.prNumber}`); return }
  const now = new Date()
  const prefix = `PR-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}-`
  const nums = (await db.purchaseRequest.findMany({ where: { prNumber: { startsWith: prefix } }, select: { prNumber: true } })).map(r => Number(r.prNumber.slice(prefix.length)) || 0)
  const prNumber = `${prefix}${String(Math.max(0, ...nums) + 1).padStart(3, '0')}`
  console.log(`\nNEW ${prNumber} → ${label}, purpose TRIP ${extra.openTripId ? '(open trip linked)' : '(trip not linked yet)'}, status DRAFT (Warehouse), ${lines.length} lines:`)
  for (const l of lines) console.log(`   ${l.itemName} × ${l.quantity} ${l.unit}${l.notes ? `  (${l.notes})` : ''}`)
  if (!APPLY) { console.log('DRY RUN — add --apply'); return }
  const created = await db.purchaseRequest.create({ data: {
    id: crypto.randomUUID(), prNumber, requestedById: ROY, deliveryLocationId: loc, notes,
    openTripId: extra.openTripId ?? null, requestedByEmployeeId: extra.requestedByEmployeeId ?? null,
    purpose: 'TRIP', status: 'DRAFT', approvedById: ROY, approvedAt: now, updatedAt: now,
    items: { create: lines.map(l => ({ id: crypto.randomUUID(), viaWarehouse: true, ...l })) },
  } })
  const wh = await db.user.findMany({ where: { role: { in: ['WAREHOUSE', 'ADMIN', 'SUPER_ADMIN', 'OWNER'] as never[] } }, select: { id: true } })
  await db.notification.createMany({ data: wh.filter(u => u.id !== ROY).flatMap(u => [
    { id: crypto.randomUUID(), userId: u.id, type: 'REQUEST_ORDER_SUBMITTED', title: 'Purchase request needs a stock check', body: `${prNumber} — ${lines.length} items waiting for a stock check.`, requestId: created.id },
  ]) })
  console.log(`Created ${prNumber} (${created.id}), notified ${wh.length - 1} users`)
}
