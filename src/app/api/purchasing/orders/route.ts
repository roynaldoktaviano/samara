import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { resolvePoLineTreatments } from '@/lib/purchasing/poLineTreatment'
import { tripBookingSelect, openTripSelect, tripOf } from '@/lib/purchasing/tripLink'
import { computePOGrandTotal, summarizePOPayments, lineDiscountData } from '@/lib/po-payment'
import { computeCurrentLegLabel } from '@/lib/purchasing/transitChain'
import { resolveWarehouseLocationId, warehouseOrderWhere } from '@/lib/purchasing/warehouseScope'
import { resolveAssignedYachtId, yachtOrderWhere } from '@/lib/purchasing/yachtScope'

import { roleMatches } from '@/lib/role-utils'
import { nextSeq } from '@/lib/purchasing/docNumber'

const ALLOWED = ['PURCHASING', 'ADMIN', 'SUPER_ADMIN', 'WAREHOUSE', 'BOAT_CAPTAIN', 'CRUISE_DIRECTOR']
const CREATE_ALLOWED = ['PURCHASING', 'ADMIN', 'SUPER_ADMIN']

async function generatePoNumber(db: Awaited<ReturnType<typeof getDb>>, orderType: 'GOODS' | 'SERVICE') {
  // SV- for services keeps their document numbers visually distinct from goods POs (PO-)
  // even though both share this table — helpful anywhere the two show up mixed together,
  // like Finance's payment/reimbursement lists.
  const prefix = `${orderType === 'SERVICE' ? 'SV' : 'PO'}-${new Date().getFullYear()}${String(new Date().getMonth() + 1).padStart(2, '0')}-`
  const seq = nextSeq((await db.purchaseOrder.findMany({ where: { poNumber: { startsWith: prefix } }, select: { poNumber: true } })).map(r => r.poNumber))
  return `${prefix}${String(seq).padStart(3, '0')}`
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  // Purchase Orders (goods) and Services share this table, distinguished by orderType — the
  // two pages each only ever ask for their own kind. Defaults to GOODS so the existing
  // Purchase Orders page (which never sends this param) keeps seeing exactly what it did before.
  const orderType: 'GOODS' | 'SERVICE' = req.nextUrl.searchParams.get('orderType') === 'SERVICE' ? 'SERVICE' : 'GOODS'
  // Warehouse never sees the full company-wide PO queue — only POs from their own PR,
  // plus whatever delivers to or transits through their specific gudang. Boat Captain/
  // Cruise Director are scoped even tighter — only POs whose final destination is their
  // own assigned yacht (see yachtScope.ts).
  const roleWhere = role === 'WAREHOUSE'
    ? warehouseOrderWhere(session.user.id, await resolveWarehouseLocationId(db, session.user.id))
    : roleMatches(role, ['BOAT_CAPTAIN', 'CRUISE_DIRECTOR'])
    ? yachtOrderWhere(await resolveAssignedYachtId(db, session.user.id))
    : undefined
  const where = { ...roleWhere, orderType }
  const orders = await db.purchaseOrder.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    // dispatchPhotoKey still holds inline base64 photos on older POs (~8 MB across the list) —
    // the list never shows it; the detail route (/orders/[id]) still returns it.
    omit: { dispatchPhotoKey: true },
    include: {
      items: { select: { id: true, itemName: true, unit: true, orderedQty: true, receivedQty: true, unitCost: true, discountType: true, discountValue: true } },
      deliveryLocation: { select: { id: true, name: true, type: true, managedBy: true, yachtId: true } },
      booking: { select: tripBookingSelect },
      openTrip: { select: openTripSelect },
      createdBy: { select: { name: true } },
      request: {
        select: {
          requestedBy: { select: { name: true } },
          requestedByEmployee: { select: { fullName: true, employeeNumber: true, department: true, location: { select: { name: true } } } },
        },
      },
      receipts: {
        orderBy: { receivedAt: 'desc' },
        take: 1,
        select: { receivedAt: true, receivedBy: { select: { name: true } } },
      },
      paymentRequests: { select: { amount: true, status: true } },
      reimbursements: { select: { amount: true, status: true } },
      transitStops: { orderBy: { sequence: 'asc' }, select: { locationId: true, sequence: true, location: { select: { id: true, name: true, type: true } } } },
      transitTransfers: {
        where: { status: { in: ['PENDING', 'DISPATCHED'] } },
        orderBy: { legSequence: 'desc' },
        take: 1,
        select: { status: true, legSequence: true, fromLocation: { select: { name: true } }, toLocation: { select: { name: true } } },
      },
    },
  })
  const results = orders.map(o => {
    const totalOrdered = o.items.reduce((s, i) => s + i.orderedQty, 0)
    const totalReceived = o.items.reduce((s, i) => s + i.receivedQty, 0)
    const fullyReceivedCount = o.items.filter(i => i.receivedQty >= i.orderedQty).length
    // A PO can be paid across multiple installments (DP + final settlement),
    // in any mix of Request Payment/Debit Paid (paymentRequests) and
    // Reimburse (reimbursements) — status reflects what's actually PAID
    // against the order's real total, not just "any record exists".
    const grandTotal = computePOGrandTotal(o)
    const { paymentStatus } = summarizePOPayments(grandTotal, o.paymentRequests, o.reimbursements)
    const currentLegLabel = computeCurrentLegLabel(o)
    return {
      ...o,
      itemCount: o.items.length,
      totalOrdered,
      totalReceived,
      fullyReceivedCount,
      items: o.items,
      lastReceivedAt: o.receipts[0]?.receivedAt ?? null,
      lastReceivedBy: o.receipts[0]?.receivedBy?.name ?? null,
      receipts: undefined,
      paymentStatus,
      paymentRequests: undefined,
      reimbursements: undefined,
      createdByName: o.createdBy?.name ?? null,
      requestedByName: o.requestedByName ?? o.request?.requestedByEmployee?.fullName ?? null,
      requestedByOffice: o.requestedByOffice ?? o.request?.requestedByEmployee?.location?.name ?? null,
      requestedByDepartment: o.requestedByDepartment ?? o.request?.requestedByEmployee?.department ?? null,
      requestedByRole: o.requestedByRole ?? null,
      booking: undefined,
      openTrip: undefined,
      trip: tripOf(o),
      request: undefined,
      createdBy: undefined,
      transitStops: o.transitStops.map(s => ({ locationId: s.locationId, sequence: s.sequence, location: s.location })),
      transitTransfers: undefined,
      currentLegLabel,
    }
  })
  // A fresh payment request/reimbursement (e.g. a "pelunasan") should surface at the top
  // regardless of the order's original createdAt — that's the actionable item Finance/
  // Purchasing needs to see first. Stable sort keeps everything else in its existing
  // createdAt-desc order within each of the two groups.
  results.sort((a, b) => (a.paymentStatus === 'PENDING' ? 0 : 1) - (b.paymentStatus === 'PENDING' ? 0 : 1))
  return NextResponse.json(results)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !roleMatches(role, CREATE_ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const body = await req.json()
  const { supplierId, supplierName, deliveryLocationId, expectedAt, notes, items, requestedByEmployeeId, extraCharges, discountType, discountValue, bookingId, openTripId, transitStops } = body
  const orderType = body.orderType === 'SERVICE' ? 'SERVICE' : 'GOODS'
  if (!supplierName) return NextResponse.json({ error: 'Supplier name is required' }, { status: 400 })
  if (!requestedByEmployeeId) return NextResponse.json({ error: 'Requested by is required' }, { status: 400 })
  if (!items || !Array.isArray(items) || items.length === 0) return NextResponse.json({ error: 'At least 1 item is required' }, { status: 400 })

  // An ASSET line on a PO to a ship must say which Inventory Room/Category it lands in —
  // receiveGoods turns it into an InventoryItem there (see src/lib/purchasing/treatment.ts).
  // Consumables / spare parts don't need one. Never applies to services.
  type OrderItemInput = {
    itemId?: string; itemName: string; orderedQty: number; unitCost?: number; unit?: string
    inventoryRoomId?: string; inventoryCategoryId?: string; treatment?: string
    discountType?: string | null; discountValue?: number
  }
  const typedItems = items as OrderItemInput[]
  const treatments = await resolvePoLineTreatments(db, typedItems)
  if (orderType !== 'SERVICE' && deliveryLocationId) {
    const deliveryLocation = await db.stockLocation.findUnique({ where: { id: deliveryLocationId }, select: { type: true } })
    if (deliveryLocation?.type === 'VESSEL') {
      const assetLines = typedItems.filter((_, i) => treatments[i] === 'ASSET')
      if (assetLines.some(it => !it.inventoryRoomId || !it.inventoryCategoryId)) {
        return NextResponse.json({ error: 'Asset items must specify a Room and Item Category' }, { status: 400 })
      }
      const roomIds = [...new Set(typedItems.map(it => it.inventoryRoomId).filter((x): x is string => !!x))]
      const categoryIds = [...new Set(typedItems.map(it => it.inventoryCategoryId).filter((x): x is string => !!x))]
      const [validRooms, validCategories] = await Promise.all([
        db.inventoryRoom.count({ where: { id: { in: roomIds }, locationId: deliveryLocationId } }),
        db.inventoryCategory.count({ where: { id: { in: categoryIds }, room: { locationId: deliveryLocationId } } }),
      ])
      if (validRooms !== roomIds.length || validCategories !== categoryIds.length) {
        return NextResponse.json({ error: 'Room/Category is not valid for this location' }, { status: 400 })
      }
    }
  }

  // Ordered list of intermediate transit stops between the supplier and deliveryLocationId
  // (the final destination) — see src/lib/purchasing/transitChain.ts for how each hop is
  // executed as an auto-chained StockTransfer.
  const cleanTransitStopIds = [...new Set(
    Array.isArray(transitStops) ? transitStops.filter((x: unknown): x is string => typeof x === 'string' && !!x) : []
  )]
  if (deliveryLocationId && cleanTransitStopIds.includes(deliveryLocationId))
    return NextResponse.json({ error: 'Transit stop cannot be the same as the Delivery Location' }, { status: 400 })
  if (cleanTransitStopIds.length > 0) {
    const validCount = await db.stockLocation.count({ where: { id: { in: cleanTransitStopIds } } })
    if (validCount !== cleanTransitStopIds.length) return NextResponse.json({ error: 'One of the transit stops is invalid' }, { status: 400 })
  }

  // Resolve supplierId by name if not provided, so order history stays linked even for raw API callers
  const cleanExtraCharges = Array.isArray(extraCharges)
    ? extraCharges
        .map((c: { label?: string; amount?: number }) => ({ label: String(c.label ?? '').trim(), amount: Number(c.amount) || 0 }))
        .filter(c => c.label || c.amount)
    : []

  const cleanDiscountType = discountType === 'PERCENT' || discountType === 'FIXED' ? discountType : null
  const cleanDiscountValue = cleanDiscountType ? Math.max(0, Number(discountValue) || 0) : 0

  let resolvedSupplierId = supplierId || null
  if (!resolvedSupplierId) {
    const matched = await db.supplier.findFirst({ where: { name: { equals: supplierName.trim(), mode: 'insensitive' } }, select: { id: true } })
    resolvedSupplierId = matched?.id ?? null
  }

  // Snapshot requester's department/office/role at creation time — stays accurate even if the
  // employee's record changes later.
  let requester: { fullName: string; department: string | null; location: { name: string } | null; role: { title: string } | null } | null = null
  if (requestedByEmployeeId) {
    requester = await db.employee.findUnique({
      where: { id: requestedByEmployeeId },
      select: { fullName: true, department: true, location: { select: { name: true } }, role: { select: { title: true } } },
    })
  }

  const [poNumber, actingUser] = await Promise.all([
    generatePoNumber(db, orderType),
    db.user.findUnique({ where: { id: session.user.id }, select: { name: true } }),
  ])
  const order = await db.purchaseOrder.create({
    data: {
      id: crypto.randomUUID(),
      poNumber,
      orderType,
      supplierId: resolvedSupplierId,
      supplierName: supplierName.trim(),
      deliveryLocationId: deliveryLocationId || null,
      bookingId: openTripId ? null : (bookingId || null),
      openTripId: openTripId || null,
      status: 'ORDERED',
      confirmedByName: actingUser?.name ?? null,
      expectedAt: expectedAt ? new Date(expectedAt) : null,
      notes: notes?.trim() || null,
      createdById: session.user.id,
      updatedAt: new Date(),
      extraCharges: cleanExtraCharges.length > 0 ? cleanExtraCharges : undefined,
      discountType: cleanDiscountType,
      discountValue: cleanDiscountValue,
      ...(requester && {
        requestedByEmployeeId,
        requestedByName: requester.fullName,
        requestedByOffice: requester.location?.name ?? null,
        requestedByDepartment: requester.department ?? null,
        requestedByRole: requester.role?.title ?? null,
      }),
      items: {
        create: typedItems.map((it, i) => ({
          id: crypto.randomUUID(),
          itemId: it.itemId || null,
          itemName: it.itemName,
          unit: it.itemId ? null : (it.unit?.trim() || null),
          orderedQty: Number(it.orderedQty),
          unitCost: Number(it.unitCost) || 0,
          ...lineDiscountData(it),
          inventoryRoomId: it.inventoryRoomId || null,
          inventoryCategoryId: it.inventoryCategoryId || null,
          treatment: treatments[i],
        })),
      },
      ...(cleanTransitStopIds.length > 0 && {
        transitStops: {
          create: cleanTransitStopIds.map((locationId, idx) => ({ id: crypto.randomUUID(), sequence: idx + 1, locationId })),
        },
      }),
    },
    include: { items: true, transitStops: true },
  })
  return NextResponse.json(order, { status: 201 })
}
