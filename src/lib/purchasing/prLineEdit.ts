import type { getDb } from '@/lib/get-db'

type Db = Awaited<ReturnType<typeof getDb>>

// Purchasing editing an already-verified (ON_PROCESS) PR's lines in place: swap the item,
// change qty/unit, remove a line or add one. Unlike the DRAFT edit (which recreates every
// line), each change touches one line, so supplier/quotation/approval work on the other
// lines survives.

export const LINE_EDIT_SELECT = {
  id: true, requestId: true, itemId: true, itemName: true, unit: true, quantity: true,
  convertedAt: true, verifyRejectedAt: true, viaWarehouse: true, warehouseDecision: true,
  backorderQty: true, warehouseReserveQty: true, restockLocationId: true,
  _count: { select: { reservations: true } },
} as const

type LineForEdit = {
  convertedAt: Date | null; verifyRejectedAt: Date | null; viaWarehouse: boolean
  warehouseDecision: string | null; backorderQty: number; warehouseReserveQty: number | null
  _count: { reservations: number }
}

/** Why this line can't be changed by Purchasing right now (null = it can). */
export function lineEditBlockReason(
  request: { status: string; warehouseDoneAt: Date | null },
  line: LineForEdit,
): string | null {
  if (request.status !== 'ON_PROCESS') return 'Items can only be changed while the request is On Process'
  if (line.convertedAt) return 'This item is already on a PO / Transfer — change it there instead'
  if (line.verifyRejectedAt) return 'This item was rejected — undo the reject first'
  if (line.viaWarehouse && !request.warehouseDoneAt && line.warehouseDecision !== 'PURCHASE') {
    return 'Warehouse is still checking this item'
  }
  if (line._count.reservations > 0 || (line.backorderQty ?? 0) > 0 || (line.warehouseReserveQty ?? 0) > 0) {
    return 'Part of this item is reserved from warehouse stock — ask Warehouse to release it first'
  }
  return null
}

export type LineInput = { itemId?: string | null; itemName?: string; quantity?: number; unit?: string; notes?: string }

/** Validates a line's item/qty/unit. Catalog lines take the master's name and one of its units. */
export async function resolveLineInput(db: Db, input: LineInput): Promise<
  { error: string } | { itemId: string | null; itemName: string; quantity: number; unit: string }
> {
  const quantity = Number(input.quantity)
  if (!quantity || quantity <= 0) return { error: 'Quantity must be greater than 0' }
  if (input.itemId) {
    const master = await db.purchaseItem.findUnique({
      where: { id: input.itemId },
      select: { id: true, name: true, baseUnit: true, purchaseUnit: true, isActive: true },
    })
    if (!master || !master.isActive) return { error: 'Selected item was not found in the catalog' }
    const units = [master.purchaseUnit, master.baseUnit].filter(Boolean)
    const unit = input.unit && units.includes(input.unit) ? input.unit : master.purchaseUnit || master.baseUnit || 'pcs'
    return { itemId: master.id, itemName: master.name, quantity, unit }
  }
  const itemName = input.itemName?.trim()
  if (!itemName) return { error: 'Item name is required' }
  return { itemId: null, itemName, quantity, unit: input.unit?.trim() || 'pcs' }
}

/** After a line is removed: if everything left is converted or rejected, the PR is done. */
export async function settleAfterLineRemoved(db: Db, requestId: string, userId: string) {
  const request = await db.purchaseRequest.findUnique({
    where: { id: requestId },
    select: { status: true, items: { select: { convertedAt: true, verifyRejectedAt: true } } },
  })
  if (!request || request.status !== 'ON_PROCESS') return
  const live = request.items.filter(i => !i.verifyRejectedAt)
  if (live.length > 0 && live.every(i => i.convertedAt)) {
    const now = new Date()
    await db.purchaseRequest.update({ where: { id: requestId }, data: { status: 'CONVERTED', convertedById: userId, convertedAt: now, updatedAt: now } })
  }
}
