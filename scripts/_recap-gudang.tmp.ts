/** Read-only: Gudang Labuan Bajo since ISO-0001 (Pantun) → out per trip, in, remaining stock, PRs still waiting.
 * Writes keluar/masuk/sisa/pending .json ({rows, meta}) into the folder argv[2]. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
import { readFileSync, writeFileSync } from 'fs'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient()
const MEASURE = ['ml', 'l', 'g', 'gr', 'gram', 'kg', 'liter', 'litre']
;(async () => {
  const g = await db.stockLocation.findFirstOrThrow({ where: { name: 'Gudang Labuan Bajo' }, select: { id: true } })
  const iso = await db.stockCount.findUniqueOrThrow({ where: { countNumber: 'ISO-0001' }, include: { items: true, countedBy: { select: { name: true } } } })
  const cutoff = iso.approvedAt!
  const mvs = await db.stockMovement.findMany({ where: { createdAt: { gt: cutoff }, OR: [{ fromLocationId: g.id }, { toLocationId: g.id }] }, orderBy: { createdAt: 'asc' } })
  const lots = await db.stockLot.findMany({ where: { locationId: g.id } })
  const itemIds = [...new Set([...iso.items.map(i => i.itemId), ...mvs.map(m => m.itemId), ...lots.map(l => l.itemId)].filter(Boolean) as string[])]
  const items = new Map((await db.purchaseItem.findMany({ where: { id: { in: itemIds } }, select: { id: true, sku: true, name: true, type: true, category: true, baseUnit: true, purchaseUnit: true, conversionFactor: true, standardCost: true } })).map(i => [i.id, i]))
  const unitOf = (id: string | null) => {
    const i = id ? items.get(id) : null
    const conv = i && MEASURE.includes((i.baseUnit || '').toLowerCase()) && i.conversionFactor > 1 ? i.conversionFactor : 1
    return { conv, unit: conv > 1 ? i!.purchaseUnit : (i?.baseUnit ?? '') }
  }
  const r = (n: number) => Math.round(n * 100) / 100
  const info = (id: string | null, name: string | null) => { const i = id ? items.get(id) : null; return { sku: i?.sku ?? '', name: i?.name ?? name ?? '?', category: i?.type ?? '', subCategory: i?.category ?? '' } }

  const trIds = [...new Set(mvs.filter(m => m.referenceType === 'StockTransfer' && m.referenceId).map(m => m.referenceId!))]
  const trs = new Map((await db.stockTransfer.findMany({ where: { id: { in: trIds } }, include: { toLocation: { select: { name: true } }, fromLocation: { select: { name: true } }, purchaseRequest: { select: { prNumber: true } }, purchaseOrder: { select: { poNumber: true } } } })).map(t => [t.id, t]))
  const bookingIds = [...trs.values()].map(t => t.tripBookingId).filter(Boolean) as string[]
  const otIds = [...trs.values()].map(t => t.openTripId).filter(Boolean) as string[]
  const bookings = new Map((await db.booking.findMany({ where: { id: { in: bookingIds } }, select: { id: true, bookingCode: true, startDate: true, endDate: true, yacht: { select: { name: true } } } })).map(b => [b.id, b]))
  const ots = new Map((await db.openTrip.findMany({ where: { id: { in: otIds } }, select: { id: true, title: true, startDate: true, endDate: true, yacht: { select: { name: true } } } })).map(o => [o.id, o]))
  const d = (x: Date) => x.toISOString().slice(0, 10)
  const tripOf = (t: any) => {
    if (t?.tripBookingId && bookings.get(t.tripBookingId)) { const b = bookings.get(t.tripBookingId)!; return { key: b.id, label: b.bookingCode, yacht: b.yacht?.name ?? '', start: d(b.startDate), end: d(b.endDate) } }
    if (t?.openTripId && ots.get(t.openTripId)) { const o = ots.get(t.openTripId)!; return { key: o.id, label: `Open Trip: ${o.title}`, yacht: o.yacht?.name ?? '', start: d(o.startDate), end: d(o.endDate) } }
    return { key: 'none', label: 'Tanpa trip', yacht: t?.toLocation?.name ?? '', start: '', end: '' }
  }

  const out: any[] = [], inn: any[] = []
  const flow = new Map<string, { in: number; out: number }>()
  const fkey = (m: { itemId: string | null; itemName: string | null }) => m.itemId ?? `name:${m.itemName}`
  for (const m of mvs) {
    // A transfer's arrival row also names the gudang as its source — it's the other end, not a second outflow.
    if (m.type === 'TRANSFER_IN' && m.toLocationId !== g.id) continue
    const isOut = m.fromLocationId === g.id && m.toLocationId !== g.id
    const f = flow.get(fkey(m)) ?? { in: 0, out: 0 }
    if (isOut) f.out += m.quantity; else f.in += m.quantity
    flow.set(fkey(m), f)
    const u = unitOf(m.itemId)
    const t = m.referenceType === 'StockTransfer' ? trs.get(m.referenceId!) : null
    const row = { date: d(m.createdAt), type: m.type, ref: t?.transferNumber ?? m.notes ?? m.referenceType ?? '', ...info(m.itemId, m.itemName), qty: r(m.quantity / u.conv), unit: u.unit, unitCost: r((m.unitCost ?? 0) * u.conv), value: Math.round(Math.abs(m.totalCost ?? m.quantity * (m.unitCost ?? 0))) }
    if (isOut) { const tr = tripOf(t); out.push({ ...row, trip: tr.label, tripKey: tr.key, yacht: tr.yacht, tripStart: tr.start, tripEnd: tr.end, to: t?.toLocation?.name ?? '', pr: t?.purchaseRequest?.prNumber ?? '' }) }
    else inn.push({ ...row, from: t?.fromLocation?.name ?? (m.type === 'RECEIPT' ? 'Supplier (PO)' : ''), po: t?.purchaseOrder?.poNumber ?? '' })
  }

  const stock = new Map<string, { qty: number; value: number; itemId: string | null; itemName: string | null }>()
  for (const l of lots) { const k = l.itemId ?? `name:${l.itemName}`; const s = stock.get(k) ?? { qty: 0, value: 0, itemId: l.itemId, itemName: l.itemName }; s.qty += l.quantity; s.value += l.quantity * l.costPerUnit; stock.set(k, s) }
  const opname = new Map<string, number>()
  for (const ci of iso.items) { const k = ci.itemId ?? `name:${ci.itemName}`; opname.set(k, (opname.get(k) ?? 0) + ci.countedQty) }
  const keys = new Set([...stock.keys(), ...opname.keys(), ...flow.keys()])
  const remaining: any[] = []
  for (const k of keys) {
    const s = stock.get(k); const id = k.startsWith('name:') ? null : k
    const u = unitOf(id); const f = flow.get(k) ?? { in: 0, out: 0 }; const o = opname.get(k) ?? 0; const cur = s?.qty ?? 0
    const expected = o + f.in - f.out
    if (!o && !cur && !f.in && !f.out) continue
    const it = id ? items.get(id) : null
    // Count items bought in packs (24 cans a carton, 12 bottles a box): pack size, to also show it in boxes.
    const pack = it && u.conv === 1 && it.purchaseUnit && it.purchaseUnit !== it.baseUnit && it.conversionFactor > 1 ? it.conversionFactor : null
    remaining.push({ ...info(id, s?.itemName ?? k.slice(5)), unit: u.unit, pack, packUnit: pack ? it!.purchaseUnit : null, opname: r(o / u.conv), in: r(f.in / u.conv), out: r(f.out / u.conv), current: r(cur / u.conv), diff: r((cur - expected) / u.conv), value: Math.round(s?.value ?? 0), avgCost: cur > 0 ? Math.round((s!.value / cur) * u.conv) : 0 })
  }
  remaining.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name))

  // PRs whose warehouse lines were never processed (no transfer yet) — goods not yet out of the gudang on paper.
  const prs = await db.purchaseRequest.findMany({
    where: { status: { in: ['DRAFT', 'ON_PROCESS'] }, createdAt: { gt: cutoff }, transfers: { none: {} }, items: { some: { viaWarehouse: true, warehouseDecision: null } } },
    select: { prNumber: true, notes: true, tripBookingId: true, openTripId: true, deliveryLocation: { select: { name: true } }, requestedByEmployee: { select: { fullName: true } }, items: { where: { viaWarehouse: true, warehouseDecision: null }, select: { itemId: true, itemName: true, quantity: true, unit: true } } },
    orderBy: { prNumber: 'asc' },
  })
  for (const b of await db.booking.findMany({ where: { id: { in: prs.map(p => p.tripBookingId).filter(Boolean) as string[] } }, select: { id: true, bookingCode: true, startDate: true, endDate: true, yacht: { select: { name: true } } } })) bookings.set(b.id, b)
  for (const o of await db.openTrip.findMany({ where: { id: { in: prs.map(p => p.openTripId).filter(Boolean) as string[] } }, select: { id: true, title: true, startDate: true, endDate: true, yacht: { select: { name: true } } } })) ots.set(o.id, o)
  const today = d(new Date())
  // Masters for requested items that never moved here, so their quantities convert like the rest.
  const missing = [...new Set(prs.flatMap(p => p.items.map(i => i.itemId)).filter((x): x is string => !!x && !items.has(x)))]
  for (const i of await db.purchaseItem.findMany({ where: { id: { in: missing } }, select: { id: true, sku: true, name: true, type: true, category: true, baseUnit: true, purchaseUnit: true, conversionFactor: true, standardCost: true } })) items.set(i.id, i)
  const pending = prs.flatMap(p => { const tr = tripOf({ ...p, toLocation: p.deliveryLocation }); return p.items.map(i => ({
    pr: p.prNumber, prNote: p.notes ?? '', trip: tr.label, tripKey: tr.key, yacht: tr.yacht, tripStart: tr.start, tripEnd: tr.end,
    requester: p.requestedByEmployee?.fullName ?? '', sku: i.itemId ? items.get(i.itemId)?.sku ?? '' : '', name: i.itemName, qty: i.quantity, unit: i.unit,
    // Same units as the stock table: PR qty → base (purchase unit × factor, as toBaseQty) → display unit.
    ...(() => {
      const m = i.itemId ? items.get(i.itemId) : null
      if (!m) return { dispQty: null, dispUnit: null, category: '', subCategory: '' }
      const base = i.unit === m.purchaseUnit && m.purchaseUnit !== m.baseUnit ? i.quantity * (m.conversionFactor || 1) : i.quantity
      const u = unitOf(i.itemId)
      return { dispQty: r(base / u.conv), dispUnit: u.unit, category: m.type ?? '', subCategory: m.category ?? '' }
    })(),
    status: tr.end && tr.end < today ? 'Trip sudah lewat' : 'Trip mendatang',
  })) })

  // Stock as of the opname = now − in + out since then (beverage stock came partly from imports outside the opname).
  for (const x of remaining) {
    x.stokAwal = Math.round((x.current - x.in + x.out) * 100) / 100
    x.note = x.in >= 1000 && x.unit === 'pcs' ? `Cek penerimaan: masuk ${x.in} ${x.unit}` : !x.opname ? 'Tidak ada di opname Pantun' : Math.abs(x.opname - x.stokAwal) > 0.01 ? `Opname Pantun: ${x.opname}` : ''
    delete x.diff
  }
  if (!items.size) throw new Error('no items')
  const meta = [
    { label: 'recap-gudang.ts', value: readFileSync(__filename, 'utf8'), type: 'code', lang: 'typescript' },
    { label: 'Sumber', value: `ERP Samara (DB Samara Yachting), Gudang Labuan Bajo, sejak ${iso.countNumber} oleh ${iso.countedBy?.name} disetujui ${iso.approvedAt!.toISOString()}` },
    { label: 'Dibuat', value: new Date().toISOString() },
  ]
  const dir = process.argv[2]
  const write = (name: string, rows: any[]) => writeFileSync(`${dir}/${name}.json`, JSON.stringify({ rows: rows.map((r, n) => ({ id: n + 1, ...r })), meta }))
  write('keluar', out); write('masuk', inn); write('sisa', remaining); write('pending', pending)
  console.log('out', out.length, 'in', inn.length, 'sisa', remaining.length, 'pending', pending.length, 'PRs', [...new Set(pending.map(p => p.pr))].join(' '))
  console.log('stock value', remaining.reduce((s, x) => s + x.value, 0), 'notes', remaining.filter(x => x.note.startsWith('Cek')).map(x => x.name))
  await db.$disconnect()
})()
