import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

import { roleMatches } from '@/lib/role-utils'
import { CLEARED_QUOTATION_APPROVAL_FIELDS } from '@/lib/purchasing/quotationApproval'
import { finishWarehouseCheck, loadWarehouseRequest, undecidedLines } from '@/lib/purchasing/warehouseProcess'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { LINE_EDIT_SELECT, lineEditBlockReason, resolveLineInput, settleAfterLineRemoved, type LineInput } from '@/lib/purchasing/prLineEdit'

const ALLOWED = ['PURCHASING', 'ADMIN', 'SUPER_ADMIN']

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string; itemId: string }> }) {
  const { id, itemId } = await params
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)

  const request = await db.purchaseRequest.findUnique({ where: { id }, select: { status: true } })
  if (!request) return NextResponse.json({ error: 'Request not found' }, { status: 404 })

  const existingItem = await db.purchaseRequestItem.findUnique({
    where: { id: itemId },
    select: { id: true, requestId: true, itemId: true, itemName: true, unit: true, quantity: true, estimatedCost: true, supplierId: true, quotationApprovedAt: true, convertedAt: true },
  })
  if (!existingItem || existingItem.requestId !== id) return NextResponse.json({ error: 'Item not found' }, { status: 404 })

  const body = await req.json()
  if (body.line) return changeLine(db, id, itemId, body.line as LineInput, session.user.tenantId)
  const { estimatedCost, supplierId, supplierName, exemptionReason, isStockItem, verifyRejected, verifyRejectionReason } = body

  // Price/supplier/etc are only editable once the PR has been verified (ON_PROCESS) — same
  // gate as before. The accept/reject decision below is a separate, earlier-stage action
  // (triage before/at verify), so it's handled independently of that gate.
  if ((estimatedCost !== undefined || supplierId !== undefined || exemptionReason !== undefined || isStockItem !== undefined)
      && request.status !== 'ON_PROCESS') {
    return NextResponse.json({ error: 'Items can only be edited while the request is On Process' }, { status: 409 })
  }

  // Once a quotation has been approved, price and supplier are locked to the approver's
  // decision — Purchasing can no longer overwrite them from this endpoint.
  const priceLocked = !!existingItem.quotationApprovedAt
  const finalEstimatedCost = !priceLocked && estimatedCost !== undefined ? (Number(estimatedCost) || 0) : existingItem.estimatedCost
  const finalSupplierId = !priceLocked && supplierId !== undefined ? (supplierId || null) : existingItem.supplierId

  // A previously submitted/approved/rejected decision no longer means anything once the
  // price or the chosen supplier actually changes — clear it so Convert to PO can't rely
  // on stale sign-off for a decision nobody re-approved.
  const decisionChanged = !priceLocked && (finalEstimatedCost !== existingItem.estimatedCost || finalSupplierId !== existingItem.supplierId)

  // Accept/reject this item at verify triage — allowed while DRAFT (pre-verify) or
  // ON_PROCESS (Purchasing changes their mind before converting), but never once the item
  // has actually been swept into a PO/Transfer.
  if (verifyRejected !== undefined) {
    if (!['DRAFT', 'ON_PROCESS'].includes(request.status)) {
      return NextResponse.json({ error: 'Item decisions can only change while the request is Draft or On Process' }, { status: 409 })
    }
    if (existingItem.convertedAt) {
      return NextResponse.json({ error: 'Item has already been converted — its decision can no longer change' }, { status: 409 })
    }
  }

  // Promote a still-ad-hoc custom line (no catalog itemId) into a real master catalog
  // item the moment Purchasing marks it Stock here — this Save is already the
  // review/curation step, so there's no separate "add to master" action needed. If a
  // catalog item with the same name already exists, link to it instead of duplicating;
  // its existing isStockTracked flag is left as-is (the master, once created, is the
  // source of truth — not whatever this one request line happens to pick).
  //
  // isStockItem === false no longer auto-creates anything here — Non-Stock Item
  // creation moved to the Inventory module (per-location Rooms/Categories/Items). The
  // classification flag is still saved below so Purchasing's triage view keeps working;
  // once goods are received, add the InventoryItem manually from Inventory > Items
  // (its "Link to Purchase Order" picker fills in Vendor/Purchase Date automatically).
  let promotedItemId: string | null = null
  let promotedNew = false
  let promotedSku: string | null = null
  if (isStockItem === true && !existingItem.itemId) {
    const trimmedName = existingItem.itemName.trim()
    const match = await db.purchaseItem.findFirst({ where: { name: { equals: trimmedName, mode: 'insensitive' } } })
    if (match) {
      promotedItemId = match.id
    } else {
      const prefix = 'NS-'
      const last = await db.purchaseItem.findFirst({
        where: { sku: { startsWith: prefix } },
        orderBy: { sku: 'desc' },
        select: { sku: true },
      })
      const lastNum = last ? parseInt(last.sku.slice(prefix.length), 10) || 0 : 0
      const sku = `${prefix}${String(lastNum + 1).padStart(4, '0')}`
      const unit = existingItem.unit?.trim() || 'pcs'
      const created = await db.purchaseItem.create({
        data: {
          id: crypto.randomUUID(),
          sku,
          name: trimmedName,
          type: 'SUPPLY',
          category: 'Non-Stock',
          baseUnit: unit,
          purchaseUnit: unit,
          isStockTracked: true,
          updatedAt: new Date(),
        },
      })
      promotedItemId = created.id
      promotedNew = true
      promotedSku = created.sku
    }
  }

  const item = await db.purchaseRequestItem.update({
    where: { id: itemId },
    data: {
      ...(!priceLocked && estimatedCost !== undefined && { estimatedCost: Number(estimatedCost) || 0 }),
      ...(!priceLocked && supplierId !== undefined && { supplierId: supplierId || null, supplierName: supplierName || null }),
      ...(exemptionReason !== undefined && { exemptionReason: exemptionReason?.trim() || null }),
      ...(isStockItem !== undefined && { isStockItem: !!isStockItem }),
      ...(promotedItemId && { itemId: promotedItemId }),
      ...(decisionChanged && CLEARED_QUOTATION_APPROVAL_FIELDS),
      ...(verifyRejected !== undefined && {
        verifyRejectedById: verifyRejected ? session.user.id : null,
        verifyRejectedAt: verifyRejected ? new Date() : null,
        verifyRejectionReason: verifyRejected ? (verifyRejectionReason?.trim() || null) : null,
      }),
    },
  })
  if (verifyRejected !== undefined) await settleAfterLineDecision(db, id, item, !!verifyRejected, session.user.id)
  emitTenantEvent(session.user.tenantId, 'purchasing-requests')
  return NextResponse.json({ ...item, promotedNew, promotedSku })
}

// Rejecting/un-rejecting a line can be the last thing a PR was waiting on (or put a line back
// in front of Warehouse) — move the PR on so it never sits stuck with nothing left to do.
async function settleAfterLineDecision(
  db: Awaited<ReturnType<typeof getDb>>, id: string,
  line: { viaWarehouse: boolean; warehouseDecision: string | null; convertedAt: Date | null },
  rejected: boolean, userId: string,
) {
  const request = await loadWarehouseRequest(db, id)
  if (!request) return
  const warehouseOpen = request.status === 'DRAFT' || (request.status === 'ON_PROCESS' && !request.warehouseDoneAt)

  if (!rejected) {
    // Un-rejected Warehouse line nobody has checked: Warehouse's check is open again for it.
    if (line.viaWarehouse && !line.warehouseDecision && !line.convertedAt && request.status === 'ON_PROCESS' && request.warehouseDoneAt) {
      await db.purchaseRequest.update({ where: { id }, data: { warehouseDoneAt: null, updatedAt: new Date() } })
    }
    return
  }
  // Every line rejected → nothing to finish; Purchasing rejects the PR itself.
  if (request.items.every(i => i.verifyRejectedAt)) return
  if (warehouseOpen) {
    // That was the last line Warehouse still had to Process → finish its check now.
    if (undecidedLines(request).length === 0) await finishWarehouseCheck(db, id, userId)
    return
  }
  // Warehouse done, and every remaining line is now converted or rejected → the PR is done.
  if (request.status === 'ON_PROCESS' && request.items.every(i => i.convertedAt || i.verifyRejectedAt)) {
    const now = new Date()
    await db.purchaseRequest.update({ where: { id }, data: { status: 'CONVERTED', convertedById: userId, convertedAt: now, updatedAt: now } })
  }
}

// Purchasing swaps the item on an On Process line, or changes its qty/unit. A swapped item
// is a different purchase: its supplier, price, quotations and approval no longer apply and
// are cleared. A qty-only change keeps them (approval bands are per unit price). A unit
// change clears the approval, since the approved price was per the old unit.
async function changeLine(db: Awaited<ReturnType<typeof getDb>>, requestId: string, lineId: string, input: LineInput, tenantId: string | undefined) {
  const [request, line] = await Promise.all([
    db.purchaseRequest.findUnique({ where: { id: requestId }, select: { status: true, warehouseDoneAt: true } }),
    db.purchaseRequestItem.findUnique({ where: { id: lineId }, select: LINE_EDIT_SELECT }),
  ])
  if (!request) return NextResponse.json({ error: 'Request not found' }, { status: 404 })
  if (!line || line.requestId !== requestId) return NextResponse.json({ error: 'Item not found' }, { status: 404 })
  const blocked = lineEditBlockReason(request, line)
  if (blocked) return NextResponse.json({ error: blocked }, { status: 409 })

  const next = await resolveLineInput(db, input)
  if ('error' in next) return NextResponse.json({ error: next.error }, { status: 400 })

  const swapped = next.itemId !== line.itemId || (!next.itemId && next.itemName !== line.itemName)
  // Restock lines cover what a vessel PR is still waiting for — a different item wouldn't.
  if (swapped && line.restockLocationId) {
    return NextResponse.json({ error: 'A warehouse restock line can only change its quantity, not the item' }, { status: 409 })
  }
  const unitChanged = next.unit !== line.unit

  const updated = await db.$transaction(async tx => {
    if (swapped) await tx.purchaseQuotation.deleteMany({ where: { requestItemId: lineId } })
    return tx.purchaseRequestItem.update({
      where: { id: lineId },
      data: {
        itemId: next.itemId,
        itemName: next.itemName,
        quantity: next.quantity,
        unit: next.unit,
        ...(input.notes !== undefined && { notes: input.notes?.trim() || null }),
        ...(swapped && {
          estimatedCost: 0, supplierId: null, supplierName: null,
          exemptionReason: null, selectionJustification: null, isStockItem: true,
          ...(next.itemId && { imageKeys: [] }),
        }),
        ...((swapped || unitChanged) && CLEARED_QUOTATION_APPROVAL_FIELDS),
      },
    })
  })
  await db.purchaseRequest.update({ where: { id: requestId }, data: { updatedAt: new Date() } })
  emitTenantEvent(tenantId, 'purchasing-requests')
  return NextResponse.json({ ...updated, swapped })
}

// Purchasing removes a line from an On Process PR (no longer needed / replaced by another).
export async function DELETE(_: NextRequest, { params }: { params: Promise<{ id: string; itemId: string }> }) {
  const { id, itemId } = await params
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)

  const [request, line] = await Promise.all([
    db.purchaseRequest.findUnique({ where: { id }, select: { status: true, warehouseDoneAt: true, items: { where: { verifyRejectedAt: null }, select: { id: true } } } }),
    db.purchaseRequestItem.findUnique({ where: { id: itemId }, select: LINE_EDIT_SELECT }),
  ])
  if (!request) return NextResponse.json({ error: 'Request not found' }, { status: 404 })
  if (!line || line.requestId !== id) return NextResponse.json({ error: 'Item not found' }, { status: 404 })
  const blocked = lineEditBlockReason(request, line)
  if (blocked) return NextResponse.json({ error: blocked }, { status: 409 })
  if (line.restockLocationId) {
    return NextResponse.json({ error: 'A warehouse restock line can\'t be removed — the vessel is waiting on it' }, { status: 409 })
  }
  if (request.items.length <= 1) {
    return NextResponse.json({ error: 'This is the last item on the request — reject the whole PR instead' }, { status: 409 })
  }

  await db.purchaseRequestItem.delete({ where: { id: itemId } })
  await db.purchaseRequest.update({ where: { id }, data: { updatedAt: new Date() } })
  await settleAfterLineRemoved(db, id, session.user.id)
  emitTenantEvent(session.user.tenantId, 'purchasing-requests')
  return NextResponse.json({ ok: true })
}
