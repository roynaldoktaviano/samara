import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

import { roleMatches } from '@/lib/role-utils'
import { defaultTreatmentForType, normalizeTreatment } from '@/lib/purchasing/treatment'
import { effectiveConversionFactor } from '@/lib/purchasing/rescaleItemUnits'

const ALLOWED = ['PURCHASING', 'ADMIN', 'SUPER_ADMIN']

function parseCSV(text: string): string[][] {
  const rows: string[][] = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const fields: string[] = []
    let current = ''
    let inQuotes = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') { current += '"'; i++ }
        else inQuotes = !inQuotes
      } else if (ch === ',' && !inQuotes) {
        fields.push(current.trim())
        current = ''
      } else {
        current += ch
      }
    }
    fields.push(current.trim())
    rows.push(fields)
  }
  return rows
}

function col(headers: string[], ...names: string[]): number {
  const clean = (s: string) => s.toLowerCase().replace(/\s+/g, '').replace(/[^a-z0-9]/g, '')
  for (const name of names) {
    const idx = headers.findIndex(h => clean(h) === clean(name))
    if (idx >= 0) return idx
  }
  return -1
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)

  const formData = await req.formData()
  const file = formData.get('file') as File | null
  if (!file) return NextResponse.json({ error: 'CSV file is required' }, { status: 400 })

  const text = await file.text()
  const rows = parseCSV(text)
  if (rows.length < 2) return NextResponse.json({ error: 'CSV file is empty or invalid' }, { status: 400 })

  const headers = rows[0]
  const iSKU      = col(headers, 'SKU', 'sku')
  const iName     = col(headers, 'Nama', 'name', 'nama barang')
  // Two layouts: new (Type = Trading/Consumable/Asset, Category = Beverage/Food…, Sub-Category =
  // Champagne…) and legacy (Type = Beverage/Food…, Category = Champagne…). A Sub-Category column
  // means the new one. DB: Category → PurchaseItem.type, Sub-Category → .category, Type → .treatment.
  const iSubCat   = col(headers, 'Sub-Category', 'Sub Category', 'Subcategory', 'Sub Kategori')
  const newLayout = iSubCat >= 0
  const iTreat    = newLayout ? col(headers, 'Type', 'Tipe', 'jenis') : -1
  const iType     = newLayout ? col(headers, 'Category', 'Kategori') : col(headers, 'Tipe', 'type', 'jenis')
  const iCat      = newLayout ? iSubCat : col(headers, 'Kategori', 'category')
  const iBase     = col(headers, 'Satuan Dasar', 'baseUnit', 'satuan dasar')
  const iPurch    = col(headers, 'Satuan Beli', 'purchaseUnit', 'satuan beli')
  const iConv     = col(headers, 'Konversi', 'conversionFactor', 'konversi')
  const iCost     = col(headers, 'Harga Standar', 'standardCost', 'harga standar', 'harga')
  const iMin      = col(headers, 'Min Stok', 'minStock', 'min stok')
  const iReorder  = col(headers, 'Qty Reorder', 'reorderQty', 'reorder')
  const iStock    = col(headers, 'Stock', 'Stok', 'stock', 'stok')
  const iLoc      = col(headers, 'Location', 'Lokasi', 'location', 'lokasi')

  if (iSKU < 0 || iName < 0) {
    return NextResponse.json({ error: 'CSV header must include SKU and Name columns' }, { status: 400 })
  }

  const locations = await db.stockLocation.findMany({ where: { isActive: true }, select: { id: true, name: true } })
  const locationByName = new Map(locations.map(l => [l.name.trim().toLowerCase(), l.id]))

  const activeTypes = await db.purchaseItemTypeConfig.findMany({ where: { isActive: true }, select: { code: true, label: true, _count: { select: { categories: { where: { isActive: true } } } } } })
  // Categories without Sub-Categories (Fuel) import with an empty sub-category instead of "Other".
  const typesWithoutSub = new Set(activeTypes.filter(t => t._count.categories === 0).map(t => t.code))
  const activeTypeCodes = new Set(activeTypes.map(t => t.code))
  // Category cells may hold the code (BEVERAGE) or the label (Beverage).
  const typeCodeByLabel = new Map(activeTypes.map(t => [t.label.trim().toUpperCase(), t.code]))

  const userId = session.user.id

  // Reconciles a single item's stock at one location to match the CSV's Stock value
  // (not an increment) — safe to re-run the same file without doubling quantities.
  // Returns an error string on failure, or null on success / no-op.
  async function reconcileStock(itemId: string, locationName: string, stockQty: number, standardCost: number): Promise<string | null> {
    const locationId = locationName ? locationByName.get(locationName.toLowerCase()) : undefined
    if (!locationId) return `location "${locationName || '(blank)'}" not found`

    const existingLot = await db.stockLot.findFirst({ where: { itemId, locationId } })
    const oldQty = existingLot?.quantity ?? 0
    const variance = stockQty - oldQty

    if (existingLot) {
      await db.stockLot.update({ where: { id: existingLot.id }, data: { quantity: stockQty, updatedAt: new Date() } })
    } else if (stockQty > 0) {
      await db.stockLot.create({ data: { id: crypto.randomUUID(), itemId, locationId, quantity: stockQty, costPerUnit: standardCost, updatedAt: new Date() } })
    }

    if (variance !== 0) {
      await db.stockMovement.create({
        data: {
          id: crypto.randomUUID(), itemId,
          toLocationId: variance > 0 ? locationId : null,
          fromLocationId: variance < 0 ? locationId : null,
          quantity: Math.abs(variance),
          type: 'ADJUSTMENT', referenceType: 'ItemImport',
          notes: 'Stock reconciled from CSV import',
          createdById: userId,
        },
      })
    }
    return null
  }

  let imported = 0
  let updated = 0
  const errors: { row: number; sku: string; error: string }[] = []

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i]
    if (row.every(r => !r)) continue

    const sku  = row[iSKU]?.trim().toUpperCase()
    const name = row[iName]?.trim()

    if (!sku || !name) {
      errors.push({ row: i + 1, sku: sku || '—', error: 'SKU and Name are required' })
      continue
    }

    const typeRaw        = ((iType >= 0   ? row[iType]   : '') || '').trim().toUpperCase()
    const type           = activeTypeCodes.has(typeRaw) ? typeRaw : (typeCodeByLabel.get(typeRaw) ?? (activeTypeCodes.has('SUPPLY') ? 'SUPPLY' : 'MAINTENANCE'))
    // Type column (new layout only): Trading/Consumable/Asset; blank/unknown → the category's default.
    const treatmentCell  = normalizeTreatment(((iTreat >= 0 ? row[iTreat] : '') || '').trim().toUpperCase())
    const category       = (iCat >= 0     ? row[iCat]    : '') || (typesWithoutSub.has(type) ? '' : 'Other')
    const baseUnit       = (iBase >= 0    ? row[iBase]   : '') || 'pcs'
    const purchaseUnit   = (iPurch >= 0   ? row[iPurch]  : '') || baseUnit
    const conversionFactor = effectiveConversionFactor(baseUnit, purchaseUnit, parseFloat(iConv >= 0   ? row[iConv]   : ''))
    const standardCost     = parseFloat(iCost >= 0   ? row[iCost]   : '') || 0
    const minStock         = parseFloat(iMin >= 0    ? row[iMin]    : '') || 0
    const reorderQty       = parseFloat(iReorder >= 0 ? row[iReorder] : '') || 0
    const stockCellRaw     = iStock >= 0 ? (row[iStock] ?? '').trim() : ''
    const hasStockValue    = iStock >= 0 && stockCellRaw !== ''
    const stockQty         = hasStockValue ? (parseFloat(stockCellRaw) || 0) : 0
    const locationName     = (iLoc >= 0 ? row[iLoc] : '')?.trim() ?? ''

    try {
      const existing = await db.purchaseItem.findUnique({ where: { sku } })
      if (existing) {
        await db.purchaseItem.update({
          where: { sku },
          data: { name, type, category, baseUnit, purchaseUnit, conversionFactor, standardCost, minStock, reorderQty, ...(treatmentCell && { treatment: treatmentCell }), updatedAt: new Date() },
        })
        updated++

        if (hasStockValue) {
          const stockError = await reconcileStock(existing.id, locationName, stockQty, standardCost)
          if (stockError) errors.push({ row: i + 1, sku, error: `Item updated, but stock not reconciled — ${stockError}` })
        }
      } else {
        const item = await db.purchaseItem.create({
          data: { id: crypto.randomUUID(), sku, name, type, category, baseUnit, purchaseUnit, conversionFactor, standardCost, minStock, reorderQty, treatment: treatmentCell ?? defaultTreatmentForType(type), updatedAt: new Date() },
        })
        imported++

        if (hasStockValue) {
          const stockError = await reconcileStock(item.id, locationName, stockQty, standardCost)
          if (stockError) errors.push({ row: i + 1, sku, error: `Item created, but stock not added — ${stockError}` })
        }
      }
    } catch (e) {
      errors.push({ row: i + 1, sku, error: (e as Error).message })
    }
  }

  return NextResponse.json({ imported, updated, errors, total: imported + updated })
}
