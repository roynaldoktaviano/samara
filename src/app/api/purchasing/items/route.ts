import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

import { roleMatches } from '@/lib/role-utils'
import { defaultTreatmentForType } from '@/lib/purchasing/treatment'
import { effectiveConversionFactor } from '@/lib/purchasing/rescaleItemUnits'

const ALLOWED = ['PURCHASING', 'ADMIN', 'SUPER_ADMIN']
// Warehouse/Crew/Boat Captain/Cruise Director need the item catalog to build a Purchase
// Request, but item/pricing management itself (POST below) stays Purchasing-only.
const READ_ALLOWED = [...ALLOWED, 'WAREHOUSE', 'CREW', 'BOAT_CAPTAIN', 'CRUISE_DIRECTOR']

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !roleMatches(role, READ_ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  // ?lite=1 drops imageKey — many older items still hold inline base64 photos (~4 MB total),
  // and pickers like the PO form never show the thumbnail.
  const lite = req.nextUrl.searchParams.get('lite') === '1'

  const [items, lots] = await Promise.all([
    db.purchaseItem.findMany({
      orderBy: [{ type: 'asc' }, { category: 'asc' }, { name: 'asc' }],
      ...(lite && { omit: { imageKey: true } }),
      include: {
        currentLocation: { select: { id: true, name: true } },
        migratedInventoryItem: { select: { id: true, itemNumber: true } },
      },
    }),
    db.stockLot.findMany({
      where: { quantity: { gt: 0 } },
      select: { itemId: true, itemName: true, quantity: true, costPerUnit: true, location: { select: { name: true } } },
    }),
  ])

  // Aggregate total stock and weighted avg price per item — custom (non-catalog)
  // PO items have no PurchaseItem row to attach this to, so they're excluded.
  const stockMap = new Map<string, { totalQty: number; totalValue: number }>()
  // Non-stock-tracked items never carry itemId on their lots (see receiveGoods.ts —
  // deliberately kept untracked so they never pool into a location's stock balance),
  // so the only way to show "where is this currently" is matching by name instead.
  const locationsByName = new Map<string, { name: string; qty: number }[]>()
  for (const lot of lots) {
    if (lot.itemId) {
      const cur = stockMap.get(lot.itemId) ?? { totalQty: 0, totalValue: 0 }
      stockMap.set(lot.itemId, {
        totalQty: cur.totalQty + lot.quantity,
        totalValue: cur.totalValue + lot.quantity * lot.costPerUnit,
      })
    } else if (lot.itemName) {
      const key = lot.itemName.trim().toLowerCase()
      const list = locationsByName.get(key) ?? []
      const existing = list.find(l => l.name === lot.location.name)
      if (existing) existing.qty += lot.quantity
      else list.push({ name: lot.location.name, qty: lot.quantity })
      locationsByName.set(key, list)
    }
  }

  return NextResponse.json(items.map(item => {
    const agg = stockMap.get(item.id)
    const totalQty = agg?.totalQty ?? 0
    const avgPrice = totalQty > 0 ? (agg!.totalValue / totalQty) : 0
    // Received-history breakdown, used two ways: as the "where is it" guess when no one's
    // set a location yet, and (summed) as the qty shown next to a manually-set location —
    // "Change Location" says where it is now, not how many of it were ever received there.
    const historical = item.isStockTracked ? [] : (locationsByName.get(item.name.trim().toLowerCase()) ?? [])
    const historicalTotalQty = historical.reduce((s, l) => s + l.qty, 0)
    const currentLocations = item.currentLocation ? [] : historical
    return { ...item, totalQty, avgPrice, currentLocations, currentLocationQty: historicalTotalQty }
  }))
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const body = await req.json()
  const { sku, name, type, category, baseUnit, purchaseUnit, conversionFactor, standardCost, sellingPrice, valuationMethod, minStock, minStockUnit, reorderQty, treatment, imageKey, isSoldInPos, isStockTracked } = body
  if (!sku || !name || !type || !baseUnit || !purchaseUnit) {
    return NextResponse.json({ error: 'sku, name, category, baseUnit and purchaseUnit are required' }, { status: 400 })
  }
  // Non-Stock Item creation is discontinued — the new Inventory module (per-location
  // Rooms/Categories/Items + Stock Opname) replaces it. Existing isStockTracked=false
  // rows stay untouched for historical PO/receiving records; see
  // scripts/migrate-non-stock-to-inventory.ts for the one-time data migration.
  if (isStockTracked === false) {
    return NextResponse.json({ error: 'Non-Stock Item creation has moved to the Inventory module — use Inventory > Items instead.' }, { status: 400 })
  }
  const typeConfig = await db.purchaseItemTypeConfig.findUnique({ where: { code: type } })
  if (!typeConfig || !typeConfig.isActive) {
    return NextResponse.json({ error: 'Invalid type' }, { status: 400 })
  }
  // Sub-Category is required only when the Category has any (Fuel has none).
  if (!category && await db.purchaseItemCategory.count({ where: { typeCode: type, isActive: true } }) > 0) {
    return NextResponse.json({ error: 'Sub-category is required' }, { status: 400 })
  }
  const existing = await db.purchaseItem.findUnique({ where: { sku } })
  if (existing) return NextResponse.json({ error: `SKU "${sku}" is already in use` }, { status: 409 })
  const item = await db.purchaseItem.create({
    data: {
      id: crypto.randomUUID(),
      sku: sku.trim().toUpperCase(),
      name: name.trim(),
      type,
      category: category ?? '',
      baseUnit,
      purchaseUnit,
      conversionFactor: effectiveConversionFactor(baseUnit, purchaseUnit, conversionFactor),
      standardCost: Number(standardCost) || 0,
      sellingPrice: Number(sellingPrice) || 0,
      valuationMethod: valuationMethod || 'FIFO',
      minStock: Number(minStock) || 0,
      minStockUnit: minStockUnit === 'PURCHASE' ? 'PURCHASE' : 'BASE',
      treatment: ['TRADING', 'CONSUMABLE', 'ASSET'].includes(treatment) ? treatment : defaultTreatmentForType(type),
      reorderQty: Number(reorderQty) || 0,
      imageKey: imageKey || null,
      isSoldInPos: isSoldInPos !== undefined ? Boolean(isSoldInPos) : true,
      isStockTracked: isStockTracked !== undefined ? Boolean(isStockTracked) : true,
      updatedAt: new Date(),
    },
  })
  return NextResponse.json(item, { status: 201 })
}
