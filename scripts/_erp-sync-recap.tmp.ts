/** One-off (29 Dec): bring the ERP in line with the gudang recap (ISO-0001 → now) + Gio's corrections.
 *  - master: SC 08 renamed to 755 ml; new item Sunlight 5 liter (no stock)
 *  - gudang: Roti White Mamasuka 500gr (TP 05) 3 → 0 (not in the warehouse)
 *  - PR lines: Sajiku (PR-009, PR-010) → Kobe Crispy; PR-012 Heineken → Bintang Pilsener (3 carton)
 *  - in trip order: correction transfers not on any PR, then each pending PR processed through the normal
 *    Warehouse flow (send what's in stock, rest backordered → restock line for Purchasing), each transfer
 *    dispatched + received at once and dated at the trip's start.
 * Dry run unless --apply. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
import crypto from 'crypto'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient({ transactionOptions: { timeout: 300_000, maxWait: 60_000 } })
const APPLY = process.argv.includes('--apply')
const ROY = 'cmpxhypio002qqqim054d47tq'
const GUDANG = '55c30fe3-7bbe-4378-9c04-d1fc91d82edb'
const S1 = 'c49fef8d-a21f-4f79-9666-0cb3e350c960', S2 = 'de4e8c93-9051-47cc-a65f-6ae82e68a1f5'
const PHOTO = 'backfill/no-photo'
const NOTE = 'Koreksi gudang 29 Des (Gio) — backfill rekap opname'
type Trip = { label: string; date: string; to: string; openTripId?: string; tripBookingId?: string }
const T: Record<string, Trip> = {
  '1-3': { label: '1–3 Des Samara I', date: '2026-12-01', to: S1, openTripId: 'cmplz59fn002ul404rlb02est' },
  '5-8': { label: '5–8 Des Samara I', date: '2026-12-05', to: S1, openTripId: 'cmplz59sp002wl404hzgrw7wr' },
  '6-8': { label: '6–8 Des Samara II', date: '2026-12-06', to: S2, openTripId: 'cmxmztklf0001oetnai6d3t3o' },
  '18-21': { label: '18–21 Des Samara I', date: '2026-12-18', to: S1, openTripId: 'cmxpifkor0001q0icsr2o7lil' },
  '19-21': { label: '19–21 Des Samara II', date: '2026-12-19', to: S2, tripBookingId: 'cmrj7vm7900foq0jkrez1wt6h' },
  '28-31': { label: '28–31 Des Samara I', date: '2026-12-28', to: S1, tripBookingId: 'cmsbnqwm6008iqpo0tnjh58g8' },
}
// Steps in trip order. 'fix' = correction transfer (not on a PR), 'pr' = process a pending PR.
const STEPS: ({ kind: 'fix'; trip: string; items: [string, number][] } | { kind: 'pr'; trip: string; pr: string })[] = [
  { kind: 'fix', trip: '1-3', items: [['HK 02', 1]] },
  { kind: 'fix', trip: '5-8', items: [['FR 10', 2], ['HK 02', 1]] },
  { kind: 'fix', trip: '6-8', items: [['FR 06', 1]] },
  { kind: 'pr', trip: '18-21', pr: 'PR-202612-007' },
  { kind: 'fix', trip: '18-21', items: [['TP 09', 1]] },
  { kind: 'pr', trip: '19-21', pr: 'PR-202612-009' },
  { kind: 'fix', trip: '19-21', items: [['HK 02', 1]] },
  { kind: 'pr', trip: '28-31', pr: 'PR-202612-010' },
  { kind: 'pr', trip: '28-31', pr: 'PR-202612-011' },
  { kind: 'pr', trip: '28-31', pr: 'PR-202612-012' },
]
const SWAPS: { pr: string; from: string; to: string; qty?: number; unit?: string; note: string }[] = [
  { pr: 'PR-202612-009', from: 'TP 10', to: 'TP 01', note: 'Sajiku kosong di gudang — diganti Kobe Crispy' },
  { pr: 'PR-202612-010', from: 'TP 10', to: 'TP 01', note: 'Sajiku kosong di gudang — diganti Kobe Crispy' },
  { pr: 'PR-202612-012', from: 'HB-01', to: 'CAN 05', qty: 3, unit: 'carton', note: 'Yang dikirim Bintang, bukan Heineken (3 dus)' },
]
const at = (d: string) => new Date(`${d}T01:00:00.000Z`) // 09:00 WITA on the trip's first day

;(async () => {
  const { toBaseQty, receiveTransferLeg } = await import('../src/lib/purchasing/transferActions')
  const { loadWarehouseRequest, processWarehouseLine, finishWarehouseCheck, freeStock, undecidedLines } = await import('../src/lib/purchasing/warehouseProcess')
  const { nextSeq } = await import('../src/lib/purchasing/docNumber')
  const bySku = async (sku: string) => db.purchaseItem.findUniqueOrThrow({ where: { sku }, select: { id: true, sku: true, name: true, baseUnit: true, purchaseUnit: true, conversionFactor: true, standardCost: true } })

  // Simulated gudang stock for the dry run (base units).
  const sim = new Map<string, number>()
  const stockOf = async (itemId: string) => {
    if (!sim.has(itemId)) sim.set(itemId, (await db.stockLot.aggregate({ where: { itemId, locationId: GUDANG }, _sum: { quantity: true } }))._sum.quantity ?? 0)
    return sim.get(itemId)!
  }

  // ── 0. master data + TP 05 ──
  const sc08 = await bySku('SC 08'); const tp05 = await bySku('TP 05')
  const tp05Lots = await db.stockLot.findMany({ where: { itemId: tp05.id, locationId: GUDANG, quantity: { not: 0 } } })
  const hasSunlight = await db.purchaseItem.findFirst({ where: { name: { contains: 'Sunlight', mode: 'insensitive' } }, select: { sku: true } })
  const hkMax = Math.max(...(await db.purchaseItem.findMany({ where: { sku: { startsWith: 'HK ' } }, select: { sku: true } })).map(i => parseInt(i.sku.slice(3)) || 0))
  const sunSku = `HK ${String(hkMax + 1).padStart(2, '0')}`
  console.log(`Master: "${sc08.name}" → "Minyak Kelapa Bali Nutra 755 ml"; ${hasSunlight ? `Sunlight exists (${hasSunlight.sku}), skip` : `new item ${sunSku} "Sunlight 5 liter" (SUPPLY/Housekeeping, stok 0)`}`)
  console.log(`TP 05 gudang lots: ${tp05Lots.map(l => l.quantity).join(', ') || 'none'} → 0`)
  if (APPLY) {
    await db.purchaseItem.update({ where: { id: sc08.id }, data: { name: 'Minyak Kelapa Bali Nutra 755 ml', updatedAt: new Date() } })
    if (!hasSunlight) await db.purchaseItem.create({ data: { id: crypto.randomUUID(), sku: sunSku, name: 'Sunlight 5 liter', type: 'SUPPLY', category: 'Housekeeping', baseUnit: 'pcs', purchaseUnit: 'pcs', conversionFactor: 1, treatment: 'CONSUMABLE', updatedAt: new Date() } })
    for (const l of tp05Lots) {
      await db.$transaction([
        db.stockLot.update({ where: { id: l.id }, data: { quantity: 0, updatedAt: new Date() } }),
        db.stockMovement.create({ data: { id: crypto.randomUUID(), itemId: tp05.id, fromLocationId: GUDANG, quantity: l.quantity, type: 'ADJUSTMENT', referenceId: l.id, referenceType: 'StockLot', notes: `${NOTE}: tidak ada di gudang`, createdById: ROY, unitCost: l.costPerUnit, totalCost: 0 } }),
      ])
    }
  }

  // ── 1. PR line swaps ──
  for (const s of SWAPS) {
    const pr = await db.purchaseRequest.findUniqueOrThrow({ where: { prNumber: s.pr }, select: { id: true } })
    const from = await bySku(s.from); const to = await bySku(s.to)
    const line = await db.purchaseRequestItem.findFirst({ where: { requestId: pr.id, itemId: from.id, convertedAt: null, warehouseDecision: null } })
    console.log(`Swap ${s.pr}: ${line ? `${line.quantity} ${line.unit} ${from.name}` : `(no open ${from.name} line)`} → ${s.qty ?? line?.quantity} ${s.unit ?? line?.unit} ${to.name}`)
    if (APPLY && line) await db.purchaseRequestItem.update({ where: { id: line.id }, data: {
      itemId: to.id, itemName: to.name, ...(s.qty != null && { quantity: s.qty }), ...(s.unit && { unit: s.unit }),
      notes: [line.notes, s.note].filter(Boolean).join(' · '),
      warehouseApprovedAt: null, warehouseApprovedById: null, warehouseReserveQty: null, warehouseFromLocationId: null,
    } })
  }

  // ── helpers: dispatch + receive + backdate one transfer ──
  const settle = async (transferId: string, date: string) => {
    const t = await db.stockTransfer.findUniqueOrThrow({ where: { id: transferId }, include: { items: true } })
    const lines = t.items.filter(i => i.requestedQty > 0)
    const cost = new Map<string, number>()
    for (const l of lines) {
      const lot = await db.stockLot.findFirst({ where: { itemId: l.itemId, locationId: GUDANG } })
      const std = l.itemId ? (await db.purchaseItem.findUnique({ where: { id: l.itemId }, select: { standardCost: true } }))?.standardCost ?? 0 : 0
      cost.set(l.id, l.unitCost || lot?.costPerUnit || std)
    }
    await db.$transaction(async tx => {
      const claimed = await tx.stockTransfer.updateMany({ where: { id: t.id, status: 'PENDING' }, data: { status: 'DISPATCHED', dispatchedById: ROY, dispatchPhotoKey: PHOTO, dispatchedAt: new Date(), updatedAt: new Date() } })
      if (!claimed.count) throw new Error(`${t.transferNumber} no longer PENDING`)
      for (const l of lines) {
        const c = cost.get(l.id)!
        const lot = await tx.stockLot.findFirst({ where: { itemId: l.itemId, locationId: GUDANG } })
        if (!lot || lot.quantity + 1e-9 < l.requestedQty) throw new Error(`${t.transferNumber}: not enough ${l.itemName} (${lot?.quantity ?? 0} < ${l.requestedQty})`)
        await tx.stockLot.update({ where: { id: lot.id }, data: { quantity: { decrement: l.requestedQty }, updatedAt: new Date() } })
        await tx.stockMovement.create({ data: { id: crypto.randomUUID(), itemId: l.itemId, fromLocationId: GUDANG, quantity: l.requestedQty, type: 'TRANSFER_OUT', referenceId: t.id, referenceType: 'StockTransfer', createdById: ROY, unitCost: c, totalCost: l.requestedQty * c } })
        await tx.stockTransferItem.update({ where: { id: l.id }, data: { dispatchedQty: l.requestedQty, unitCost: c } })
      }
    })
    const res = await receiveTransferLeg(db as never, t.id, {
      items: lines.map(l => ({ itemId: l.itemId, itemName: l.itemName, receivedQty: l.requestedQty })),
      receivePhotoKey: PHOTO, receivedByName: 'Backfill rekap gudang', receivedById: ROY, movementCreatedById: ROY,
    })
    if (!res.ok) throw new Error(`${t.transferNumber}: receive failed — ${res.error}`)
    const when = at(date)
    await db.stockTransfer.update({ where: { id: t.id }, data: { createdAt: when, dispatchedAt: when, receivedAt: when } })
    await db.stockMovement.updateMany({ where: { referenceId: t.id, referenceType: 'StockTransfer' }, data: { createdAt: when } })
    return t.transferNumber
  }

  // ── 2. steps in trip order ──
  for (const step of STEPS) {
    const trip = T[step.trip]
    if (step.kind === 'fix') {
      const items = await Promise.all(step.items.map(async ([sku, qty]) => ({ it: await bySku(sku), qty })))
      for (const { it, qty } of items) { const have = await stockOf(it.id); console.log(`  [${trip.label}] koreksi ${it.name}: −${qty} (gudang ${have} → ${have - qty})`); sim.set(it.id, have - qty) }
      if (!APPLY) continue
      const prefix = `TR-${trip.date.slice(0, 4)}${trip.date.slice(5, 7)}-`
      const seq = nextSeq((await db.stockTransfer.findMany({ where: { transferNumber: { startsWith: prefix } }, select: { transferNumber: true } })).map(r => r.transferNumber))
      const tr = await db.stockTransfer.create({ data: {
        id: crypto.randomUUID(), transferNumber: `${prefix}${String(seq).padStart(3, '0')}`, fromLocationId: GUDANG, toLocationId: trip.to,
        openTripId: trip.openTripId ?? null, tripBookingId: trip.tripBookingId ?? null, status: 'PENDING', notes: `${NOTE} · trip ${trip.label}`, updatedAt: new Date(),
        items: { create: items.map(({ it, qty }) => ({ id: crypto.randomUUID(), itemId: it.id, itemName: it.name, requestedQty: qty })) },
      } })
      console.log(`    → ${await settle(tr.id, trip.date)}`)
      continue
    }
    // PR through the normal Warehouse flow
    const pr = await db.purchaseRequest.findUniqueOrThrow({ where: { prNumber: step.pr }, select: { id: true } })
    const request = (await loadWarehouseRequest(db as never, pr.id))!
    const lines = undecidedLines(request).filter(l => l.itemId)
    console.log(`  [${trip.label}] ${step.pr}: ${lines.length} baris`)
    for (const l of lines) {
      const m = await db.purchaseItem.findUniqueOrThrow({ where: { id: l.itemId! }, select: { name: true, baseUnit: true, purchaseUnit: true, conversionFactor: true } })
      const need = toBaseQty(l.quantity, l.unit, m)
      const have = APPLY ? ((await freeStock(db as never, [{ itemId: l.itemId!, locationId: GUDANG }], { requestId: pr.id })).get(`${l.itemId}:${GUDANG}`) ?? 0) : await stockOf(l.itemId!)
      const send = Math.max(0, Math.min(need, have))
      const gio = l.warehouseApprovedAt ? ` (Gio approve: ${l.warehouseReserveQty})` : ''
      console.log(`    ${m.name}: minta ${need} ${m.baseUnit}, gudang ${have} → kirim ${send}${need - send > 1e-9 ? `, backorder ${need - send}` : ''}${gio}`)
      sim.set(l.itemId!, have - send)
      if (APPLY) await db.purchaseRequestItem.update({ where: { id: l.id }, data: { warehouseApprovedAt: new Date(), warehouseApprovedById: ROY, warehouseFromLocationId: GUDANG, warehouseReserveQty: send } })
    }
    if (!APPLY) continue
    const fresh = (await loadWarehouseRequest(db as never, pr.id))!
    for (const line of undecidedLines(fresh).filter(l => l.itemId)) {
      const r = await processWarehouseLine(db as never, fresh, line, ROY)
      if (r && 'overFree' in r) throw new Error(`${step.pr} ${line.itemName}: stock changed (free ${r.overFree})`)
    }
    const fin = await finishWarehouseCheck(db as never, pr.id, ROY)
    const trs = await db.stockTransfer.findMany({ where: { purchaseRequestId: pr.id, status: 'PENDING', fromLocationId: GUDANG }, select: { id: true } })
    for (const t of trs) console.log(`    → ${await settle(t.id, trip.date)}`)
    console.log(`    PR → ${fin?.updated.status}; restock untuk Purchasing: ${fin?.restocks.join(', ') || '-'}`)
  }
  console.log(APPLY ? '\nApplied.' : '\nDRY RUN — pass --apply to write.')
})().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => db.$disconnect())
