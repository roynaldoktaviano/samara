'use client'

import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useSession } from 'next-auth/react'
import { Plus, ChevronRight, X, Search, Package, Sparkles, Loader2, Trash2, Camera, Upload, MapPin, Building2, FileDown, Wallet, CheckCircle2, Banknote, Users, Pencil, AlertTriangle, Lock, Ship, FileText } from 'lucide-react'
import { FilePreview, MultiFilePicker, PhotoSourceMenu } from '@/components/ui/file-preview'
import { useFileDrop } from '@/hooks/useFileDrop'
import { Timeline, type TimelineStep } from '@/components/purchasing/Timeline'
import { PhotoLightbox } from '@/components/purchasing/PhotoLightbox'
import { buildPoTimelineSteps } from '@/lib/purchasing/poTimelineSteps'
import { currentLocationLabel } from '@/lib/purchasing/currentLocationLabel'
import { renderLocationOptions } from '@/components/purchasing/LocationOptions'
import { TripPicker, tripDates, tripShortLabel, tripLinkBody, type TripOption } from '@/components/purchasing/TripPicker'
import { roleMatches } from '@/lib/role-utils'
import { poLineTotal, poLineDiscount } from '@/lib/po-payment'
import { readUploadFile } from '@/lib/fileUpload'
import { toast } from 'sonner'
import type { ExtractedInvoice } from '@/app/api/purchasing/orders/extract-invoice/route'
import { TREATMENTS, TREATMENT_LABEL, type Treatment } from '@/lib/purchasing/treatment'
import { formatDate, formatMoney } from '@/lib/format'
import { useHidePrices } from '@/hooks/useHidePrices'
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge'


interface PaymentRequest {
  id: string; amount: number; notePhotoKeys: string[]; notes: string | null; notaDate: string | null; status: string; paymentMethod: string
  createdAt: string; requestedBy: { name: string } | null
  paidAt: string | null; paidBy: { name: string } | null; paidNotes: string | null; transferProofKeys: string[]
  rejectionReason: string | null; rejectedBy: { name: string } | null
}
interface Reimbursement {
  id: string; amount: number; notePhotoKeys: string[]; notes: string | null; notaDate: string | null; status: string
  requesterName: string; bankName: string; accountNumber: string; accountHolderName: string
  createdAt: string; requestedBy: { name: string } | null
  paidAt: string | null; paidBy: { name: string } | null; paidNotes: string | null; transferProofKeys: string[]
}
interface DeliveryLocation { id: string; name: string; type: string; managedBy: string; yachtId: string | null; parentId?: string | null }
interface OrderItem {
  id: string; itemId: string; itemName: string; orderedQty: number; unitCost: number; receivedQty?: number; unit?: string | null
  discountType?: string | null; discountValue?: number
  inventoryRoomId?: string | null; inventoryCategoryId?: string | null
  inventoryRoom?: { name: string } | null; inventoryCategory?: { name: string } | null
  treatment?: Treatment | null
  sourceInventoryItemId?: string | null
}
interface TransitStop { locationId: string; sequence: number; location: { id: string; name: string; type: string } }
interface TransitLegItem { id: string; itemId: string | null; itemName: string; requestedQty: number; dispatchedQty: number; receivedQty: number }
interface TransitLeg {
  id: string; legSequence: number | null; status: string; dispatchedAt: string | null; receivedAt: string | null
  dispatchPhotoKey: string | null; receivePhotoKey: string | null; receivedByName: string | null
  dispatchedBy: { name: string | null } | null
  fromLocation: { name: string; type: string; managedBy: string }; toLocation: { name: string; type: string; managedBy: string }
  items: TransitLegItem[]
}
interface PurchaseOrder {
  id: string; poNumber: string; supplierId: string | null; supplierName: string | null; status: string
  deliveryLocationId: string | null; deliveryLocation: DeliveryLocation | null
  itemCount: number; totalOrdered: number; totalReceived: number; fullyReceivedCount: number
  items: OrderItem[]
  notes: string | null; orderedAt: string; expectedAt: string | null; dispatchedAt: string | null
  lastReceivedAt: string | null; lastReceivedBy: string | null
  createdByName: string | null
  requestedByEmployeeId: string | null
  requestedByName: string | null; requestedByOffice: string | null; requestedByDepartment: string | null; requestedByRole: string | null
  paymentStatus: string
  bookingId: string | null
  openTripId: string | null
  trip: TripOption | null
  transitStops?: TransitStop[]
  currentLegLabel?: string | null
}
export interface SupplierOption { id: string; name: string }
interface FollowUp {
  id: string; note: string; isEscalation: boolean; escalatedToId: string | null
  escalatedTo: { name: string | null } | null; createdBy: { name: string | null }; createdAt: string
}
interface EscalationTarget { id: string; name: string | null }
export interface ReimburseAccountOption { id: string; accountHolderName: string; bankName: string; accountNumber: string }
export interface EmployeeOption { id: string; fullName: string; employeeNumber: string; department: string | null; office: string | null; role: string | null }
interface PurchaseItem { id: string; name: string; sku: string; baseUnit: string; purchaseUnit: string; conversionFactor: number; avgPrice: number; isActive: boolean; treatment?: Treatment }
interface StockLocation { id: string; name: string; type: string; managedBy: string; isActive?: boolean; parentId: string | null; yachtId?: string | null }
interface OrderDetail extends PurchaseOrder {
  restockFor?: { id: string; prNumber: string } | null
  restockTransfers?: { id: string; transferNumber: string }[]
  dispatchPhotoKey?: string | null
  dispatchedByName?: string | null
  confirmedByName?: string | null
  request?: { prNumber: string; createdAt: string; neededByDate?: string | null } | null
  cancellationReason?: string | null
  cancelledAt?: string | null
  cancelledByName?: string | null
  items: OrderItem[]
  extraCharges?: { label: string; amount: number }[] | null
  discountType?: 'PERCENT' | 'FIXED' | null
  discountValue?: number
  receipts: { id: string; grNumber: string; receivedAt: string; receiverName?: string | null; receivePhotoKey?: string | null; items: { itemName: string; receivedQty: number; condition: string; outcome?: string; batch?: string | null }[] }[]
  paymentRequests: PaymentRequest[]
  reimbursements: Reimbursement[]
  followUps: FollowUp[]
  grandTotal: number
  paidTotal: number
  requestedTotal: number
  remaining: number
  transitTransfers: TransitLeg[]
}

function POTimeline({ detail }: { detail: OrderDetail }) {
  const [viewPhoto, setViewPhoto] = useState<string | null>(null)
  const steps = buildPoTimelineSteps(detail)

  return (
    <>
      <Timeline steps={steps} sticky onViewPhoto={setViewPhoto} />
      {viewPhoto && (
        <PhotoLightbox photoKey={viewPhoto} onClose={() => setViewPhoto(null)} />
      )}
    </>
  )
}

const STATUS_LABEL: Record<string, string> = { DRAFT: 'Draft', ORDERED: 'Ordered', IN_TRANSIT: 'On Delivery', PARTIALLY_RECEIVED: 'Partially Received', RECEIVED: 'Received', CANCELLED: 'Cancelled', REJECTED: 'Payment Rejected' }
const STATUS_TONE: Record<string, StatusTone> = { DRAFT: 'neutral', ORDERED: 'info', IN_TRANSIT: 'warning', PARTIALLY_RECEIVED: 'warning', RECEIVED: 'success', CANCELLED: 'neutral', REJECTED: 'destructive' }
// Where the goods physically are right now — distinct from the static final destination.
// For routed POs mid-transit, reuses the server-computed currentLegLabel (which already
// tracks the open transit leg); for a direct (no transit stops) PO, derives it from
// status + dispatchedAt instead, since there's no per-leg data to draw from.
const PAYMENT_STATUS_LABEL: Record<string, string> = { UNPAID: 'Unpaid', PENDING: 'Waiting for Payment', PARTIALLY_PAID: 'Partially Paid', PAID: 'Paid', REJECTED: 'Rejected' }
const PAYMENT_STATUS_TONE: Record<string, StatusTone> = { UNPAID: 'neutral', PENDING: 'warning', PARTIALLY_PAID: 'warning', PAID: 'success', REJECTED: 'destructive' }
export const toDateInputValue = (s: string) => {
  const d = new Date(s)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function SupplierCombobox({ value, suppliers, onChange, onAdded }: {
  value: string; suppliers: SupplierOption[]; onChange: (name: string, id: string) => void; onAdded: (s: SupplierOption) => void
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState('')
  const q = search.trim().toLowerCase()
  const opts = q ? suppliers.filter(s => s.name.toLowerCase().includes(q)) : suppliers
  const exactMatch = suppliers.some(s => s.name.toLowerCase() === q)

  async function addNew() {
    const name = search.trim()
    if (!name || adding) return
    setAdding(true); setAddError('')
    try {
      const res = await fetch('/api/purchasing/suppliers', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      const data = await res.json()
      if (res.ok) {
        onAdded({ id: data.id, name: data.name })
        onChange(data.name, data.id)
        setOpen(false); setSearch('')
      } else {
        setAddError(data.error ?? 'Failed to add supplier')
      }
    } catch {
      setAddError('Failed to add supplier')
    } finally { setAdding(false) }
  }

  return (
    <div className="relative">
      <button type="button" onClick={() => { setOpen(o => !o); setSearch(''); setAddError('') }}
        className="w-full h-9 border rounded-md px-3 text-sm text-left flex items-center justify-between bg-card focus:outline-none focus:ring-1 focus:ring-ring transition-colors">
        <span className={value ? '' : 'text-muted-foreground'}>{value || 'Select supplier…'}</span>
        <Building2 className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute left-0 right-0 top-full mt-1 bg-popover border rounded-lg shadow-xl z-50 max-h-60 flex flex-col">
            <div className="p-2 border-b shrink-0">
              <div className="relative">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                <input autoFocus className="w-full h-8 border rounded px-2.5 pl-8 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
                  placeholder="Search or add supplier…" value={search} onChange={e => { setSearch(e.target.value); setAddError('') }} />
              </div>
              {addError && <p className="text-xs text-destructive mt-1.5">{addError}</p>}
            </div>
            <div className="overflow-y-auto">
              {opts.length === 0 && !q && (
                <p className="px-3 py-3 text-sm text-muted-foreground">No suppliers yet</p>
              )}
              {opts.map(s => (
                <button key={s.id} type="button" onClick={() => { onChange(s.name, s.id); setOpen(false); setSearch('') }}
                  className="w-full text-left px-3 py-2 text-sm hover:bg-warning/10 flex items-center gap-2 transition-colors">
                  <Building2 className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                  {s.name}
                </button>
              ))}
              {q && !exactMatch && (
                <button type="button" onClick={addNew} disabled={adding}
                  className="w-full text-left px-3 py-2.5 text-sm text-warning hover:bg-warning/10 flex items-center gap-2 border-t transition-colors disabled:opacity-50">
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  {adding ? 'Adding…' : <>Add &ldquo;{search.trim()}&rdquo; as new supplier</>}
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

// Quick-pick for a saved reimbursement bank account — selecting one fills the
// Bank Name / Account Number / Account Holder Name fields below it. Typing a
// fresh account is still just done directly in those fields (see the "Save
// this account" checkbox in the Reimburse modal) — this is purely a picker,
// not an inline multi-field add like SupplierCombobox's single `name` field.
export function ReimburseAccountCombobox({ accounts, onPick }: {
  accounts: ReimburseAccountOption[]; onPick: (a: ReimburseAccountOption) => void
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const q = search.trim().toLowerCase()
  const opts = q
    ? accounts.filter(a => a.accountHolderName.toLowerCase().includes(q) || a.bankName.toLowerCase().includes(q) || a.accountNumber.includes(q))
    : accounts

  if (accounts.length === 0) return null

  return (
    <div className="relative">
      <button type="button" onClick={() => { setOpen(o => !o); setSearch('') }}
        className="w-full h-9 border rounded-md px-3 text-sm text-left flex items-center justify-between bg-card focus:outline-none focus:ring-1 focus:ring-ring transition-colors">
        <span className="text-muted-foreground">Pick a saved account…</span>
        <Banknote className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute left-0 right-0 top-full mt-1 bg-popover border rounded-lg shadow-xl z-50 max-h-60 flex flex-col">
            <div className="p-2 border-b shrink-0">
              <div className="relative">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                <input autoFocus className="w-full h-8 border rounded px-2.5 pl-8 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
                  placeholder="Search saved accounts…" value={search} onChange={e => setSearch(e.target.value)} />
              </div>
            </div>
            <div className="overflow-y-auto">
              {opts.length === 0 && <p className="px-3 py-3 text-sm text-muted-foreground">No matches</p>}
              {opts.map(a => (
                <button key={a.id} type="button" onClick={() => { onPick(a); setOpen(false); setSearch('') }}
                  className="w-full text-left px-3 py-2 text-sm hover:bg-warning/10 transition-colors">
                  <p className="font-medium">{a.accountHolderName}</p>
                  <p className="text-xs text-muted-foreground">{a.bankName} · {a.accountNumber}</p>
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

export function EmployeeCombobox({ value, employees, onChange }: {
  value: string; employees: EmployeeOption[]; onChange: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const q = search.trim().toLowerCase()
  const opts = q ? employees.filter(e => e.fullName.toLowerCase().includes(q) || e.employeeNumber.toLowerCase().includes(q)) : employees
  const selected = employees.find(e => e.id === value)

  return (
    <div className="relative">
      <button type="button" onClick={() => { setOpen(o => !o); setSearch('') }}
        className="w-full h-9 border rounded-md px-3 text-sm text-left flex items-center justify-between bg-card focus:outline-none focus:ring-1 focus:ring-ring transition-colors">
        <span className={selected ? '' : 'text-muted-foreground'}>{selected ? selected.fullName : 'Select employee (optional)…'}</span>
        <Users className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute left-0 right-0 top-full mt-1 bg-popover border rounded-lg shadow-xl z-50 max-h-60 flex flex-col">
            <div className="p-2 border-b shrink-0">
              <div className="relative">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                <input autoFocus className="w-full h-8 border rounded px-2.5 pl-8 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
                  placeholder="Search employee…" value={search} onChange={e => setSearch(e.target.value)} />
              </div>
            </div>
            <div className="overflow-y-auto">
              {value && (
                <button type="button" onClick={() => { onChange(''); setOpen(false) }}
                  className="w-full text-left px-3 py-2 text-sm text-muted-foreground hover:bg-muted border-b transition-colors">
                  Clear selection
                </button>
              )}
              {opts.length === 0 && (
                <p className="px-3 py-3 text-sm text-muted-foreground">No employees found</p>
              )}
              {opts.map(e => (
                <button key={e.id} type="button" onClick={() => { onChange(e.id); setOpen(false); setSearch('') }}
                  className="w-full text-left px-3 py-2 text-sm hover:bg-warning/10 flex items-start gap-2 transition-colors">
                  <Users className="h-3.5 w-3.5 text-muted-foreground shrink-0 mt-0.5" />
                  <span className="min-w-0">
                    <span className="block truncate">{e.fullName}</span>
                    {(e.office || e.department) && (
                      <span className="block text-[11px] text-muted-foreground truncate">{[e.office, e.department].filter(Boolean).join(' · ')}</span>
                    )}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

type OrderLine = {
  itemId: string; itemName: string; baseUnit: string; purchaseUnit: string; itemUnit: string; orderedQty: number; unitCost: number
  search: string; open: boolean; inventoryRoomId: string; inventoryCategoryId: string
  // Custom lines only — catalog lines follow the item master (see lineTreatment).
  treatment?: Treatment
  // Set only when this line came from a Purchase Request's "Inventory" picker (see
  // RequestsPage.tsx) — not user-editable here, just carried through unchanged so
  // editing this PO doesn't silently drop the link that tells Goods Receipt to top up
  // that InventoryItem instead of creating a StockLot.
  sourceInventoryItemId?: string | null
  // Per-line discount — see poLineTotal() in src/lib/po-payment.ts. Absent = no discount.
  discountType?: 'PERCENT' | 'FIXED'; discountValue?: number
}

// Portal-based so the dropdown isn't clipped by the line-items table's
// overflow-x-auto scroll container (a plain absolute/relative pair would get cut
// off at the table's bottom edge, since setting overflow-x forces overflow-y to
// clip too per the CSS spec).
function ItemPickerCell({ idx, line, locked, purchaseItems, historicalCustomItems, inp, setLines, pickItem, pickCustomItem }: {
  idx: number; line: OrderLine; locked: boolean
  purchaseItems: PurchaseItem[]; historicalCustomItems: { name: string; unit: string }[]
  inp: string
  setLines: React.Dispatch<React.SetStateAction<OrderLine[]>>
  pickItem: (idx: number, item: PurchaseItem) => void
  pickCustomItem: (idx: number, name: string, unit?: string) => void
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null)

  useLayoutEffect(() => {
    if (!line.open || !wrapRef.current) { setPos(null); return }
    const update = () => {
      const r = wrapRef.current!.getBoundingClientRect()
      setPos({ top: r.bottom, left: r.left, width: r.width })
    }
    update()
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [line.open])

  const sugg = line.search.length >= 1
    ? purchaseItems.filter(i => i.name.toLowerCase().includes(line.search.toLowerCase()) || i.sku.toLowerCase().includes(line.search.toLowerCase())).slice(0, 8)
    : purchaseItems.slice(0, 8)
  const customSugg = (line.search.length >= 1
    ? historicalCustomItems.filter(i => i.name.toLowerCase().includes(line.search.toLowerCase()))
    : historicalCustomItems
  ).slice(0, 5)

  if (!line.open) {
    return (
      <button disabled={locked} onClick={() => setLines(l => l.map((li, i) => i !== idx ? li : { ...li, open: true, search: '' }))}
        className={`${inp} text-left flex items-center gap-2 ${!line.itemName ? 'text-muted-foreground' : ''}`}>
        {line.itemName
          ? <><Package className="h-3.5 w-3.5 text-muted-foreground shrink-0" /><span className="flex-1 truncate">{line.itemName}</span></>
          : <><Search className="h-3.5 w-3.5 shrink-0" /><span>Select item…</span></>
        }
      </button>
    )
  }

  const close = () => setLines(l => l.map((li, i) => i !== idx ? li : { ...li, open: false, search: '' }))

  return (
    <div ref={wrapRef} className="relative">
      <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
      <input autoFocus className={`${inp} pl-8`} placeholder="Search item…"
        value={line.search}
        onChange={e => setLines(l => l.map((li, i) => i !== idx ? li : { ...li, search: e.target.value }))}
        onKeyDown={e => {
          if (e.key !== 'Enter') return
          e.preventDefault()
          // Picks the top match — catalog items first, then non-stock items
          // previously used, then falls back to the typed text as a custom item.
          if (sugg[0]) pickItem(idx, sugg[0])
          else if (customSugg[0]) pickCustomItem(idx, customSugg[0].name, customSugg[0].unit)
          else if (line.search.trim()) pickCustomItem(idx, line.search)
        }}
      />
      {pos && createPortal(
        <>
          <div className="fixed inset-0 z-40" onClick={close} />
          <div className="fixed z-50 bg-popover border rounded-lg shadow-xl max-h-52 overflow-y-auto"
            style={{ top: pos.top + 2, left: pos.left, width: pos.width }}>
            {sugg.length === 0 ? (
              <p className="px-3 py-3 text-sm text-muted-foreground">No items found</p>
            ) : sugg.map(item => (
              <button key={item.id} onClick={() => pickItem(idx, item)}
                className="w-full text-left px-3 py-2.5 text-sm hover:bg-warning/10 flex items-center gap-2.5 border-b last:border-0 transition-colors">
                <Package className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                <span className="font-medium flex-1">{item.name}</span>
                <span className="text-muted-foreground text-xs font-mono">{item.sku}</span>
                <span className="text-muted-foreground text-xs">{item.baseUnit}</span>
                {item.avgPrice > 0 && <span className="text-xs text-warning font-medium">{formatMoney(item.avgPrice)}</span>}
              </button>
            ))}
            {customSugg.length > 0 && (
              <div className="border-t">
                <p className="px-3 pt-2 pb-1 text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">Previously used (non-stock)</p>
                {customSugg.map(c => (
                  <button key={c.name} onClick={() => pickCustomItem(idx, c.name, c.unit)}
                    className="w-full text-left px-3 py-2.5 text-sm hover:bg-warning/10 flex items-center gap-2.5 border-b last:border-0 transition-colors">
                    <FileText className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <span className="font-medium flex-1">{c.name}</span>
                    {c.unit && <span className="text-muted-foreground text-xs">{c.unit}</span>}
                  </button>
                ))}
              </div>
            )}
            {line.search.trim()
              && !purchaseItems.some(i => i.name.toLowerCase() === line.search.trim().toLowerCase())
              && !historicalCustomItems.some(c => c.name.toLowerCase() === line.search.trim().toLowerCase()) && (
              <button onClick={() => pickCustomItem(idx, line.search)}
                className="w-full text-left px-3 py-2.5 text-sm hover:bg-success/10 flex items-center gap-2.5 border-t transition-colors">
                <Plus className="h-3.5 w-3.5 text-success shrink-0" />
                <span className="font-medium text-success flex-1">Use &quot;{line.search.trim()}&quot;</span>
                <span className="text-xs text-success">Not in master list</span>
              </button>
            )}
          </div>
        </>,
        document.body
      )}
    </div>
  )
}


// Quick look at a PO from the list — where it's going, who asked for it, and what's in it —
// without leaving the list. "Open full detail" goes to the full detail view.
function PoPreview({ order: o, onOpen, onClose, sheet = false }: { order: PurchaseOrder; onOpen: () => void; onClose: () => void; sheet?: boolean }) {
  const hidePrices = useHidePrices()
  const total = o.items.reduce((s, i) => s + poLineTotal(i), 0)
  const stops = [...(o.transitStops ?? [])].sort((a, b) => a.sequence - b.sequence)
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex gap-3 py-1.5">
      <span className="w-24 shrink-0 text-xs text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 text-sm">{value}</span>
    </div>
  )
  return (
    <div className={`bg-card border shadow-sm flex flex-col min-h-0 ${sheet ? 'rounded-t-2xl max-h-[88vh]' : 'rounded-xl max-h-[calc(100vh-5rem)]'}`}>
      <div className="flex items-start justify-between gap-3 px-4 py-3 border-b shrink-0">
        <div className="min-w-0">
          <p className="font-mono text-sm font-semibold">{o.poNumber}</p>
          <div className="flex flex-wrap items-center gap-1.5 mt-1">
            <StatusBadge tone={STATUS_TONE[o.status]} size="sm">{o.currentLegLabel ?? STATUS_LABEL[o.status] ?? o.status}</StatusBadge>
            <StatusBadge tone={PAYMENT_STATUS_TONE[o.paymentStatus]} size="sm">{PAYMENT_STATUS_LABEL[o.paymentStatus] ?? o.paymentStatus}</StatusBadge>
          </div>
        </div>
        <button onClick={onClose} className="p-1 text-muted-foreground hover:text-foreground transition-colors shrink-0"><X className="h-4 w-4" /></button>
      </div>

      <div className="overflow-y-auto flex-1 min-h-0">
        <div className="px-4 py-2 divide-y">
          {row('Deliver to', (
            <span className="flex items-center gap-1 font-medium"><MapPin className="h-3.5 w-3.5 text-muted-foreground shrink-0" />{o.deliveryLocation?.name ?? '—'}</span>
          ))}
          {stops.length > 0 && row('Route', (
            <span className="text-xs">{[...stops.map(s => s.location.name), o.deliveryLocation?.name ?? '—'].join(' → ')}</span>
          ))}
          {row('Now at', <span className="text-xs">{currentLocationLabel(o)}</span>)}
          {row('Requested by', o.requestedByName ? (
            <span>
              <span className="font-medium">{o.requestedByName}</span>
              {(o.requestedByOffice || o.requestedByDepartment) && (
                <span className="block text-xs text-muted-foreground">{[o.requestedByOffice, o.requestedByDepartment].filter(Boolean).join(' · ')}</span>
              )}
            </span>
          ) : '—')}
          {row('Supplier', o.supplierName ?? <span className="italic text-muted-foreground">TBD</span>)}
          {o.trip && row('Trip', <span className="text-xs">{tripShortLabel(o.trip)} · {tripDates(o.trip)}</span>)}
          {row('Ordered', <span className="text-xs">{formatDate(o.orderedAt)}{o.expectedAt && <span className="text-muted-foreground"> · expected {formatDate(o.expectedAt)}</span>}</span>)}
          {row('PO by', <span className="text-xs">{o.createdByName ?? '—'}</span>)}
        </div>

        <div className="px-4 pt-3 pb-2 border-t">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mb-2">Items ({o.items.length})</p>
          {o.items.length === 0 ? <p className="text-xs text-muted-foreground">—</p> : (
            <div className="divide-y rounded-lg border">
              {o.items.map(i => {
                const received = i.receivedQty ?? 0
                return (
                  <div key={i.id} className="flex items-start gap-3 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium leading-snug">{i.itemName}</p>
                      {!hidePrices && <p className="text-[11px] text-muted-foreground">
                        {formatMoney(i.unitCost)} / {i.unit ?? 'unit'}
                        {poLineDiscount(i) > 0 && <span className="text-success"> · disc {i.discountType === 'PERCENT' ? `${i.discountValue}%` : formatMoney(poLineDiscount(i))}</span>}
                      </p>}
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-xs font-semibold tabular-nums">{i.orderedQty}{i.unit ? ` ${i.unit}` : ''}</p>
                      {received > 0 && (
                        <p className={`text-[10px] tabular-nums ${received >= i.orderedQty ? 'text-success' : 'text-warning'}`}>recv {received}/{i.orderedQty}</p>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
          {total > 0 && !hidePrices && (
            <div className="flex items-center justify-between pt-2 text-xs">
              <span className="text-muted-foreground">Items total</span>
              <span className="font-semibold tabular-nums">{formatMoney(total)}</span>
            </div>
          )}
        </div>

        {o.notes && (
          <div className="px-4 py-3 border-t">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mb-1">Notes</p>
            <p className="text-xs whitespace-pre-wrap">{o.notes}</p>
          </div>
        )}
      </div>

      <div className="p-3 border-t shrink-0">
        <button onClick={onOpen} className="w-full flex items-center justify-center gap-1.5 h-10 rounded-lg bg-primary hover:bg-primary-hover text-primary-foreground text-sm font-semibold transition-colors">
          Open full detail <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}

export default function OrdersPage({ warehouseView = false, openPoId, onOpenPoHandled, onOpenRequest, onOpenTransfer }: { warehouseView?: boolean; openPoId?: string | null; onOpenPoHandled?: () => void; onOpenRequest?: (id: string) => void; onOpenTransfer?: (id: string) => void }) {
  const { data: session } = useSession()
  const role = (session?.user as { role?: string })?.role ?? ''
  const hidePrices = useHidePrices()
  // canReceive is now computed per-order based on deliveryLocation.managedBy
  const isAdminish = ['ADMIN', 'SUPER_ADMIN'].includes(role)
  const canTransit = roleMatches(role, ['PURCHASING', 'ADMIN', 'SUPER_ADMIN'])

  const [orders, setOrders] = useState<PurchaseOrder[]>([])
  const [loading, setLoading] = useState(true)
  const [view, setView] = useState<'list' | 'create' | 'detail'>('list')
  const [detail, setDetail] = useState<OrderDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)

  // list filters
  const [filterSupplier, setFilterSupplier] = useState('')
  const [filterDestination, setFilterDestination] = useState('')
  const [filterRequestedBy, setFilterRequestedBy] = useState('')
  const [filterDate, setFilterDate] = useState('')
  const [itemSearch, setItemSearch] = useState('')
  const [statusTab, setStatusTab] = useState<string>('ALL')
  const [previewOrder, setPreviewOrder] = useState<PurchaseOrder | null>(null)
  // List is compact three-line cards on every width (with a preview panel beside it on lg+).
  const [cardPage, setCardPage] = useState(1)
  const CARD_PAGE_SIZE = 12

  // master data
  const [purchaseItems, setPurchaseItems] = useState<PurchaseItem[]>([])
  // A line's treatment on the ship: the item master's for catalog lines, the line's own pick
  // for custom ones. Only ASSET lines need a Room/Category (they become ship Inventory).
  const lineTreatment = (l: { itemId: string; treatment?: Treatment }): Treatment =>
    l.itemId ? (purchaseItems.find(p => p.id === l.itemId)?.treatment ?? 'CONSUMABLE') : (l.treatment ?? 'CONSUMABLE')
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([])
  const [locations, setLocations] = useState<StockLocation[]>([])
  const [employees, setEmployees] = useState<EmployeeOption[]>([])
  const [trips, setTrips] = useState<TripOption[]>([])

  // create form
  const [supplier, setSupplier] = useState('')
  const [supplierId, setSupplierId] = useState('')
  const [requestedByEmployeeId, setRequestedByEmployeeId] = useState('')
  const [deliveryLocationId, setDeliveryLocationId] = useState('')
  const [trip, setTrip] = useState<TripOption | null>(null)
  const [expectedAt, setExpectedAt] = useState('')
  const [notes, setNotes] = useState('')
  // Ordered intermediate stops between the supplier and deliveryLocationId (the final
  // destination) — each hop is auto-chained into a normal StockTransfer, see
  // src/lib/purchasing/transitChain.ts.
  const [transitStopIds, setTransitStopIds] = useState<string[]>([])
  const [lines, setLines] = useState<OrderLine[]>([{ itemId: '', itemName: '', baseUnit: '', purchaseUnit: '', itemUnit: '', orderedQty: 1, unitCost: 0, search: '', open: false, inventoryRoomId: '', inventoryCategoryId: '' }])
  // Inventory Room/Category pickers for a PO delivered to a ship — rooms scoped to the
  // chosen deliveryLocationId, categories batch-loaded per room once its rooms are known
  // (small counts per ship, cheaper than an on-demand fetch per line).
  const [invRooms, setInvRooms] = useState<{ id: string; name: string }[]>([])
  const [invCategoriesByRoom, setInvCategoriesByRoom] = useState<Record<string, { id: string; name: string }[]>>({})
  // Lets Enter in Qty jump straight to Unit Price without reaching for the mouse/Tab.
  const unitPriceRefs = useRef<(HTMLInputElement | null)[]>([])
  const qtyRefs = useRef<(HTMLInputElement | null)[]>([])
  const [extraCharges, setExtraCharges] = useState<{ label: string; amount: number }[]>([])
  const [discountType, setDiscountType] = useState<'PERCENT' | 'FIXED'>('PERCENT')
  const [discountValue, setDiscountValue] = useState(0)
  const [importingInvoice, setImportingInvoice] = useState(false)
  const invoiceInputRef = useRef<HTMLInputElement | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  // draft confirm form
  const [draftSupplier, setDraftSupplier] = useState('')
  const [draftSupplierEditing, setDraftSupplierEditing] = useState(false)
  const [draftExpectedAt, setDraftExpectedAt] = useState('')
  const [draftNotes, setDraftNotes] = useState('')
  const [draftSaving, setDraftSaving] = useState(false)
  const [draftError, setDraftError] = useState('')

  // transit photo modal
  const [transitModal, setTransitModal] = useState(false)
  const [transitPhoto, setTransitPhoto] = useState<string | null>(null)
  const [transitSaving, setTransitSaving] = useState(false)
  const [transitError, setTransitError] = useState('')
  const [transitPhotoMenuOpen, setTransitPhotoMenuOpen] = useState(false)
  const { isDragging: isDraggingTransitPhoto, dropProps: transitPhotoDropProps } = useFileDrop(files => { if (files[0]) handlePhotoFile(files[0]) })

  // cancel form
  const [cancelModal, setCancelModal] = useState(false)
  const [cancelReason, setCancelReason] = useState('')
  const [cancelSaving, setCancelSaving] = useState(false)
  const [cancelError, setCancelError] = useState('')

  // follow-up / escalation log (KPI 3)
  const [followUpModal, setFollowUpModal] = useState(false)
  const [followUpNote, setFollowUpNote] = useState('')
  const [followUpIsEscalation, setFollowUpIsEscalation] = useState(false)
  const [followUpEscalatedToId, setFollowUpEscalatedToId] = useState('')
  const [followUpSaving, setFollowUpSaving] = useState(false)
  const [followUpError, setFollowUpError] = useState('')
  const [escalationTargets, setEscalationTargets] = useState<EscalationTarget[]>([])

  // edit PO modal — reuses the create-form's supplier/lines/extraCharges/etc state (see renderOrderFormFields)
  const [editPOModal, setEditPOModal] = useState(false)
  const [editPOSaving, setEditPOSaving] = useState(false)
  const [editPOError, setEditPOError] = useState('')

  // request payment modal
  const [paymentModal, setPaymentModal] = useState(false)
  const [paymentEditId, setPaymentEditId] = useState<string | null>(null)
  const [paymentMode, setPaymentMode] = useState<'REQUEST' | 'DIRECT'>('REQUEST')
  const [paymentAmount, setPaymentAmount] = useState('')
  const [paymentPhotos, setPaymentPhotos] = useState<string[]>([])
  const [paymentNotes, setPaymentNotes] = useState('')
  const [paymentNotaDate, setPaymentNotaDate] = useState('')
  const [paymentSaving, setPaymentSaving] = useState(false)
  const [paymentError, setPaymentError] = useState('')
  const [paymentPhotoView, setPaymentPhotoView] = useState<string | null>(null)

  // reimburse modal
  const [reimburseModal, setReimburseModal] = useState(false)
  const [reimburseEditId, setReimburseEditId] = useState<string | null>(null)
  const [reimburseAmount, setReimburseAmount] = useState('')
  const [reimbursePhotos, setReimbursePhotos] = useState<string[]>([])
  const [reimburseNotes, setReimburseNotes] = useState('')
  const [reimburseNotaDate, setReimburseNotaDate] = useState('')
  const [reimburseRequesterName, setReimburseRequesterName] = useState('')
  const [reimburseBankName, setReimburseBankName] = useState('')
  const [reimburseAccountNumber, setReimburseAccountNumber] = useState('')
  const [reimburseAccountHolderName, setReimburseAccountHolderName] = useState('')
  const [reimburseSaving, setReimburseSaving] = useState(false)
  const [reimburseError, setReimburseError] = useState('')
  const [reimburseAccounts, setReimburseAccounts] = useState<ReimburseAccountOption[]>([])
  const [reimburseSaveAccount, setReimburseSaveAccount] = useState(false)

  // receive form
  const [receiveModal, setReceiveModal] = useState(false)
  const [receiveLocation, setReceiveLocation] = useState('')
  const [receiveNotes, setReceiveNotes] = useState('')
  const [receiverName, setReceiverName] = useState('')
  const [receiveLines, setReceiveLines] = useState<{ poItemId: string; itemId: string | null; itemName: string; orderedQty: number; receivedQty: number; unitCost: number; outcome: string; batch: string; expiryDate: string; unit?: string | null }[]>([])
  const [receivePhoto, setReceivePhoto] = useState<string | null>(null)
  const [receivePhotoMenuOpen, setReceivePhotoMenuOpen] = useState(false)
  const { isDragging: isDraggingReceivePhoto, dropProps: receivePhotoDropProps } = useFileDrop(files => { if (files[0]) handleReceivePhotoFile(files[0]) })
  const [receiveSaving, setReceiveSaving] = useState(false)
  const [receiveError, setReceiveError] = useState('')

  // no-login crew "receive goods" link
  const [receiveLinkModal, setReceiveLinkModal] = useState(false)
  const [receiveLink, setReceiveLink] = useState('')
  const [receiveLinkLoading, setReceiveLinkLoading] = useState(false)
  const [receiveLinkError, setReceiveLinkError] = useState('')
  const [receiveLinkCopied, setReceiveLinkCopied] = useState(false)

  // Transit leg dispatch/receive — acts on the auto-chained StockTransfer for the PO's
  // current route hop directly from this page (data still lives in StockTransfer, see
  // src/lib/purchasing/transitChain.ts), so the PO creator/receiver never has to leave
  // the PO to move goods through the rest of the route.
  const [legActionModal, setLegActionModal] = useState<{ leg: TransitLeg; action: 'dispatch' | 'receive' } | null>(null)
  const [legPhoto, setLegPhoto] = useState<string | null>(null)
  const [legPhotoMenuOpen, setLegPhotoMenuOpen] = useState(false)
  const { isDragging: isDraggingLegPhoto, dropProps: legPhotoDropProps } = useFileDrop(files => { if (files[0]) handleLegPhotoFile(files[0]) })
  const [legReceiverName, setLegReceiverName] = useState('')
  const [legSaving, setLegSaving] = useState(false)
  const [legError, setLegError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    // Each source fills in on its own — the PO list no longer waits on the six lookup lists,
    // and one failed request can't leave the skeleton spinning forever.
    const get = (url: string, apply: (data: any) => void) =>
      fetch(url).then(async r => { if (r.ok) apply(await r.json()) }).catch(err => console.error(url, err))
    const ordersDone = get('/api/purchasing/orders', setOrders).finally(() => setLoading(false))
    await Promise.all([
      ordersDone,
      get('/api/purchasing/items?lite=1', d => setPurchaseItems(d.filter((i: PurchaseItem) => i.isActive))),
      get('/api/purchasing/suppliers', d => setSuppliers(d.filter((s: { isActive?: boolean }) => s.isActive !== false))),
      get('/api/purchasing/locations', d => setLocations(d.filter((l: StockLocation) => l.isActive !== false))),
      get('/api/purchasing/employees', setEmployees),
      get('/api/purchasing/reimburse-accounts', setReimburseAccounts),
      get('/api/purchasing/trips', setTrips),
    ])
  }, [])

  useEffect(() => { load() }, [load])

  // Delivery Location -> Inventory Rooms (+ every room's Categories, batch-loaded) — only
  // meaningful for a ship destination; a PO to a warehouse/site has nothing to fetch.
  useEffect(() => {
    const loc = locations.find(l => l.id === deliveryLocationId)
    if (loc?.type !== 'VESSEL') { setInvRooms([]); setInvCategoriesByRoom({}); return }
    let cancelled = false
    fetch(`/api/inventory/rooms?locationId=${deliveryLocationId}`).then(r => r.json()).then(async (rooms: { id: string; name: string }[]) => {
      if (cancelled) return
      setInvRooms(rooms)
      const entries = await Promise.all(rooms.map(async r =>
        [r.id, await fetch(`/api/inventory/categories?roomId=${r.id}`).then(rr => rr.json())] as const
      ))
      if (!cancelled) setInvCategoriesByRoom(Object.fromEntries(entries))
    })
    return () => { cancelled = true }
  }, [deliveryLocationId, locations])

  // Deep-link from Item by Location's "click PO number" — open straight into
  // that PO's detail, then report back so the same id doesn't re-trigger.
  useEffect(() => {
    if (!openPoId) return
    openDetail({ id: openPoId } as PurchaseOrder)
    onOpenPoHandled?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openPoId])

  async function openDetail(o: PurchaseOrder) {
    setView('detail'); setDetailLoading(true)
    const res = await fetch(`/api/purchasing/orders/${o.id}`)
    if (res.ok) {
      const d = await res.json()
      setDetail(d)
      if (d.status === 'DRAFT') {
        setDraftSupplier(d.supplierName ?? '')
        setDraftNotes(d.notes ?? '')
        setDraftSupplierEditing(false)
        setDeliveryLocationId(d.deliveryLocationId ?? '')
        setTransitStopIds(d.transitStops?.map((s: TransitStop) => s.locationId) ?? [])
        // Default to the PR's "needed by" date — Purchasing can still change it before confirming.
        const fallbackNeeded = d.request?.neededByDate ? d.request.neededByDate.split('T')[0] : ''
        setDraftExpectedAt(d.expectedAt ? d.expectedAt.split('T')[0] : fallbackNeeded)
      }
    }
    setDetailLoading(false)
  }

  // open: true so the new row's item search box (which is `autoFocus`) grabs focus right
  // away — lets you keep typing the next item without reaching for the mouse.
  function addLine() { setLines(l => [...l, { itemId: '', itemName: '', baseUnit: '', purchaseUnit: '', itemUnit: '', orderedQty: 1, unitCost: 0, search: '', open: true, inventoryRoomId: '', inventoryCategoryId: '' }]) }
  // "Import from invoice" — Claude reads a supplier invoice/quotation (photo or PDF) and
  // returns lines already mapped to catalog items where it's confident (see
  // /api/purchasing/orders/extract-invoice). Rows land in the form for review; nothing saves.
  async function importInvoice(file: File) {
    setImportingInvoice(true)
    try {
      // Bigger/sharper than the usual photo upload — small print on invoices needs it.
      const dataUrl = await readUploadFile(file, 2400, 0.9)
      const res = await fetch('/api/purchasing/orders/extract-invoice', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file: dataUrl }),
      })
      const data = await res.json() as ExtractedInvoice & { error?: string }
      if (!res.ok) { toast.error(data.error ?? 'Could not import the invoice'); return }
      if (data.lines.length === 0) { toast.error('No item lines found in this file'); return }

      const imported: OrderLine[] = data.lines.map(l => {
        const item = l.catalogItemId ? purchaseItems.find(p => p.id === l.catalogItemId) : undefined
        const disc = l.discountType !== 'NONE' && l.discountValue > 0 ? { discountType: l.discountType, discountValue: l.discountValue } : {}
        const base = { orderedQty: l.quantity, unitCost: l.unitPrice, search: '', open: false, inventoryRoomId: '', inventoryCategoryId: '', ...disc }
        return item
          ? { ...base, itemId: item.id, itemName: item.name, baseUnit: item.baseUnit, purchaseUnit: item.purchaseUnit, itemUnit: l.catalogUnit === 'BASE' ? item.baseUnit : item.purchaseUnit }
          : { ...base, itemId: '', itemName: l.description.trim(), baseUnit: '', purchaseUnit: '', itemUnit: l.unit ?? '' }
      })
      // Keep rows already filled in; drop the blank starter row(s).
      setLines(prev => [...prev.filter(p => p.itemName.trim()), ...imported])

      if (!supplier.trim() && data.supplierName) {
        const name = data.supplierName.trim().toLowerCase()
        const known = suppliers.find(s => s.name.toLowerCase() === name)
          ?? suppliers.find(s => s.name.toLowerCase().includes(name) || name.includes(s.name.toLowerCase()))
        if (known) { setSupplier(known.name); setSupplierId(known.id) }
        else { setSupplier(data.supplierName.trim()); setSupplierId('') }
      }
      const charges = data.extraCharges.filter(c => c.amount > 0 && c.label.trim())
      if (charges.length) setExtraCharges(c => [...c, ...charges])
      if (data.invoiceDiscountAmount && data.invoiceDiscountAmount > 0 && !discountValue) {
        setDiscountType('FIXED'); setDiscountValue(data.invoiceDiscountAmount)
      }
      if (data.invoiceNumber && !notes.includes(data.invoiceNumber)) {
        setNotes(n => [n.trim(), `Invoice/Quotation: ${data.invoiceNumber}`].filter(Boolean).join('\n'))
      }

      const matched = imported.filter(l => l.itemId).length
      toast.success(`${imported.length} line${imported.length > 1 ? 's' : ''} imported — ${matched} matched to catalog${imported.length - matched ? `, ${imported.length - matched} as custom item` : ''}. Please review qty & prices.`)
    } catch {
      toast.error('Could not import the invoice')
    } finally {
      setImportingInvoice(false)
      if (invoiceInputRef.current) invoiceInputRef.current.value = ''
    }
  }
  function removeLine(i: number) { setLines(l => l.filter((_, idx) => idx !== i)) }
  function addCharge() { setExtraCharges(c => [...c, { label: '', amount: 0 }]) }
  function removeCharge(i: number) { setExtraCharges(c => c.filter((_, idx) => idx !== i)) }
  function updateCharge(i: number, patch: Partial<{ label: string; amount: number }>) {
    setExtraCharges(c => c.map((charge, idx) => idx !== i ? charge : { ...charge, ...patch }))
  }
  // Item picked (click or Enter) → Qty is the natural next field, so jump focus there for
  // uninterrupted keyboard entry. Deferred a tick since the Qty input for this row doesn't
  // exist yet in the DOM until the setLines() above re-renders.
  function focusQtyNextTick(idx: number) {
    setTimeout(() => qtyRefs.current[idx]?.focus(), 0)
  }
  function pickItem(idx: number, item: PurchaseItem) {
    setLines(l => l.map((line, i) => i !== idx ? line : {
      ...line,
      itemId: item.id, itemName: item.name,
      baseUnit: item.baseUnit, purchaseUnit: item.purchaseUnit,
      itemUnit: item.purchaseUnit, // default to purchase unit
      unitCost: item.avgPrice > 0 ? item.avgPrice : line.unitCost,
      search: '', open: false,
    }))
    focusQtyNextTick(idx)
  }
  function pickCustomItem(idx: number, name: string, unit = '') {
    setLines(l => l.map((line, i) => i !== idx ? line : {
      ...line,
      itemId: '', itemName: name.trim(),
      baseUnit: '', purchaseUnit: '', itemUnit: unit,
      search: '', open: false,
    }))
    focusQtyNextTick(idx)
  }

  // Create and Edit share the same supplier/lines/extraCharges/etc state (see
  // renderOrderFormFields) — this clears it back to a blank slate, needed before
  // opening Create so leftover data from a cancelled Edit session doesn't leak in.
  function resetOrderForm() {
    setSupplier(''); setSupplierId(''); setRequestedByEmployeeId(''); setDeliveryLocationId(''); setTrip(null); setExpectedAt(''); setNotes('')
    setLines([{ itemId: '', itemName: '', baseUnit: '', purchaseUnit: '', itemUnit: '', orderedQty: 1, unitCost: 0, search: '', open: false, inventoryRoomId: '', inventoryCategoryId: '' }])
    setExtraCharges([])
    setDiscountType('PERCENT'); setDiscountValue(0)
    setTransitStopIds([])
  }

  // A PO delivered to a ship must say, per line, which Inventory Room/Category it's
  // destined for — see the matching server-side check in POST/PATCH /api/purchasing/orders.
  const isVesselDelivery = locations.find(l => l.id === deliveryLocationId)?.type === 'VESSEL'

  async function submit() {
    setSaving(true); setSaveError('')
    if (!supplier.trim()) { setSaveError('Supplier name is required'); setSaving(false); return }
    if (!requestedByEmployeeId) { setSaveError('Requested By is required'); setSaving(false); return }
    if (isVesselDelivery && lines.some(l => lineTreatment(l) === 'ASSET' && (!l.inventoryRoomId || !l.inventoryCategoryId))) {
      setSaveError('Assets need a Room and Category (where they go in the ship Inventory)'); setSaving(false); return
    }
    const res = await fetch('/api/purchasing/orders', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        supplierId: supplierId || undefined, supplierName: supplier, deliveryLocationId: deliveryLocationId || undefined, ...tripLinkBody(trip, 'bookingId'), expectedAt: expectedAt || undefined, notes,
        requestedByEmployeeId: requestedByEmployeeId || undefined,
        items: lines.map(l => ({
          itemId: l.itemId || undefined, itemName: l.itemName, orderedQty: l.orderedQty, unitCost: l.unitCost, unit: l.itemId ? undefined : (l.itemUnit || undefined),
          discountType: l.discountValue ? (l.discountType ?? 'PERCENT') : null, discountValue: l.discountValue || 0,
          inventoryRoomId: l.inventoryRoomId || undefined, inventoryCategoryId: l.inventoryCategoryId || undefined,
          treatment: l.itemId ? undefined : (l.treatment ?? 'CONSUMABLE'),
        })),
        extraCharges: extraCharges.filter(c => c.label.trim() || c.amount),
        discountType: discountValue > 0 ? discountType : undefined,
        discountValue: discountValue > 0 ? discountValue : undefined,
        transitStops: transitStopIds,
      }),
    })
    const data = await res.json()
    if (!res.ok) { setSaveError(data.error ?? 'An error occurred'); setSaving(false); return }
    setSaving(false); setView('list')
    resetOrderForm()
    load()
  }

  async function openReceive() {
    if (!detail) return
    setReceiveLines(detail.items.map(i => ({
      poItemId: i.id, itemId: i.itemId, itemName: i.itemName,
      orderedQty: i.orderedQty, receivedQty: i.orderedQty - (i.receivedQty ?? 0),
      unitCost: i.unitCost, outcome: 'ACCEPTED', batch: '', expiryDate: '', unit: i.unit,
    })))
    setReceivePhoto(null)
    setReceiverName((session?.user as { name?: string })?.name ?? '')
    setReceiveError(''); setReceiveModal(true)
    const lRes = await fetch('/api/purchasing/locations')
    if (lRes.ok) {
      const all = await lRes.json()
      const active = all.filter((l: StockLocation) => l.isActive !== false)
      setLocations(active)
      // Goods from the supplier can only land at the first transit stop when the PO has a
      // route — the API enforces this server-side too (src/lib/purchasing/transitChain.ts).
      const firstStopId = detail.transitStops?.[0]?.locationId
      setReceiveLocation(firstStopId ?? detail.deliveryLocationId ?? active[0]?.id ?? '')
    }
  }

  async function openReceiveLink() {
    if (!detail) return
    setReceiveLink(''); setReceiveLinkError(''); setReceiveLinkCopied(false); setReceiveLinkLoading(true); setReceiveLinkModal(true)
    const res = await fetch(`/api/purchasing/orders/${detail.id}/receive-link`, { method: 'POST' })
    const data = await res.json()
    setReceiveLinkLoading(false)
    if (!res.ok) { setReceiveLinkError(data.error ?? 'Failed to create link'); return }
    setReceiveLink(data.link)
  }

  async function handleReceivePhotoFile(file: File) {
    const canvas = document.createElement('canvas')
    const img = new window.Image()
    img.onload = () => {
      const MAX = 1200
      const scale = Math.min(1, MAX / Math.max(img.width, img.height))
      canvas.width = img.width * scale; canvas.height = img.height * scale
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
      setReceivePhoto(canvas.toDataURL('image/jpeg', 0.75))
    }
    img.src = URL.createObjectURL(file)
  }

  async function submitReceive() {
    if (!detail) return
    setReceiveSaving(true); setReceiveError('')
    if (!receiveLocation) { setReceiveError('PO delivery location not found'); setReceiveSaving(false); return }
    if (!receivePhoto) { setReceiveError('Proof photo of received items is required'); setReceiveSaving(false); return }
    const validLines = receiveLines.filter(l => l.receivedQty > 0)
    if (!validLines.length) { setReceiveError('Enter the quantity received'); setReceiveSaving(false); return }
    const res = await fetch('/api/purchasing/receipts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: detail.id, locationId: receiveLocation, notes: receiveNotes, receivePhotoKey: receivePhoto, receiverName: receiverName.trim() || undefined, items: validLines }),
    })
    const data = await res.json()
    if (!res.ok) { setReceiveError(data.error ?? 'Failed to save'); setReceiveSaving(false); return }
    setReceiveSaving(false); setReceiveModal(false)
    openDetail(detail)
    load()
  }

  // ── List ──
  // The actual scoping (own PR's POs, or POs touching this warehouse user's specific
  // gudang) already happened server-side (GET /api/purchasing/orders) — orders here is
  // never the full company-wide queue for a WAREHOUSE session. This just hides
  // not-yet-actionable statuses (DRAFT/CANCELLED) from the warehouse view.
  const WAREHOUSE_STATUSES = ['ORDERED', 'IN_TRANSIT', 'PARTIALLY_RECEIVED', 'RECEIVED']
  const scopedOrders = warehouseView
    ? orders.filter(o => WAREHOUSE_STATUSES.includes(o.status))
    : orders
  const supplierOptions = Array.from(new Set(scopedOrders.map(o => o.supplierName).filter((n): n is string => !!n))).sort()
  const destinationOptions = Array.from(new Set(scopedOrders.map(o => o.deliveryLocation?.name).filter((n): n is string => !!n))).sort()
  const requestedByOptions = Array.from(new Set(scopedOrders.map(o => o.requestedByName).filter((n): n is string => !!n))).sort()
  const hasActiveFilters = !!(filterSupplier || filterDestination || filterRequestedBy || filterDate || itemSearch.trim())
  const preStatusOrders = scopedOrders.filter(o => {
    if (filterSupplier && o.supplierName !== filterSupplier) return false
    if (filterDestination && o.deliveryLocation?.name !== filterDestination) return false
    if (filterRequestedBy && o.requestedByName !== filterRequestedBy) return false
    if (filterDate && toDateInputValue(o.orderedAt) !== filterDate) return false
    if (itemSearch.trim()) {
      const q = itemSearch.trim().toLowerCase()
      if (!o.items.some(i => i.itemName.toLowerCase().includes(q))) return false
    }
    return true
  })
  // Warehouse view already scopes out DRAFT/CANCELLED entirely (see WAREHOUSE_STATUSES
  // above), so those tabs would always read 0 there — leave them out rather than clutter.
  const STATUS_TAB_ORDER = warehouseView
    ? ['ORDERED', 'IN_TRANSIT', 'PARTIALLY_RECEIVED', 'RECEIVED']
    : ['DRAFT', 'ORDERED', 'IN_TRANSIT', 'PARTIALLY_RECEIVED', 'RECEIVED', 'REJECTED', 'CANCELLED']
  const statusTabs = [
    { key: 'ALL', label: 'All', count: preStatusOrders.length },
    ...STATUS_TAB_ORDER.map(s => ({ key: s, label: STATUS_LABEL[s], count: preStatusOrders.filter(o => o.status === s).length })),
  ]
  const visibleOrders = statusTab === 'ALL' ? preStatusOrders : preStatusOrders.filter(o => o.status === statusTab)

  // Read the previewed PO back from the latest list so it doesn't go stale after a reload.
  const preview = previewOrder ? orders.find(x => x.id === previewOrder.id) ?? previewOrder : null
  const cardTotalPages = Math.max(1, Math.ceil(visibleOrders.length / CARD_PAGE_SIZE))
  const cardCurrentPage = Math.min(cardPage, cardTotalPages)
  const cardPageOrders = visibleOrders.slice((cardCurrentPage - 1) * CARD_PAGE_SIZE, cardCurrentPage * CARD_PAGE_SIZE)

  if (view === 'list') return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">{visibleOrders.length} purchase order</p>
        {!warehouseView && (
          <button onClick={() => { resetOrderForm(); setView('create') }} className="flex items-center gap-2 bg-primary hover:bg-primary-hover text-primary-foreground text-sm font-medium px-4 py-2 rounded-md transition-colors">
            <Plus className="h-4 w-4" /> Create PO
          </button>
        )}
      </div>
      <div className="flex items-center gap-1 overflow-x-auto border-b">
        {statusTabs.map(t => (
          <button
            key={t.key}
            onClick={() => { setStatusTab(t.key); setCardPage(1) }}
            className={`shrink-0 px-3 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${statusTab === t.key ? 'border-primary text-primary-strong' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          >
            {t.label} <span className="text-xs">({t.count})</span>
          </button>
        ))}
      </div>
      {/* 4-up grid so the filter row stays compact — 2-up on narrow/mobile widths.
          Search gets its own full-width row above, since it's typed into (not picked
          from a fixed list) and reads oddly squeezed next to the dropdowns. */}
      <div className="space-y-2.5 rounded-lg border bg-muted/20 px-3 py-2.5">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          <input
            className="h-9 w-full border rounded-md pl-9 pr-3 text-sm bg-background focus:outline-none focus:ring-1 focus:ring-ring transition-colors"
            placeholder="Search item…"
            value={itemSearch}
            onChange={e => { setItemSearch(e.target.value); setCardPage(1) }}
          />
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <select className="h-9 w-full border rounded-md px-2.5 text-sm bg-background focus:outline-none focus:ring-1 focus:ring-ring transition-colors" value={filterSupplier} onChange={e => { setFilterSupplier(e.target.value); setCardPage(1) }}>
          <option value="">All suppliers</option>
          {supplierOptions.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <select className="h-9 w-full border rounded-md px-2.5 text-sm bg-background focus:outline-none focus:ring-1 focus:ring-ring transition-colors" value={filterDestination} onChange={e => { setFilterDestination(e.target.value); setCardPage(1) }}>
          <option value="">All destinations</option>
          {destinationOptions.map(d => <option key={d} value={d}>{d}</option>)}
        </select>
        <select className="h-9 w-full border rounded-md px-2.5 text-sm bg-background focus:outline-none focus:ring-1 focus:ring-ring transition-colors" value={filterRequestedBy} onChange={e => { setFilterRequestedBy(e.target.value); setCardPage(1) }}>
          <option value="">All requesters</option>
          {requestedByOptions.map(r => <option key={r} value={r}>{r}</option>)}
        </select>
        <input type="date" className="h-9 w-full border rounded-md px-2.5 text-sm bg-background focus:outline-none focus:ring-1 focus:ring-ring transition-colors" value={filterDate} onChange={e => { setFilterDate(e.target.value); setCardPage(1) }} />
        {hasActiveFilters && (
          <button
            onClick={() => { setFilterSupplier(''); setFilterDestination(''); setFilterRequestedBy(''); setFilterDate(''); setItemSearch(''); setCardPage(1) }}
            className="col-span-2 sm:col-span-3 text-right text-xs text-muted-foreground hover:text-foreground underline underline-offset-2 transition-colors"
          >
            Clear filters
          </button>
        )}
        </div>
      </div>
      {/* List + preview — on lg+ the preview sits beside a narrower list; below lg it
          opens as a bottom sheet. Full detail is one click away from the preview. */}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_420px] gap-4 items-start">
        <div className="space-y-2 min-w-0">
          {loading ? (
            [...Array(5)].map((_, i) => (
              <div key={i} className="rounded-lg border p-3 space-y-2 animate-pulse">
                <div className="h-3.5 w-32 rounded bg-muted" />
                <div className="h-3.5 w-48 rounded bg-muted" />
              </div>
            ))
          ) : visibleOrders.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground text-sm border rounded-lg">
              {hasActiveFilters ? 'No matching purchase orders.' : warehouseView ? 'No POs to process.' : 'No POs yet.'}
            </div>
          ) : cardPageOrders.map(o => {
            const selected = preview?.id === o.id
            return (
              <button
                key={o.id}
                onClick={() => setPreviewOrder(selected ? null : o)}
                onDoubleClick={() => openDetail(o)}
                className={`w-full text-left rounded-lg border bg-card p-3 space-y-1.5 transition-colors ${selected ? 'border-warning ring-1 ring-warning bg-warning/5' : 'hover:bg-muted/30 active:bg-muted/50'}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold">{o.poNumber}</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <StatusBadge tone={STATUS_TONE[o.status]} size="sm">{o.currentLegLabel ?? STATUS_LABEL[o.status] ?? o.status}</StatusBadge>
                    <span className="text-xs text-muted-foreground hidden sm:inline">{formatDate(o.orderedAt)}</span>
                  </div>
                </div>
                <p className="text-xs truncate">
                  {o.items.length === 0 ? <span className="text-muted-foreground">—</span> : (
                    <>
                      <span className="font-medium">{o.items[0].itemName}</span>
                      {o.items.length > 1 && <span className="text-muted-foreground"> +{o.items.length - 1} more</span>}
                    </>
                  )}
                  <span className="text-muted-foreground"> · {o.supplierName ?? 'TBD'}</span>
                </p>
                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span className="flex items-center gap-1 min-w-0 truncate">
                    <MapPin className="h-3 w-3 shrink-0" />
                    <span className="truncate">{o.deliveryLocation?.name ?? '—'}</span>
                    {o.requestedByName && <span className="truncate hidden sm:inline"> · {o.requestedByName}</span>}
                  </span>
                  <span className="flex items-center gap-1 shrink-0">
                    {o.paymentStatus === 'PAID' && o.status === 'ORDERED' && (
                      <StatusBadge tone="info" size="sm" className="font-semibold hidden sm:inline-flex">Needs to be Delivered</StatusBadge>
                    )}
                    <StatusBadge tone={PAYMENT_STATUS_TONE[o.paymentStatus]} size="sm">{PAYMENT_STATUS_LABEL[o.paymentStatus] ?? o.paymentStatus}</StatusBadge>
                  </span>
                </div>
              </button>
            )
          })}

          {!loading && visibleOrders.length > 0 && cardTotalPages > 1 && (
            <div className="flex items-center justify-between pt-1">
              <p className="text-xs text-muted-foreground">
                Page {cardCurrentPage} of {cardTotalPages} · {visibleOrders.length} PO{visibleOrders.length !== 1 ? 's' : ''}
              </p>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setCardPage(p => Math.max(1, p - 1))}
                  disabled={cardCurrentPage <= 1}
                  className="h-8 px-3 text-sm border rounded-md hover:bg-muted transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                >
                  Prev
                </button>
                <span className="text-sm text-muted-foreground px-2">{cardCurrentPage} / {cardTotalPages}</span>
                <button
                  onClick={() => setCardPage(p => Math.min(cardTotalPages, p + 1))}
                  disabled={cardCurrentPage >= cardTotalPages}
                  className="h-8 px-3 text-sm border rounded-md hover:bg-muted transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Preview — side panel on lg+ (top-16 clears the app's sticky header) */}
        <div className="hidden lg:block sticky top-16">
          {preview ? (
            <PoPreview order={preview} onOpen={() => openDetail(preview)} onClose={() => setPreviewOrder(null)} />
          ) : (
            <div className="rounded-xl border border-dashed bg-muted/10 py-16 px-6 text-center text-muted-foreground">
              <FileText className="h-8 w-8 mx-auto mb-2 opacity-30" />
              <p className="text-sm">Select a PO to preview</p>
              <p className="text-xs mt-1">Destination, requester and items show here</p>
            </div>
          )}
        </div>
      </div>

      {/* Preview — bottom sheet below lg */}
      {preview && (
        <div className="fixed inset-0 z-50 lg:hidden" onClick={() => setPreviewOrder(null)}>
          <div className="absolute inset-0 bg-black/40" />
          <div className="absolute inset-x-0 bottom-0 max-h-[88vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <PoPreview order={preview} onOpen={() => { setPreviewOrder(null); openDetail(preview) }} onClose={() => setPreviewOrder(null)} sheet />
          </div>
        </div>
      )}
    </div>
  )

  // ── Create ──
  // Shared by Create PO and Edit PO — both read/write the same supplier/lines/extraCharges/etc
  // state, so this is the one place that renders those fields instead of two JSX copies to keep
  // in sync. `locked` disables Items/Extra Charges/Discount (still shown, read-only) — used for
  // Edit once the PO has receipts or payment records, since rewriting the total after money has
  // moved against it would desync GoodsReceiptItem cost history and already-requested/paid
  // amounts (see the matching guard in PATCH /api/purchasing/orders/[id]).
  function renderOrderFormFields(locked = false) {
    // Route can only be edited before dispatch — matches the server-side guard in
    // PATCH /api/purchasing/orders/[id]. Only applies in Edit (Create has no detail yet).
    const routeLocked = editPOModal && !!detail?.dispatchedAt
    const itemsTotal = lines.reduce((s, l) => s + poLineTotal(l), 0)
    const chargesTotal = extraCharges.reduce((s, c) => s + c.amount, 0)
    const discountAmount = Math.min(itemsTotal, discountType === 'PERCENT' ? itemsTotal * (discountValue / 100) : discountValue)
    const afterDiscount = itemsTotal - discountAmount
    const total = afterDiscount + chargesTotal
    const inp = 'w-full h-9 border rounded-md px-3 text-sm focus:outline-none focus:ring-1 focus:ring-ring bg-card transition-colors disabled:opacity-60 disabled:cursor-not-allowed'
    // Non-stock items (custom PO lines with no itemId) aren't in the master
    // catalog, so they'd normally have to be retyped from scratch every time —
    // surfacing names already used on past POs lets a repeat non-stock buy
    // (e.g. "Grab", "Event flowers") get picked instead of retyped.
    const historicalCustomItems = Array.from(
      new Map(orders.flatMap(o => o.items).filter(i => !i.itemId).map(i => [i.itemName, i.unit ?? ''])).entries()
    ).map(([name, unit]) => ({ name, unit }))
    return (
      <>
        {/* Order Info */}
        <div className="rounded-xl border bg-card">
          <div className="px-5 py-4 border-b">
            <h3 className="text-sm font-semibold">Order Info</h3>
          </div>
          <div className="p-5 space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Supplier <span className="text-destructive">*</span></label>
                <SupplierCombobox
                  value={supplier}
                  suppliers={suppliers}
                  onChange={(name, id) => { setSupplier(name); setSupplierId(id) }}
                  onAdded={s => setSuppliers(prev => [...prev, s])}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Delivery Location</label>
                <div className="relative">
                  <MapPin className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                  <select className={`${inp.replace('px-3', 'pl-8 pr-3')}`} value={deliveryLocationId} onChange={e => setDeliveryLocationId(e.target.value)}>
                    <option value="">— Select location —</option>
                    {renderLocationOptions(locations, { topLevelOnly: true })}
                  </select>
                </div>
                {deliveryLocationId && (() => {
                  const loc = locations.find(l => l.id === deliveryLocationId)
                  return loc ? <p className="text-xs text-muted-foreground mt-1">Received by <span className="font-medium">{loc.managedBy === 'PURCHASING' ? 'Purchasing' : 'Warehouse'}</span> team</p> : null
                })()}
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-muted-foreground">Expected Arrival <span className="font-normal">(optional)</span></label>
                <input type="date" className={inp} value={expectedAt} onChange={e => setExpectedAt(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Requested By <span className="text-destructive">*</span></label>
                <EmployeeCombobox value={requestedByEmployeeId} employees={employees} onChange={setRequestedByEmployeeId} />
                {requestedByEmployeeId && (() => {
                  const emp = employees.find(e => e.id === requestedByEmployeeId)
                  return emp && (emp.office || emp.department || emp.role) ? (
                    <p className="text-xs text-muted-foreground mt-1">
                      {[emp.office, emp.department, emp.role].filter(Boolean).join(' · ')}
                    </p>
                  ) : null
                })()}
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-muted-foreground">For Trip <span className="font-normal">(optional)</span></label>
                <TripPicker trips={trips} value={trip} onChange={setTrip} suggestedYachtId={locations.find(l => l.id === deliveryLocationId)?.yachtId} />
              </div>
            </div>

            {/* Shipping Route — optional transit stops between the supplier and the Delivery
                Location above. Each hop is auto-chained into a normal Transfer once goods
                arrive at the first stop — see /purchasing/transfers. Locked once dispatched. */}
            <div className="space-y-1.5">
              <label className="text-sm font-medium text-muted-foreground">Shipping Route <span className="font-normal">(optional — routes goods through one or more transit stops before Delivery Location)</span></label>
              {routeLocked && (
                <div className="flex items-center gap-2 text-xs text-warning bg-warning/10 border border-warning/30 rounded-md px-3 py-2">
                  <Lock className="h-3.5 w-3.5 shrink-0" /> Route is locked — this PO has already been dispatched.
                </div>
              )}
              {transitStopIds.length > 0 && (
                <div className="space-y-1.5">
                  {transitStopIds.map((locId, idx) => {
                    const loc = locations.find(l => l.id === locId)
                    return (
                      <div key={locId} className="flex items-center gap-2 border rounded-md px-3 py-1.5 bg-muted/30 text-sm">
                        <span className="text-xs font-semibold text-muted-foreground w-4 shrink-0">{idx + 1}</span>
                        <span className="flex-1 truncate">{loc?.name ?? locId}</span>
                        {!routeLocked && (
                          <>
                            <button type="button" disabled={idx === 0}
                              onClick={() => setTransitStopIds(ids => { const next = [...ids];[next[idx - 1], next[idx]] = [next[idx], next[idx - 1]]; return next })}
                              className="text-muted-foreground hover:text-foreground disabled:opacity-30 disabled:cursor-not-allowed px-1">↑</button>
                            <button type="button" disabled={idx === transitStopIds.length - 1}
                              onClick={() => setTransitStopIds(ids => { const next = [...ids];[next[idx + 1], next[idx]] = [next[idx], next[idx + 1]]; return next })}
                              className="text-muted-foreground hover:text-foreground disabled:opacity-30 disabled:cursor-not-allowed px-1">↓</button>
                            <button type="button" onClick={() => setTransitStopIds(ids => ids.filter(id => id !== locId))}
                              className="text-destructive hover:text-destructive/80 px-1"><X className="h-3.5 w-3.5" /></button>
                          </>
                        )}
                      </div>
                    )
                  })}
                  <p className="text-xs text-muted-foreground">
                    Final destination: <span className="font-medium">{locations.find(l => l.id === deliveryLocationId)?.name ?? '— select Delivery Location —'}</span>
                  </p>
                </div>
              )}
              {!routeLocked && (
                <select className={inp} value=""
                  onChange={e => { const v = e.target.value; if (v) setTransitStopIds(ids => [...ids, v]) }}>
                  <option value="">+ Add transit stop…</option>
                  {renderLocationOptions(locations, { excludeIds: new Set([deliveryLocationId, ...transitStopIds]), topLevelOnly: true })}
                </select>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium text-muted-foreground">Notes <span className="font-normal">(optional)</span></label>
              <textarea className="w-full border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-ring bg-card resize-none transition-colors"
                rows={2} placeholder="Payment terms, delivery instructions, etc."
                value={notes} onChange={e => setNotes(e.target.value)} />
            </div>
          </div>
        </div>

        {/* Line items */}
        <div className="rounded-xl border bg-card">
          <div className="flex items-center justify-between px-5 py-4 border-b rounded-t-xl">
            <h3 className="text-sm font-semibold">Items</h3>
            {!locked && (
              <div className="flex items-center gap-2">
                <input ref={invoiceInputRef} type="file" accept="image/*,application/pdf" className="hidden"
                  onChange={e => { const f = e.target.files?.[0]; if (f) importInvoice(f) }} />
                <button onClick={() => invoiceInputRef.current?.click()} disabled={importingInvoice}
                  title="Upload a supplier invoice or quotation (photo/PDF) — items & prices are filled in automatically"
                  className="flex items-center gap-1.5 text-xs font-semibold text-violet-700 hover:text-violet-900 border border-violet-200 bg-violet-50 hover:bg-violet-100 dark:text-violet-300 dark:hover:text-violet-200 dark:border-violet-500/30 dark:bg-violet-500/10 dark:hover:bg-violet-500/20 px-3 py-1.5 rounded-lg transition-colors disabled:opacity-60">
                  {importingInvoice ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                  {importingInvoice ? 'Reading invoice…' : 'Import from Invoice'}
                </button>
                <button onClick={addLine}
                  className="flex items-center gap-1.5 text-xs font-semibold text-warning hover:text-warning/80 border border-warning/30 bg-warning/10 hover:bg-warning/20 px-3 py-1.5 rounded-lg transition-colors">
                  <Plus className="h-3.5 w-3.5" /> Add Row
                </button>
              </div>
            )}
          </div>

          {locked && (
            <div className="flex items-center gap-2 px-5 py-2.5 bg-warning/10 border-b text-xs text-warning">
              <Lock className="h-3.5 w-3.5 shrink-0" /> Items &amp; pricing are locked — this PO already has receipts or payment records.
            </div>
          )}

          {/* table-fixed + a min width: the number inputs keep real widths instead of being
              squeezed to a sliver by a long item name (e.g. inside the Edit PO modal) — the
              table scrolls sideways on narrow screens rather than shrinking the fields. */}
          <div className="overflow-x-auto"><table className={`w-full text-sm table-fixed ${isVesselDelivery ? 'min-w-[1240px]' : 'min-w-[940px]'}`}>
            <thead className="text-xs text-muted-foreground border-b bg-muted/30">
              <tr>
                <th className="text-center w-10 px-3 py-2.5 font-medium">#</th>
                <th className="text-left px-3 py-2.5 font-medium">Item</th>
                <th className="text-left px-3 py-2.5 font-medium w-24">Qty</th>
                <th className="text-left px-3 py-2.5 font-medium w-28">Unit</th>
                <th className="text-left px-3 py-2.5 font-medium w-36">Unit Price</th>
                <th className="text-left px-3 py-2.5 font-medium w-44">Discount</th>
                {isVesselDelivery && <th className="text-left px-3 py-2.5 font-medium w-36" title="Trading / Consumable = trip usage · Asset = ship Inventory (needs Room/Category)">Type</th>}
                {isVesselDelivery && <th className="text-left px-3 py-2.5 font-medium w-36">Room / Category</th>}
                <th className="text-right px-4 py-2.5 font-medium w-36">Subtotal</th>
                <th className="w-10" />
              </tr>
            </thead>
            <tbody className="divide-y">
              {lines.map((line, idx) => {
                const gross = line.orderedQty * line.unitCost
                const subtotal = poLineTotal(line)
                const numInp = `${inp} [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none text-right`
                return (
                  <tr key={idx} className="group hover:bg-muted/20 transition-colors">
                    <td className="text-center px-3 py-3 text-xs text-muted-foreground">{idx + 1}</td>

                    {/* Item picker */}
                    <td className="px-2 py-2.5 relative">
                      <ItemPickerCell
                        idx={idx} line={line} locked={locked}
                        purchaseItems={purchaseItems} historicalCustomItems={historicalCustomItems} inp={inp}
                        setLines={setLines} pickItem={pickItem} pickCustomItem={pickCustomItem}
                      />
                    </td>

                    <td className="px-2 py-2.5">
                      <input disabled={locked} ref={el => { qtyRefs.current[idx] = el }} type="number" min={0.01} step="any" className={numInp} value={line.orderedQty}
                        onChange={e => setLines(l => l.map((li, i) => i !== idx ? li : { ...li, orderedQty: Number(e.target.value) }))}
                        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); unitPriceRefs.current[idx]?.focus() } }}
                      />
                    </td>
                    <td className="px-2 py-2.5">
                      {line.baseUnit ? (
                        line.baseUnit === line.purchaseUnit ? (
                          <span className="h-9 flex items-center px-3 text-sm text-muted-foreground">{line.baseUnit}</span>
                        ) : (
                          <div className="flex rounded-md border overflow-hidden h-9">
                            {[line.purchaseUnit, line.baseUnit].map(u => (
                              <button key={u} disabled={locked} onClick={() => setLines(l => l.map((li, i) => i !== idx ? li : { ...li, itemUnit: u }))}
                                className={`flex-1 text-xs font-medium px-2 transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${line.itemUnit === u ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}>
                                {u}
                              </button>
                            ))}
                          </div>
                        )
                      ) : line.itemName ? (
                        <input disabled={locked} className={inp} placeholder="e.g. bouquet" value={line.itemUnit}
                          onChange={e => setLines(l => l.map((li, i) => i !== idx ? li : { ...li, itemUnit: e.target.value }))} />
                      ) : (
                        <span className="h-9 flex items-center px-3 text-sm text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="px-2 py-2.5">
                      <input disabled={locked} ref={el => { unitPriceRefs.current[idx] = el }} type="number" min={0} step="any" className={numInp} value={line.unitCost || ''} placeholder="0.00"
                        onChange={e => setLines(l => l.map((li, i) => i !== idx ? li : { ...li, unitCost: Number(e.target.value) }))}
                        onKeyDown={e => {
                          if (e.key !== 'Enter') return
                          e.preventDefault()
                          if (idx === lines.length - 1) addLine()
                        }}
                      />
                    </td>
                    <td className="px-2 py-2.5">
                      <div className="flex">
                        <input disabled={locked} type="number" min={0} step="any" placeholder="0"
                          className={`${numInp} rounded-r-none min-w-0`} value={line.discountValue || ''}
                          onChange={e => setLines(l => l.map((li, i) => i !== idx ? li : { ...li, discountValue: Math.max(0, Number(e.target.value) || 0), discountType: li.discountType ?? 'PERCENT' }))}
                        />
                        <div className="flex border border-l-0 rounded-r-md overflow-hidden h-9 shrink-0">
                          {(['PERCENT', 'FIXED'] as const).map(t => (
                            <button key={t} type="button" disabled={locked}
                              onClick={() => setLines(l => l.map((li, i) => i !== idx ? li : { ...li, discountType: t }))}
                              className={`px-2 text-xs font-medium transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${(line.discountType ?? 'PERCENT') === t ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted bg-card'}`}>
                              {t === 'PERCENT' ? '%' : 'Rp'}
                            </button>
                          ))}
                        </div>
                      </div>
                    </td>
                    {isVesselDelivery && (
                      <td className="px-2 py-2.5">
                        {line.itemId || !line.itemName ? (
                          <span className="text-xs text-muted-foreground px-1" title="Set on the item in Items & Pricing">{line.itemId ? TREATMENT_LABEL[lineTreatment(line)] : '—'}</span>
                        ) : (
                          <select disabled={locked} className={inp} value={line.treatment ?? 'CONSUMABLE'}
                            onChange={e => setLines(l => l.map((li, i) => i !== idx ? li : { ...li, treatment: e.target.value as Treatment }))}>
                            {TREATMENTS.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                          </select>
                        )}
                      </td>
                    )}
                    {isVesselDelivery && (
                      <td className="px-2 py-2.5">
                        {lineTreatment(line) === 'ASSET' ? (
                          <div className="space-y-1">
                            <select disabled={locked} className={inp} value={line.inventoryRoomId}
                              onChange={e => setLines(l => l.map((li, i) => i !== idx ? li : { ...li, inventoryRoomId: e.target.value, inventoryCategoryId: '' }))}>
                              <option value="">Room…</option>
                              {invRooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                            </select>
                            <select disabled={locked || !line.inventoryRoomId} className={inp} value={line.inventoryCategoryId}
                              onChange={e => setLines(l => l.map((li, i) => i !== idx ? li : { ...li, inventoryCategoryId: e.target.value }))}>
                              <option value="">Category…</option>
                              {(invCategoriesByRoom[line.inventoryRoomId] ?? []).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                            </select>
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground/60 px-1">—</span>
                        )}
                      </td>
                    )}
                    <td className="px-4 py-2.5 text-right font-semibold whitespace-nowrap">
                      {gross > 0 ? (
                        <>
                          {subtotal < gross && <span className="block text-[11px] font-normal text-muted-foreground line-through">{formatMoney(gross)}</span>}
                          {formatMoney(subtotal)}
                        </>
                      ) : <span className="text-muted-foreground font-normal">—</span>}
                    </td>
                    <td className="px-2 py-2.5 text-center">
                      {!locked && (
                        <button onClick={() => removeLine(idx)} disabled={lines.length === 1}
                          className="p-1.5 text-muted-foreground/40 hover:text-destructive hover:bg-destructive/10 rounded-md transition-colors disabled:opacity-0 disabled:pointer-events-none">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table></div>

          <div className="px-5 py-4 bg-muted/20 border-t space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-sm text-muted-foreground">{lines.length} item{lines.length > 1 ? 's' : ''}</span>
              <span className="text-sm text-muted-foreground">Subtotal <span className="ml-3 text-foreground font-medium">{formatMoney(itemsTotal)}</span></span>
            </div>

            {extraCharges.map((c, i) => (
              <div key={i} className="flex items-center justify-end gap-2">
                <input
                  disabled={locked}
                  className="h-8 w-48 border rounded-md px-2.5 text-xs focus:outline-none focus:ring-1 focus:ring-ring bg-card disabled:opacity-60"
                  placeholder="e.g. VAT, MOQ Fee 15%"
                  value={c.label}
                  onChange={e => updateCharge(i, { label: e.target.value })}
                />
                <input
                  disabled={locked}
                  type="number" step="any"
                  className="h-8 w-32 border rounded-md px-2.5 text-xs text-right focus:outline-none focus:ring-1 focus:ring-ring bg-card disabled:opacity-60 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  placeholder="0"
                  value={c.amount || ''}
                  onChange={e => updateCharge(i, { amount: Number(e.target.value) || 0 })}
                />
                {!locked && (
                  <button onClick={() => removeCharge(i)} className="p-1.5 text-muted-foreground/40 hover:text-destructive hover:bg-destructive/10 rounded-md transition-colors">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}

            {!locked && (
              <div className="flex justify-end">
                <button onClick={addCharge}
                  className="flex items-center gap-1.5 text-xs font-semibold text-warning hover:text-warning/80 border border-warning/30 bg-warning/10 hover:bg-warning/20 px-3 py-1.5 rounded-lg transition-colors">
                  <Plus className="h-3.5 w-3.5" /> Add Pricing (Tax, Fee, etc.)
                </button>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <span className="text-xs text-muted-foreground">Discount</span>
              <div className="flex rounded-md border overflow-hidden h-8">
                <button type="button" disabled={locked} onClick={() => setDiscountType('PERCENT')}
                  className={`px-2.5 text-xs font-medium transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${discountType === 'PERCENT' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}>%</button>
                <button type="button" disabled={locked} onClick={() => setDiscountType('FIXED')}
                  className={`px-2.5 text-xs font-medium transition-colors border-l disabled:opacity-60 disabled:cursor-not-allowed ${discountType === 'FIXED' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}>Rp</button>
              </div>
              <input
                disabled={locked}
                type="number" step="any" min={0}
                className="h-8 w-32 border rounded-md px-2.5 text-xs text-right focus:outline-none focus:ring-1 focus:ring-ring bg-card disabled:opacity-60 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                placeholder="0"
                value={discountValue || ''}
                onChange={e => setDiscountValue(Number(e.target.value) || 0)}
              />
              {discountAmount > 0 && <span className="text-xs text-muted-foreground w-32 text-right">-{formatMoney(discountAmount)}</span>}
            </div>

            <div className="flex items-center justify-between pt-2 border-t">
              <span className="text-sm text-muted-foreground">Order Total</span>
              <span className="text-lg font-bold">{formatMoney(total)}</span>
            </div>
          </div>
        </div>
      </>
    )
  }

  if (view === 'create') {
    return (
      <div className="space-y-6">

        <div className="flex items-center gap-3">
          <button onClick={() => setView('list')} className="text-sm text-muted-foreground hover:text-foreground transition-colors">← Back</button>
          <span className="text-muted-foreground">/</span>
          <span className="text-sm font-medium">Create Purchase Order</span>
        </div>

        {saveError && <div className="rounded-lg bg-destructive/10 border border-destructive/30 text-destructive text-sm px-4 py-3">{saveError}</div>}

        {renderOrderFormFields()}

        <div className="flex justify-end gap-3 pb-4">
          <button onClick={() => setView('list')} className="px-5 py-2 text-sm border rounded-lg hover:bg-muted transition-colors">Cancel</button>
          <button onClick={submit} disabled={saving}
            className="flex items-center gap-2 px-6 py-2 text-sm bg-primary text-primary-foreground rounded-lg hover:bg-primary-hover disabled:opacity-50 font-semibold transition-colors">
            {saving ? <><div className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> Saving…</> : 'Create PO'}
          </button>
        </div>
      </div>
    )
  }

  function handlePhotoFile(file: File) {
    const canvas = document.createElement('canvas')
    const img = new Image()
    img.onload = () => {
      const MAX = 1200
      const ratio = Math.min(MAX / img.width, MAX / img.height, 1)
      canvas.width = img.width * ratio
      canvas.height = img.height * ratio
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
      setTransitPhoto(canvas.toDataURL('image/jpeg', 0.75))
    }
    img.src = URL.createObjectURL(file)
  }

  async function confirmTransit() {
    if (!detail) return
    setTransitSaving(true); setTransitError('')
    const res = await fetch(`/api/purchasing/orders/${detail.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'IN_TRANSIT', ...(transitPhoto && { dispatchPhotoKey: transitPhoto }) }),
    })
    const data = await res.json()
    if (!res.ok) { setTransitError(data.error ?? 'Failed'); setTransitSaving(false); return }
    setTransitSaving(false); setTransitModal(false); setTransitPhoto(null)
    openDetail(detail); load()
  }

  function handleLegPhotoFile(file: File) {
    const canvas = document.createElement('canvas')
    const img = new Image()
    img.onload = () => {
      const MAX = 1200
      const ratio = Math.min(MAX / img.width, MAX / img.height, 1)
      canvas.width = img.width * ratio
      canvas.height = img.height * ratio
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
      setLegPhoto(canvas.toDataURL('image/jpeg', 0.75))
    }
    img.src = URL.createObjectURL(file)
  }

  function openLegAction(leg: TransitLeg, action: 'dispatch' | 'receive') {
    setLegPhoto(null); setLegError('')
    setLegReceiverName(action === 'receive' ? ((session?.user as { name?: string })?.name ?? '') : '')
    setLegActionModal({ leg, action })
  }

  async function submitLegAction() {
    if (!legActionModal) return
    const { leg, action } = legActionModal
    if (!legPhoto) { setLegError('Photo is required'); return }
    setLegSaving(true); setLegError('')
    const items = leg.items.map(i => ({
      itemId: i.itemId, itemName: i.itemName,
      ...(action === 'dispatch' ? { dispatchedQty: i.requestedQty } : { receivedQty: i.dispatchedQty }),
    }))
    const res = await fetch(`/api/purchasing/transfers/${leg.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action, items,
        ...(action === 'dispatch' ? { dispatchPhotoKey: legPhoto } : { receivePhotoKey: legPhoto, receivedByName: legReceiverName.trim() || undefined }),
      }),
    })
    const data = await res.json()
    if (!res.ok) { setLegError(data.error ?? 'Failed'); setLegSaving(false); return }
    setLegSaving(false); setLegActionModal(null); setLegPhoto(null)
    if (detail) openDetail(detail)
    load()
  }

  async function confirmDraft() {
    if (!detail) return
    if (!draftSupplier.trim()) { setDraftError('Supplier name is required'); return }
    setDraftSaving(true); setDraftError('')
    const res = await fetch(`/api/purchasing/orders/${detail.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: 'ORDERED', supplierName: draftSupplier, expectedAt: draftExpectedAt || undefined, notes: draftNotes || undefined,
        deliveryLocationId: deliveryLocationId || undefined, transitStops: transitStopIds,
      }),
    })
    const data = await res.json()
    if (!res.ok) { setDraftError(data.error ?? 'Failed'); setDraftSaving(false); return }
    setDraftSaving(false); setDraftSupplier(''); setDraftExpectedAt(''); setDraftNotes('')
    openDetail(detail); load()
  }

  async function cancelPO() {
    if (!detail) return
    if (!cancelReason.trim()) { setCancelError('Cancellation reason is required'); return }
    setCancelSaving(true); setCancelError('')
    const res = await fetch(`/api/purchasing/orders/${detail.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'CANCELLED', cancellationReason: cancelReason }),
    })
    const data = await res.json()
    if (!res.ok) { setCancelError(data.error ?? 'Failed'); setCancelSaving(false); return }
    setCancelSaving(false); setCancelModal(false); setCancelReason('')
    openDetail(detail); load()
  }

  async function openFollowUpModal() {
    setFollowUpNote(''); setFollowUpIsEscalation(false); setFollowUpEscalatedToId(''); setFollowUpError(''); setFollowUpModal(true)
    if (!detail) return
    const res = await fetch(`/api/purchasing/orders/${detail.id}/follow-ups`)
    if (res.ok) { const d = await res.json(); setEscalationTargets(d.escalationTargets ?? []) }
  }

  async function saveFollowUp() {
    if (!detail) return
    if (!followUpNote.trim()) { setFollowUpError('Note is required'); return }
    setFollowUpSaving(true); setFollowUpError('')
    const res = await fetch(`/api/purchasing/orders/${detail.id}/follow-ups`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: followUpNote, isEscalation: followUpIsEscalation, escalatedToId: followUpEscalatedToId || null }),
    })
    const data = await res.json()
    setFollowUpSaving(false)
    if (!res.ok) { setFollowUpError(data.error ?? 'Failed to save'); return }
    setFollowUpModal(false)
    openDetail(detail)
  }

  async function deleteFollowUp(followUpId: string) {
    if (!detail || !confirm('Delete this follow-up entry?')) return
    const res = await fetch(`/api/purchasing/orders/${detail.id}/follow-ups/${followUpId}`, { method: 'DELETE' })
    if (res.ok) openDetail(detail)
  }

  async function submitPaymentRequest() {
    if (!detail) return
    if (!paymentAmount || Number(paymentAmount) <= 0) { setPaymentError('Amount must be greater than 0'); return }
    if (paymentPhotos.length === 0) { setPaymentError('At least one receipt photo is required'); return }
    setPaymentSaving(true); setPaymentError('')
    const url = paymentEditId
      ? `/api/purchasing/orders/${detail.id}/payment-request/${paymentEditId}`
      : `/api/purchasing/orders/${detail.id}/payment-request`
    const res = await fetch(url, {
      method: paymentEditId ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: Number(paymentAmount), notePhotoKeys: paymentPhotos, notes: paymentNotes || undefined, notaDate: paymentNotaDate || undefined, paidByPurchasing: paymentMode === 'DIRECT' }),
    })
    const data = await res.json()
    if (!res.ok) { setPaymentError(data.error ?? 'Failed'); setPaymentSaving(false); return }
    setPaymentSaving(false); setPaymentModal(false)
    setPaymentAmount(''); setPaymentPhotos([]); setPaymentNotes(''); setPaymentNotaDate(''); setPaymentEditId(null)
    openDetail(detail); load()
  }

  async function submitReimbursement() {
    if (!detail) return
    if (!reimburseAmount || Number(reimburseAmount) <= 0) { setReimburseError('Amount must be greater than 0'); return }
    if (reimbursePhotos.length === 0) { setReimburseError('At least one receipt photo is required'); return }
    if (!reimburseRequesterName.trim()) { setReimburseError('Name is required'); return }
    if (!reimburseBankName.trim()) { setReimburseError('Bank name is required'); return }
    if (!reimburseAccountNumber.trim()) { setReimburseError('Account number is required'); return }
    if (!reimburseAccountHolderName.trim()) { setReimburseError('Account holder name is required'); return }
    setReimburseSaving(true); setReimburseError('')
    const url = reimburseEditId
      ? `/api/purchasing/orders/${detail.id}/reimbursement/${reimburseEditId}`
      : `/api/purchasing/orders/${detail.id}/reimbursement`
    const res = await fetch(url, {
      method: reimburseEditId ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: Number(reimburseAmount), notePhotoKeys: reimbursePhotos, notes: reimburseNotes || undefined, notaDate: reimburseNotaDate || undefined,
        requesterName: reimburseRequesterName, bankName: reimburseBankName,
        accountNumber: reimburseAccountNumber, accountHolderName: reimburseAccountHolderName,
      }),
    })
    const data = await res.json()
    if (!res.ok) { setReimburseError(data.error ?? 'Failed'); setReimburseSaving(false); return }
    if (reimburseSaveAccount) {
      fetch('/api/purchasing/reimburse-accounts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountHolderName: reimburseAccountHolderName, bankName: reimburseBankName, accountNumber: reimburseAccountNumber }),
      }).catch(() => {})
    }
    setReimburseSaving(false); setReimburseModal(false)
    setReimburseAmount(''); setReimbursePhotos([]); setReimburseNotes(''); setReimburseNotaDate('')
    setReimburseRequesterName(''); setReimburseBankName(''); setReimburseAccountNumber(''); setReimburseAccountHolderName(''); setReimburseEditId(null)
    setReimburseSaveAccount(false)
    openDetail(detail); load()
  }

  // A PO can now be paid across multiple installments (DP + final
  // settlement), in any mix of Request Payment/Debit Paid/Reimburse — so
  // "has an action been taken" is no longer a single yes/no per PO.
  const hasAnyPaymentRecord = !!detail && (detail.paymentRequests.length > 0 || detail.reimbursements.length > 0)
  const canRequestMorePayment = !!detail && detail.status !== 'CANCELLED' && detail.remaining > 0
  const latestRecord = !detail ? null : [
    ...detail.paymentRequests.map(p => ({ ...p, kind: 'payment' as const })),
    ...detail.reimbursements.map(r => ({ ...r, kind: 'reimbursement' as const })),
  ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0] ?? null
  // Only the most recent installment can be edited, and only while still PENDING —
  // once PAID it's settled, and once REJECTED it's terminal (editing wouldn't put it
  // back in front of Finance since there's no way back to PENDING from here).
  const canEditLatest = !!latestRecord && latestRecord.status === 'PENDING'

  function openEditAction() {
    if (!detail) return
    if (detail.status === 'CANCELLED') {
      setCancelReason(detail.cancellationReason ?? ''); setCancelError(''); setCancelModal(true)
      return
    }
    if (!latestRecord) return
    if (latestRecord.kind === 'payment') {
      const p = latestRecord
      setPaymentMode(p.paymentMethod === 'CARD' ? 'DIRECT' : 'REQUEST')
      setPaymentAmount(String(p.amount)); setPaymentPhotos(p.notePhotoKeys); setPaymentNotes(p.notes ?? '')
      setPaymentNotaDate(p.notaDate ? toDateInputValue(p.notaDate) : '')
      setPaymentError(''); setPaymentEditId(p.id); setPaymentModal(true)
    } else {
      const r = latestRecord
      setReimburseAmount(String(r.amount)); setReimbursePhotos(r.notePhotoKeys); setReimburseNotes(r.notes ?? '')
      setReimburseNotaDate(r.notaDate ? toDateInputValue(r.notaDate) : '')
      setReimburseRequesterName(r.requesterName); setReimburseBankName(r.bankName)
      setReimburseAccountNumber(r.accountNumber); setReimburseAccountHolderName(r.accountHolderName)
      setReimburseError(''); setReimburseEditId(r.id); setReimburseSaveAccount(false); setReimburseModal(true)
    }
  }

  // Financial fields become read-only once money has actually moved against this PO —
  // mirrors the guard in PATCH /api/purchasing/orders/[id], which rejects item/pricing
  // changes under the same condition.
  const poFinancialsLocked = (o: OrderDetail) => o.items.some(i => (i.receivedQty ?? 0) > 0) || o.paymentRequests.length > 0 || o.reimbursements.length > 0

  function openEditPO() {
    if (!detail) return
    setSupplier(detail.supplierName ?? ''); setSupplierId(detail.supplierId ?? '')
    setDeliveryLocationId(detail.deliveryLocationId ?? '')
    setTrip(detail.trip ?? null)
    setExpectedAt(detail.expectedAt ? detail.expectedAt.split('T')[0] : '')
    setRequestedByEmployeeId(detail.requestedByEmployeeId ?? '')
    setNotes(detail.notes ?? '')
    setLines(detail.items.length > 0 ? detail.items.map(it => {
      const catalogItem = it.itemId ? purchaseItems.find(p => p.id === it.itemId) : undefined
      return {
        itemId: it.itemId ?? '', itemName: it.itemName,
        baseUnit: catalogItem?.baseUnit ?? '', purchaseUnit: catalogItem?.purchaseUnit ?? '',
        itemUnit: it.unit ?? catalogItem?.purchaseUnit ?? '',
        orderedQty: it.orderedQty, unitCost: it.unitCost,
        discountType: it.discountType === 'FIXED' ? 'FIXED' as const : 'PERCENT' as const, discountValue: it.discountValue || 0,
        search: '', open: false,
        inventoryRoomId: it.inventoryRoomId ?? '', inventoryCategoryId: it.inventoryCategoryId ?? '',
        treatment: it.treatment ?? undefined,
        sourceInventoryItemId: it.sourceInventoryItemId ?? null,
      }
    }) : [{ itemId: '', itemName: '', baseUnit: '', purchaseUnit: '', itemUnit: '', orderedQty: 1, unitCost: 0, search: '', open: false, inventoryRoomId: '', inventoryCategoryId: '' }])
    setExtraCharges(detail.extraCharges ?? [])
    setDiscountType(detail.discountType ?? 'PERCENT')
    setDiscountValue(detail.discountValue ?? 0)
    setTransitStopIds(detail.transitStops?.map(s => s.locationId) ?? [])
    setEditPOError(''); setEditPOModal(true)
  }

  async function submitEditPO() {
    if (!detail) return
    setEditPOSaving(true); setEditPOError('')
    if (!supplier.trim()) { setEditPOError('Supplier name is required'); setEditPOSaving(false); return }
    if (!requestedByEmployeeId) { setEditPOError('Requested By is required'); setEditPOSaving(false); return }
    const locked = poFinancialsLocked(detail)
    if (!locked && isVesselDelivery && lines.some(l => lineTreatment(l) === 'ASSET' && !l.sourceInventoryItemId && (!l.inventoryRoomId || !l.inventoryCategoryId))) {
      setEditPOError('Assets need a Room and Category (where they go in the ship Inventory)'); setEditPOSaving(false); return
    }
    const res = await fetch(`/api/purchasing/orders/${detail.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        supplierId: supplierId || undefined, supplierName: supplier,
        deliveryLocationId: deliveryLocationId || '',
        requestedByEmployeeId: requestedByEmployeeId || '',
        ...tripLinkBody(trip, 'bookingId'),
        expectedAt: expectedAt || undefined, notes,
        // Shipping route is locked server-side once the PO has dispatched — don't send it
        // in that case (the API rejects any transitStops touch after dispatchedAt).
        ...(!detail.dispatchedAt && { transitStops: transitStopIds }),
        ...(!locked && {
          items: lines.map(l => ({
            itemId: l.itemId || undefined, itemName: l.itemName, orderedQty: l.orderedQty, unitCost: l.unitCost, unit: l.itemId ? undefined : (l.itemUnit || undefined),
          discountType: l.discountValue ? (l.discountType ?? 'PERCENT') : null, discountValue: l.discountValue || 0,
            inventoryRoomId: l.inventoryRoomId || undefined, inventoryCategoryId: l.inventoryCategoryId || undefined,
            treatment: l.itemId ? undefined : (l.treatment ?? 'CONSUMABLE'),
            sourceInventoryItemId: l.sourceInventoryItemId || undefined,
          })),
          extraCharges: extraCharges.filter(c => c.label.trim() || c.amount),
          discountType: discountValue > 0 ? discountType : undefined,
          discountValue: discountValue > 0 ? discountValue : undefined,
        }),
      }),
    })
    const data = await res.json()
    if (!res.ok) { setEditPOError(data.error ?? 'Failed'); setEditPOSaving(false); return }
    setEditPOSaving(false); setEditPOModal(false)
    openDetail(detail); load()
  }

  const poGrandTotal = detail
    ? (() => {
        const itemsSubtotal = detail.items.reduce((s, i) => s + poLineTotal(i), 0)
        const discountAmount = detail.discountType
          ? Math.min(itemsSubtotal, detail.discountType === 'PERCENT' ? itemsSubtotal * ((detail.discountValue ?? 0) / 100) : (detail.discountValue ?? 0))
          : 0
        const chargesTotal = detail.extraCharges?.reduce((s, c) => s + c.amount, 0) ?? 0
        return itemsSubtotal - discountAmount + chargesTotal
      })()
    : 0

  return (
    <div className="space-y-5 max-w-5xl">
      <div className="flex items-center gap-3">
        <button onClick={() => { setView('list'); setDraftSupplier(''); setDraftExpectedAt(''); setDraftNotes(''); setDraftError('') }} className="text-muted-foreground hover:text-foreground text-sm">← Back</button>
        <span className="text-muted-foreground">/</span>
        <span className="text-sm text-muted-foreground">{detail?.poNumber}</span>
      </div>

      {detail && (
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="min-w-0">
            <h2 className="text-2xl font-bold tracking-tight whitespace-nowrap">{detail.poNumber}</h2>
            <p className="text-muted-foreground text-sm mt-0.5">
              {detail.supplierName ?? <span className="italic">No supplier yet</span>} · {formatDate(detail.orderedAt)} ·{' '}
              <StatusBadge tone={STATUS_TONE[detail.status]}>
                {detail.currentLegLabel ?? STATUS_LABEL[detail.status] ?? detail.status}
              </StatusBadge>
            </p>
            <p className="text-muted-foreground text-xs mt-1">
              PO Created By <span className="font-medium text-foreground">{detail.createdByName ?? 'Unknown'}</span>
            </p>
            {detail.requestedByName && (
              <p className="text-muted-foreground text-xs mt-0.5">
                Requested By <span className="font-medium text-foreground">{detail.requestedByName}</span>
                {(detail.requestedByOffice || detail.requestedByDepartment) && (
                  <span> — {[detail.requestedByOffice, detail.requestedByDepartment, detail.requestedByRole].filter(Boolean).join(' · ')}</span>
                )}
              </p>
            )}
            {detail.restockFor && !warehouseView && (
              <p className="text-muted-foreground text-xs mt-0.5">
                Restock for {onOpenRequest
                  ? <button onClick={() => onOpenRequest(detail.restockFor!.id)} className="font-medium text-info hover:underline underline-offset-2">{detail.restockFor.prNumber}</button>
                  : <span className="font-medium text-foreground">{detail.restockFor.prNumber}</span>}
                {!!detail.restockTransfers?.length && (
                  <> · remaining items shipped via {detail.restockTransfers.map((t, k) => (
                    <span key={t.id}>
                      {k > 0 && ', '}
                      {onOpenTransfer ? <button onClick={() => onOpenTransfer(t.id)} className="font-medium text-info hover:underline underline-offset-2">{t.transferNumber}</button> : <span className="font-medium text-foreground">{t.transferNumber}</span>}
                    </span>
                  ))}</>
                )}
              </p>
            )}
            {detail.trip && (
              <p className="text-muted-foreground text-xs mt-0.5 flex items-center gap-1">
                <Ship className="h-3 w-3 shrink-0" />
                For Trip <span className="font-medium text-foreground">{tripShortLabel(detail.trip)}</span>
                <span> · {tripDates(detail.trip)} · {detail.trip.label}</span>
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 flex-wrap justify-end pt-1">
            {detail.status !== 'DRAFT' && (
              <button onClick={() => window.open(`/print/purchase-order/${detail.id}`, '_blank')}
                className="flex items-center gap-2 px-4 py-2 text-sm border rounded-lg hover:bg-muted transition-colors">
                <FileDown className="h-3.5 w-3.5" /> Download PDF
              </button>
            )}
            {canTransit && detail.status !== 'DRAFT' && detail.paymentStatus !== 'PAID' && (
              <button onClick={openEditPO} className="flex items-center gap-2 px-4 py-2 text-sm border rounded-lg hover:bg-muted transition-colors">
                <Pencil className="h-3.5 w-3.5" /> Edit PO
              </button>
            )}
            {canTransit && detail.status !== 'DRAFT' && canRequestMorePayment && (
              <>
                <button onClick={() => { setPaymentMode('REQUEST'); setPaymentAmount(detail.remaining > 0 ? String(detail.remaining) : ''); setPaymentPhotos([]); setPaymentNotes(''); setPaymentNotaDate(''); setPaymentError(''); setPaymentEditId(null); setPaymentModal(true) }}
                  className="flex items-center gap-2 px-4 py-2 text-sm border rounded-lg hover:bg-muted transition-colors">
                  <Wallet className="h-3.5 w-3.5" /> {hasAnyPaymentRecord ? 'Request Payment (Balance)' : 'Request Payment'}
                </button>
                <button onClick={() => { setPaymentMode('DIRECT'); setPaymentAmount(detail.remaining > 0 ? String(detail.remaining) : ''); setPaymentPhotos([]); setPaymentNotes(''); setPaymentNotaDate(''); setPaymentError(''); setPaymentEditId(null); setPaymentModal(true) }}
                  className="flex items-center gap-2 px-4 py-2 text-sm border rounded-lg hover:bg-muted transition-colors">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Debit Paid
                </button>
                <button onClick={() => {
                  setReimburseAmount(detail.remaining > 0 ? String(detail.remaining) : ''); setReimbursePhotos([]); setReimburseNotes(''); setReimburseNotaDate('')
                  setReimburseRequesterName((session?.user as { name?: string })?.name ?? '')
                  setReimburseBankName(''); setReimburseAccountNumber(''); setReimburseAccountHolderName('')
                  setReimburseError(''); setReimburseEditId(null); setReimburseSaveAccount(false); setReimburseModal(true)
                }}
                  className="flex items-center gap-2 px-4 py-2 text-sm border rounded-lg hover:bg-muted transition-colors">
                  <Banknote className="h-3.5 w-3.5" /> Reimburse
                </button>
              </>
            )}
            {canTransit && detail.status !== 'DRAFT' && (detail.status === 'CANCELLED' || canEditLatest) && (
              <button onClick={openEditAction} className="flex items-center gap-2 px-4 py-2 text-sm border rounded-lg hover:bg-muted transition-colors">
                <Pencil className="h-3.5 w-3.5" />
                {detail.status === 'CANCELLED' ? 'Edit Cancellation' : latestRecord?.kind === 'payment' ? 'Edit Payment' : 'Edit Reimbursement'}
              </button>
            )}
            {(detail.status === 'IN_TRANSIT' || detail.status === 'PARTIALLY_RECEIVED') && detail.items.some(i => (i.receivedQty ?? 0) < i.orderedQty) && (() => {
              // Yacht-scoped roles skip the managedBy check — the list/detail endpoints
              // already only ever show them their own assigned yacht's POs, so reaching
              // this point already proves ownership (see yachtScope.ts).
              if (['BOAT_CAPTAIN', 'CRUISE_DIRECTOR'].includes(role)) return true
              const managedBy = detail.deliveryLocation?.managedBy ?? 'WAREHOUSE'
              const allowed = managedBy === 'PURCHASING' ? ['PURCHASING', 'ADMIN', 'SUPER_ADMIN'] : ['WAREHOUSE', 'ADMIN', 'SUPER_ADMIN']
              return roleMatches(role, allowed)
            })() && (
              <button onClick={openReceive} className="px-4 py-2 text-sm bg-success text-success-foreground rounded-lg hover:bg-success/90 font-medium transition-colors">Receive Items</button>
            )}
            {(detail.status === 'IN_TRANSIT' || detail.status === 'PARTIALLY_RECEIVED') && detail.items.some(i => (i.receivedQty ?? 0) < i.orderedQty)
              && roleMatches(role, ['PURCHASING', 'ADMIN', 'SUPER_ADMIN', 'WAREHOUSE', 'BOAT_CAPTAIN', 'CRUISE_DIRECTOR']) && (
              <button onClick={openReceiveLink} className="px-4 py-2 text-sm border rounded-lg hover:bg-muted font-medium transition-colors">Get Receive Link</button>
            )}
            {/* Continue the shipping route without leaving the PO — acts on the auto-chained
                StockTransfer leg directly (see src/lib/purchasing/transitChain.ts). */}
            {(() => {
              const openLeg = detail.transitTransfers?.find(t => t.status === 'PENDING' || t.status === 'DISPATCHED')
              if (!openLeg) return null
              const action = openLeg.status === 'PENDING' ? 'dispatch' : 'receive'
              // Vessel destinations are received via the crew token link (no ERP login), not this
              // button — everyone else is gated by which team manages the acting location.
              const actingLoc = action === 'dispatch' ? openLeg.fromLocation : openLeg.toLocation
              if (actingLoc.type !== 'VESSEL') {
                const allowed = actingLoc.managedBy === 'PURCHASING' ? ['PURCHASING', 'ADMIN', 'SUPER_ADMIN'] : ['WAREHOUSE', 'ADMIN', 'SUPER_ADMIN']
                if (!roleMatches(role, allowed)) return null
              }
              return (
                <button onClick={() => openLegAction(openLeg, action)}
                  className="px-4 py-2 text-sm bg-success text-success-foreground rounded-lg hover:bg-success/90 font-medium transition-colors">
                  {action === 'dispatch' ? `Send to ${openLeg.toLocation.name}` : `Confirm Arrival at ${openLeg.toLocation.name}`}
                </button>
              )
            })()}
            {detail.status === 'ORDERED' && canTransit && (detail.paymentRequests.some(p => p.status === 'PAID') || detail.reimbursements.some(r => r.status === 'PAID')) && (
              <button onClick={() => { setTransitPhoto(null); setTransitError(''); setTransitModal(true) }}
                className="flex items-center gap-2 px-4 py-2 text-sm border rounded-lg hover:bg-muted transition-colors">
                <Camera className="h-3.5 w-3.5" /> Goods In Delivery
              </button>
            )}
            {canTransit && (
              detail.status === 'REJECTED' || (['DRAFT', 'ORDERED'].includes(detail.status) && !hasAnyPaymentRecord)
            ) && (
              <button onClick={() => { setCancelReason(''); setCancelError(''); setCancelModal(true) }}
                className="px-4 py-2 text-sm text-destructive border border-destructive/30 rounded-lg hover:bg-destructive/10 transition-colors">
                Cancel PO
              </button>
            )}
          </div>
        </div>
      )}

      {detailLoading || !detail ? (
        <div className="space-y-4 animate-pulse">
          <div className="rounded-lg border overflow-hidden">
            <div className="h-10 bg-muted/50" />
            {[...Array(3)].map((_, i) => <div key={i} className="px-5 py-4 border-t flex justify-between"><div className="h-4 w-40 rounded bg-muted" /><div className="h-4 w-24 rounded bg-muted" /></div>)}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_272px] gap-6 items-start">
          {/* Left column */}
          <div className="space-y-5 min-w-0">
          {/* Draft: fill supplier & confirm */}
          {detail.status === 'DRAFT' && (
            <div className="rounded-xl border bg-warning/10 border-warning/30">
              <div className="px-5 py-4 border-b border-warning/30">
                <h3 className="text-sm font-semibold text-warning">Confirm Purchase Order</h3>
                <p className="text-xs text-warning mt-0.5">This PO was auto-created from an approved PR. Fill in supplier details and confirm.</p>
              </div>
              <div className="p-5 space-y-4">
                {draftError && <div className="rounded-lg bg-destructive/10 border border-destructive/30 text-destructive text-sm px-3 py-2">{draftError}</div>}
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-sm font-medium">Supplier <span className="text-destructive">*</span></label>
                      {!draftSupplierEditing ? (
                        <button onClick={() => setDraftSupplierEditing(true)}
                          className="text-xs text-warning hover:text-warning/80 font-medium underline underline-offset-2">
                          Edit
                        </button>
                      ) : (
                        <button onClick={() => { setDraftSupplierEditing(false); setDraftSupplier(detail.supplierName ?? '') }}
                          className="text-xs text-muted-foreground hover:text-foreground">
                          Cancel
                        </button>
                      )}
                    </div>
                    <input
                      disabled={!draftSupplierEditing}
                      className={`w-full h-9 border rounded-md px-3 text-sm focus:outline-none focus:ring-1 focus:ring-ring transition-colors ${draftSupplierEditing ? 'bg-card' : 'bg-muted/40 text-foreground cursor-default select-none'}`}
                      placeholder="Supplier name" value={draftSupplier} onChange={e => setDraftSupplier(e.target.value)} />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium text-muted-foreground">Expected Arrival</label>
                    <input type="date" className="w-full h-9 border rounded-md px-3 text-sm focus:outline-none focus:ring-1 focus:ring-ring bg-card"
                      value={draftExpectedAt} onChange={e => setDraftExpectedAt(e.target.value)} />
                    {detail.request?.neededByDate && (
                      <p className="text-xs text-muted-foreground mt-1">Defaulted from the PR&apos;s needed-by date — adjust if needed.</p>
                    )}
                  </div>
                </div>
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Delivery Location</label>
                  <div className="relative">
                    <MapPin className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                    <select
                      className="w-full h-9 border rounded-md pl-8 pr-3 text-sm focus:outline-none focus:ring-1 focus:ring-ring bg-card"
                      value={deliveryLocationId} onChange={e => setDeliveryLocationId(e.target.value)}
                    >
                      <option value="">— Select location —</option>
                      {renderLocationOptions(locations, { topLevelOnly: true })}
                    </select>
                  </div>
                  {deliveryLocationId && (() => {
                    const loc = locations.find(l => l.id === deliveryLocationId)
                    return loc ? <p className="text-xs text-muted-foreground mt-1">Received by <span className="font-medium">{loc.managedBy === 'PURCHASING' ? 'Purchasing' : 'Warehouse'}</span> team</p> : null
                  })()}
                </div>

                {/* Shipping Route — optional transit stops between the supplier and the Delivery
                    Location above; each hop auto-chains into a Transfer once goods arrive. */}
                <div className="space-y-1.5">
                  <label className="text-sm font-medium text-muted-foreground">Shipping Route <span className="font-normal">(optional — routes goods through one or more transit stops before Delivery Location)</span></label>
                  {transitStopIds.length > 0 && (
                    <div className="space-y-1.5">
                      {transitStopIds.map((locId, idx) => {
                        const loc = locations.find(l => l.id === locId)
                        return (
                          <div key={locId} className="flex items-center gap-2 border rounded-md px-3 py-1.5 bg-card text-sm">
                            <span className="text-xs font-semibold text-muted-foreground w-4 shrink-0">{idx + 1}</span>
                            <span className="flex-1 truncate">{loc?.name ?? locId}</span>
                            <button type="button" disabled={idx === 0}
                              onClick={() => setTransitStopIds(ids => { const next = [...ids];[next[idx - 1], next[idx]] = [next[idx], next[idx - 1]]; return next })}
                              className="text-muted-foreground hover:text-foreground disabled:opacity-30 disabled:cursor-not-allowed px-1">↑</button>
                            <button type="button" disabled={idx === transitStopIds.length - 1}
                              onClick={() => setTransitStopIds(ids => { const next = [...ids];[next[idx + 1], next[idx]] = [next[idx], next[idx + 1]]; return next })}
                              className="text-muted-foreground hover:text-foreground disabled:opacity-30 disabled:cursor-not-allowed px-1">↓</button>
                            <button type="button" onClick={() => setTransitStopIds(ids => ids.filter(id => id !== locId))}
                              className="text-destructive hover:text-destructive/80 px-1"><X className="h-3.5 w-3.5" /></button>
                          </div>
                        )
                      })}
                      <p className="text-xs text-muted-foreground">
                        Final destination: <span className="font-medium">{locations.find(l => l.id === deliveryLocationId)?.name ?? '— select Delivery Location —'}</span>
                      </p>
                    </div>
                  )}
                  <select className="w-full h-9 border rounded-md px-3 text-sm focus:outline-none focus:ring-1 focus:ring-ring bg-card" value=""
                    onChange={e => { const v = e.target.value; if (v) setTransitStopIds(ids => [...ids, v]) }}>
                    <option value="">+ Add transit stop…</option>
                    {renderLocationOptions(locations, { excludeIds: new Set([deliveryLocationId, ...transitStopIds]), topLevelOnly: true })}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="text-sm font-medium text-muted-foreground">Notes</label>
                  <textarea className="w-full border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-ring bg-card resize-none"
                    rows={2} placeholder="Payment terms, delivery instructions…" value={draftNotes} onChange={e => setDraftNotes(e.target.value)} />
                </div>
                <div className="flex justify-end">
                  <button onClick={confirmDraft} disabled={draftSaving}
                    className="flex items-center gap-2 px-5 py-2 text-sm bg-primary text-primary-foreground rounded-lg hover:bg-primary-hover font-semibold disabled:opacity-50 transition-colors">
                    {draftSaving ? <><div className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> Saving…</> : 'Confirm & Send PO'}
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="rounded-lg border overflow-hidden">
            <div className="px-5 py-3 bg-muted/50 text-xs font-medium text-muted-foreground uppercase">Items Ordered</div>
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead className="border-b text-xs text-muted-foreground">
                <tr>
                  <th className="text-left px-5 py-2.5 font-medium">Item</th>
                  <th className="text-right px-5 py-2.5 font-medium">Ordered</th>
                  <th className="text-right px-5 py-2.5 font-medium">Received</th>
                  {!hidePrices && <th className="text-right px-5 py-2.5 font-medium">Price</th>}
                  {!hidePrices && <th className="text-right px-5 py-2.5 font-medium">Subtotal</th>}
                </tr>
              </thead>
              <tbody className="divide-y">
                {detail.items.map((it, i) => (
                  <tr key={i} className="hover:bg-muted/20">
                    <td className="px-5 py-3 font-medium">
                      {it.itemName}
                      {(it.inventoryRoom || it.inventoryCategory) && (
                        <p className="text-[11px] text-muted-foreground font-normal mt-0.5">
                          {it.inventoryRoom?.name}{it.inventoryRoom && it.inventoryCategory ? ' · ' : ''}{it.inventoryCategory?.name}
                        </p>
                      )}
                    </td>
                    <td className="px-5 py-3 text-right">{it.orderedQty} <span className="text-muted-foreground text-xs">{it.unit ?? ''}</span></td>
                    <td className="px-5 py-3 text-right">
                      <span className={it.receivedQty && it.receivedQty >= it.orderedQty ? 'text-success font-medium' : it.receivedQty ? 'text-warning' : 'text-muted-foreground'}>
                        {it.receivedQty ?? 0}
                      </span>
                      {it.unit && <span className="text-muted-foreground text-xs"> {it.unit}</span>}
                    </td>
                    {!hidePrices && <td className="px-5 py-3 text-right text-muted-foreground">{formatMoney(it.unitCost)}</td>}
                    {!hidePrices && <td className="px-5 py-3 text-right font-medium whitespace-nowrap">
                      {poLineDiscount(it) > 0 && (
                        <span className="block text-[11px] font-normal text-muted-foreground">
                          <span className="line-through">{formatMoney(it.orderedQty * it.unitCost)}</span>
                          <span className="text-success"> −{it.discountType === 'PERCENT' ? `${it.discountValue}%` : formatMoney(poLineDiscount(it))}</span>
                        </span>
                      )}
                      {formatMoney(poLineTotal(it))}
                    </td>}
                  </tr>
                ))}
              </tbody>
              {!hidePrices && (() => {
                const itemsSubtotal = detail.items.reduce((s, i) => s + poLineTotal(i), 0)
                const discountAmount = detail.discountType
                  ? Math.min(itemsSubtotal, detail.discountType === 'PERCENT' ? itemsSubtotal * ((detail.discountValue ?? 0) / 100) : (detail.discountValue ?? 0))
                  : 0
                const chargesTotal = detail.extraCharges?.reduce((s, c) => s + c.amount, 0) ?? 0
                const grandTotal = itemsSubtotal - discountAmount + chargesTotal
                const hasBreakdown = discountAmount > 0 || (detail.extraCharges && detail.extraCharges.length > 0)
                return (
                  <tfoot className="bg-muted/30 border-t">
                    {hasBreakdown && (
                      <>
                        <tr>
                          <td colSpan={4} className="px-5 py-2 text-sm text-muted-foreground text-right">Subtotal</td>
                          <td className="px-5 py-2 text-right text-muted-foreground">{formatMoney(itemsSubtotal)}</td>
                        </tr>
                        {discountAmount > 0 && (
                          <tr>
                            <td colSpan={4} className="px-5 py-2 text-sm text-muted-foreground text-right">
                              Discount{detail.discountType === 'PERCENT' ? ` (${detail.discountValue}%)` : ''}
                            </td>
                            <td className="px-5 py-2 text-right text-muted-foreground">-{formatMoney(discountAmount)}</td>
                          </tr>
                        )}
                        {detail.extraCharges?.map((c, i) => (
                          <tr key={i}>
                            <td colSpan={4} className="px-5 py-2 text-sm text-muted-foreground text-right">{c.label || 'Additional charge'}</td>
                            <td className="px-5 py-2 text-right text-muted-foreground">{formatMoney(c.amount)}</td>
                          </tr>
                        ))}
                      </>
                    )}
                    <tr>
                      <td colSpan={4} className="px-5 py-3 text-sm font-semibold text-right">Total</td>
                      <td className="px-5 py-3 text-right font-bold">{formatMoney(grandTotal)}</td>
                    </tr>
                  </tfoot>
                )
              })()}
            </table></div>
          </div>

          {(() => {
            const isOverdue = !!detail.expectedAt && !['RECEIVED', 'CANCELLED'].includes(detail.status) && new Date(detail.expectedAt) < new Date()
            return (
              <div className="space-y-2">
                {isOverdue && (
                  <div className="rounded-xl border border-warning/30 bg-warning/10 p-4 text-sm text-warning">
                    This PO is overdue — expected {formatDate(detail.expectedAt!)}
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Follow-ups</h3>
                  <button onClick={openFollowUpModal} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border rounded-lg hover:bg-muted transition-colors">
                    <Plus className="h-3.5 w-3.5" /> Log Follow-up
                  </button>
                </div>
                {detail.followUps.length === 0 ? (
                  <p className="text-sm text-muted-foreground/60 italic">No follow-ups logged yet.</p>
                ) : (
                  <div className="space-y-2">
                    {detail.followUps.map(f => {
                      const late = f.isEscalation && !!detail.expectedAt && new Date(f.createdAt) > new Date(detail.expectedAt)
                      return (
                        <div key={f.id} className="rounded-lg border p-3 text-sm">
                          <div className="flex items-start justify-between gap-3">
                            <p className="flex-1">{f.note}</p>
                            <button onClick={() => deleteFollowUp(f.id)} className="text-muted-foreground hover:text-destructive transition-colors shrink-0" title="Delete">
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                            {f.isEscalation && (
                              <StatusBadge tone={late ? 'destructive' : 'success'} size="sm">
                                Escalated {late ? '(late)' : '(on time)'}{f.escalatedTo?.name && ` → ${f.escalatedTo.name}`}
                              </StatusBadge>
                            )}
                            <span className="text-xs text-muted-foreground">by {f.createdBy.name ?? '—'} · {formatDate(f.createdAt, 'datetime')}</span>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })()}

          {detail.receipts.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Receipt History</h3>
              {detail.receipts.map(r => (
                <div key={r.id} className="rounded-lg border p-4">
                  <div className="flex items-center justify-between mb-2">
                    <p className="font-mono text-sm font-medium">{r.grNumber}</p>
                    <div className="flex items-center gap-3">
                      <div className="text-right">
                        <p className="text-xs text-muted-foreground">{formatDate(r.receivedAt)}</p>
                        {r.receiverName && <p className="text-xs text-muted-foreground mt-0.5">by {r.receiverName}</p>}
                      </div>
                      <button
                        onClick={() => window.open(`/print/goods-receipt/${r.id}`, '_blank')}
                        title="Print / download goods receipt"
                        className="flex items-center gap-1.5 text-xs border rounded-md px-2.5 py-1.5 hover:bg-muted transition-colors shrink-0"
                      >
                        <FileDown className="h-3 w-3" /> Goods Receipt
                      </button>
                    </div>
                  </div>
                  <div className="space-y-1">
                    {r.items.map((it, i) => {
                      const outcomeLabel: Record<string, string> = { ACCEPTED: 'Accepted', DAMAGED: 'Damaged', WRONG_ITEM: 'Wrong Item', REJECTED: 'Rejected', BACKORDERED: 'Backordered' }
                      const outcomeColor: Record<string, string> = { ACCEPTED: 'text-success', DAMAGED: 'text-destructive', WRONG_ITEM: 'text-destructive', REJECTED: 'text-destructive', BACKORDERED: 'text-warning' }
                      const outcome = it.outcome ?? it.condition
                      return (
                        <div key={i} className="flex items-center justify-between text-sm py-0.5">
                          <div>
                            <span>{it.itemName}</span>
                            {it.batch && <span className="ml-2 font-mono text-xs bg-muted px-1.5 py-0.5 rounded">{it.batch}</span>}
                          </div>
                          <div className="flex items-center gap-2 text-xs">
                            <span className="text-muted-foreground">{it.receivedQty}</span>
                            <span className={outcomeColor[outcome] ?? 'text-muted-foreground'}>{outcomeLabel[outcome] ?? outcome}</span>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
          {detail.status === 'CANCELLED' && detail.cancellationReason && (
            <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-4">
              <p className="text-sm font-semibold text-destructive mb-1">PO Cancelled</p>
              <p className="text-sm text-destructive">{detail.cancellationReason}</p>
              {detail.cancelledAt && (
                <p className="text-xs text-destructive mt-1.5">
                  {formatDate(detail.cancelledAt)}
                  {detail.cancelledByName && ` · by ${detail.cancelledByName}`}
                </p>
              )}
            </div>
          )}

          {detail.paymentRequests.length > 0 && !hidePrices && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Payment Requests</h3>
              {detail.paymentRequests.map(p => {
                const isCard = p.paymentMethod === 'CARD'
                return (
                <div key={p.id} className="rounded-xl border overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-3 bg-muted/30 border-b">
                    <div>
                      <p className="font-semibold text-base">{formatMoney(p.amount)}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {isCard ? 'Paid' : 'Requested'} {formatDate(p.createdAt)}{p.requestedBy?.name && ` · by ${p.requestedBy.name}`}
                      </p>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <StatusBadge tone={PAYMENT_STATUS_TONE[p.status === 'PAID' ? 'PAID' : p.status === 'REJECTED' ? 'REJECTED' : 'PENDING']} className="px-2.5 py-1">
                        {PAYMENT_STATUS_LABEL[p.status === 'PAID' ? 'PAID' : p.status === 'REJECTED' ? 'REJECTED' : 'PENDING']}
                      </StatusBadge>
                      {isCard && <span className="text-[10px] text-muted-foreground">Debit Paid</span>}
                    </div>
                  </div>
                  <div className="p-4 space-y-3">
                    {p.status === 'REJECTED' && p.rejectionReason && (
                      <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                        <span className="font-semibold">Rejected: </span>{p.rejectionReason}
                        {p.rejectedBy?.name && <span className="text-destructive"> · by {p.rejectedBy.name}</span>}
                      </div>
                    )}
                    {p.notes && <p className="text-sm text-muted-foreground">{p.notes}</p>}
                    <div className={p.status === 'PAID' && p.transferProofKeys.length > 0 ? 'grid grid-cols-2 gap-4' : ''}>
                      <div>
                        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1.5">Receipt{p.notePhotoKeys.length > 1 ? ` (${p.notePhotoKeys.length})` : ''}</p>
                        <div className="grid grid-cols-2 gap-2">
                          {p.notePhotoKeys.map((k, i) => (
                            <FilePreview key={i} src={k} alt={`Receipt ${i + 1}`} onClick={() => setPaymentPhotoView(k)}
                              className="w-full h-28 rounded-lg object-contain bg-muted/20 border cursor-zoom-in hover:opacity-90 transition-opacity" />
                          ))}
                        </div>
                      </div>
                      {p.status === 'PAID' && p.transferProofKeys.length > 0 && (
                        <div>
                          <p className="text-xs font-semibold text-success uppercase tracking-wide mb-1.5">Transfer Proof{p.transferProofKeys.length > 1 ? ` (${p.transferProofKeys.length})` : ''}</p>
                          <div className="grid grid-cols-2 gap-2">
                            {p.transferProofKeys.map((k, i) => (
                              <FilePreview key={i} src={k} alt={`Transfer proof ${i + 1}`} onClick={() => setPaymentPhotoView(k)}
                                className="w-full h-28 rounded-lg object-contain bg-muted/20 border cursor-zoom-in hover:opacity-90 transition-opacity" />
                            ))}
                          </div>
                          <p className="text-xs text-success mt-1.5">
                            Paid {p.paidAt && formatDate(p.paidAt)}{p.paidBy?.name && ` · by ${p.paidBy.name}`}
                          </p>
                          {p.paidNotes && (
                            <p className="text-xs text-muted-foreground mt-1.5 whitespace-pre-wrap">{p.paidNotes}</p>
                          )}
                        </div>
                      )}
                      {isCard && p.status === 'PAID' && (
                        <p className="text-xs text-success">
                          Debit Paid directly by {p.paidBy?.name ?? p.requestedBy?.name ?? 'purchasing'} — no bank transfer needed.
                        </p>
                      )}
                    </div>
                  </div>
                </div>
                )
              })}
            </div>
          )}

          {detail.reimbursements.length > 0 && !hidePrices && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Reimbursements</h3>
              {detail.reimbursements.map(r => (
                <div key={r.id} className="rounded-xl border overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-3 bg-muted/30 border-b">
                    <div>
                      <p className="font-semibold text-base">{formatMoney(r.amount)}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Requested {formatDate(r.createdAt)}{r.requestedBy?.name && ` · by ${r.requestedBy.name}`}
                      </p>
                    </div>
                    <StatusBadge tone={PAYMENT_STATUS_TONE[r.status === 'PAID' ? 'PAID' : 'PENDING']} className="px-2.5 py-1">
                      {PAYMENT_STATUS_LABEL[r.status === 'PAID' ? 'PAID' : 'PENDING']}
                    </StatusBadge>
                  </div>
                  <div className="p-4 space-y-3">
                    <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                      <div><p className="text-xs text-muted-foreground">Name</p><p className="font-medium">{r.requesterName}</p></div>
                      <div><p className="text-xs text-muted-foreground">Bank Name</p><p className="font-medium">{r.bankName}</p></div>
                      <div><p className="text-xs text-muted-foreground">Account Number</p><p className="font-medium font-mono">{r.accountNumber}</p></div>
                      <div><p className="text-xs text-muted-foreground">Account Holder Name</p><p className="font-medium">{r.accountHolderName}</p></div>
                    </div>
                    {r.notes && <p className="text-sm text-muted-foreground">{r.notes}</p>}
                    <div className={r.status === 'PAID' && r.transferProofKeys.length > 0 ? 'grid grid-cols-2 gap-4' : ''}>
                      <div>
                        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1.5">Receipt{r.notePhotoKeys.length > 1 ? ` (${r.notePhotoKeys.length})` : ''}</p>
                        <div className="grid grid-cols-2 gap-2">
                          {r.notePhotoKeys.map((k, i) => (
                            <FilePreview key={i} src={k} alt={`Receipt ${i + 1}`} onClick={() => setPaymentPhotoView(k)}
                              className="w-full h-28 rounded-lg object-contain bg-muted/20 border cursor-zoom-in hover:opacity-90 transition-opacity" />
                          ))}
                        </div>
                      </div>
                      {r.status === 'PAID' && r.transferProofKeys.length > 0 && (
                        <div>
                          <p className="text-xs font-semibold text-success uppercase tracking-wide mb-1.5">Transfer Proof{r.transferProofKeys.length > 1 ? ` (${r.transferProofKeys.length})` : ''}</p>
                          <div className="grid grid-cols-2 gap-2">
                            {r.transferProofKeys.map((k, i) => (
                              <FilePreview key={i} src={k} alt={`Transfer proof ${i + 1}`} onClick={() => setPaymentPhotoView(k)}
                                className="w-full h-28 rounded-lg object-contain bg-muted/20 border cursor-zoom-in hover:opacity-90 transition-opacity" />
                            ))}
                          </div>
                          <p className="text-xs text-success mt-1.5">
                            Paid {r.paidAt && formatDate(r.paidAt)}{r.paidBy?.name && ` · by ${r.paidBy.name}`}
                          </p>
                          {r.paidNotes && (
                            <p className="text-xs text-muted-foreground mt-1.5 whitespace-pre-wrap">{r.paidNotes}</p>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
          </div>{/* end left column */}

          {/* Right column — Timeline */}
          {detail && <POTimeline detail={detail} />}
        </div>
      )}

      {/* Transit Photo Modal */}
      {transitModal && detail && (
        <>
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50" onClick={() => setTransitModal(false)} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
            <div className="pointer-events-auto bg-card rounded-2xl shadow-2xl w-full max-w-md max-h-[92vh] flex flex-col overflow-hidden">
              <div className="flex items-center justify-between px-5 py-4 border-b shrink-0">
                <div>
                  <h3 className="font-semibold">Mark as In Delivery</h3>
                  <p className="text-xs text-muted-foreground mt-0.5">Dispatch photo is optional</p>
                </div>
                <button onClick={() => setTransitModal(false)} className="text-muted-foreground hover:text-foreground text-xl leading-none">×</button>
              </div>
              <div className="overflow-y-auto flex-1 min-h-0 p-5 space-y-4">
                {transitError && <div className="rounded-lg bg-destructive/10 border border-destructive/30 text-destructive text-sm px-3 py-2">{transitError}</div>}

                {transitPhoto ? (
                  <div className="relative space-y-3">
                    <img src={transitPhoto} alt="Dispatch proof" className="w-full rounded-xl object-cover max-h-64 border" />
                    <button onClick={() => { setTransitPhoto(null); setTransitPhotoMenuOpen(true) }}
                      className="w-full py-2 text-sm text-muted-foreground border rounded-lg hover:bg-muted transition-colors">
                      Replace photo
                    </button>
                    <PhotoSourceMenu open={transitPhotoMenuOpen} onClose={() => setTransitPhotoMenuOpen(false)} onFiles={files => { if (files[0]) handlePhotoFile(files[0]) }} />
                  </div>
                ) : (
                  <div className="relative">
                    <button onClick={() => setTransitPhotoMenuOpen(o => !o)} {...transitPhotoDropProps}
                      className={`w-full border-2 border-dashed rounded-xl py-10 flex flex-col items-center gap-3 transition-colors ${
                        isDraggingTransitPhoto ? 'border-warning bg-warning/10 text-warning' : 'text-muted-foreground hover:border-warning hover:text-warning'
                      }`}>
                      <div className="h-12 w-12 rounded-full bg-warning/10 flex items-center justify-center">
                        <Camera className="h-6 w-6 text-warning" />
                      </div>
                      <div className="text-center">
                        <p className="font-medium text-sm">{isDraggingTransitPhoto ? 'Drop to upload' : 'Take, upload, or drag photo (optional)'}</p>
                        <p className="text-xs mt-0.5">Packing slip, shipping label, or proof of dispatch — skip if you don't have one yet</p>
                      </div>
                    </button>
                    <PhotoSourceMenu open={transitPhotoMenuOpen} onClose={() => setTransitPhotoMenuOpen(false)} onFiles={files => { if (files[0]) handlePhotoFile(files[0]) }} />
                  </div>
                )}
              </div>
              <div className="flex justify-end gap-2 px-5 py-4 border-t shrink-0">
                <button onClick={() => setTransitModal(false)} className="px-4 py-2 text-sm border rounded-lg hover:bg-muted transition-colors">Cancel</button>
                <button onClick={confirmTransit} disabled={transitSaving}
                  className="flex items-center gap-2 px-5 py-2 text-sm bg-primary text-primary-foreground rounded-lg hover:bg-primary-hover disabled:opacity-40 font-semibold transition-colors">
                  {transitSaving ? <><div className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />Saving…</> : <><Upload className="h-3.5 w-3.5" />Confirm In Delivery</>}
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Transit Leg Dispatch/Receive Modal — acts on the PO's current auto-chained
          StockTransfer leg (see src/lib/purchasing/transitChain.ts) without leaving the PO. */}
      {legActionModal && (
        <>
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50" onClick={() => setLegActionModal(null)} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
            <div className="pointer-events-auto bg-card rounded-2xl shadow-2xl w-full max-w-md max-h-[92vh] flex flex-col overflow-hidden">
              <div className="flex items-center justify-between px-5 py-4 border-b shrink-0">
                <div>
                  <h3 className="font-semibold">
                    {legActionModal.action === 'dispatch'
                      ? `Send to ${legActionModal.leg.toLocation.name}`
                      : `Confirm Arrival at ${legActionModal.leg.toLocation.name}`}
                  </h3>
                  <p className="text-xs text-muted-foreground mt-0.5">{legActionModal.leg.fromLocation.name} → {legActionModal.leg.toLocation.name}</p>
                </div>
                <button onClick={() => setLegActionModal(null)} className="text-muted-foreground hover:text-foreground text-xl leading-none">×</button>
              </div>
              <div className="overflow-y-auto flex-1 min-h-0 p-5 space-y-4">
                {legError && <div className="rounded-lg bg-destructive/10 border border-destructive/30 text-destructive text-sm px-3 py-2">{legError}</div>}

                <div className="rounded-xl border divide-y">
                  {legActionModal.leg.items.map(it => (
                    <div key={it.id} className="flex items-center justify-between px-3 py-2 text-sm">
                      <span>{it.itemName}</span>
                      <span className="text-muted-foreground">{legActionModal.action === 'dispatch' ? it.requestedQty : it.dispatchedQty}</span>
                    </div>
                  ))}
                </div>

                {legActionModal.action === 'receive' && (
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Received By</label>
                    <input className="w-full border rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                      placeholder="Receiver name" value={legReceiverName} onChange={e => setLegReceiverName(e.target.value)} />
                  </div>
                )}

                {legPhoto ? (
                  <div className="relative space-y-3">
                    <img src={legPhoto} alt="Proof" className="w-full rounded-xl object-cover max-h-64 border" />
                    <button onClick={() => { setLegPhoto(null); setLegPhotoMenuOpen(true) }}
                      className="w-full py-2 text-sm text-muted-foreground border rounded-lg hover:bg-muted transition-colors">
                      Replace photo
                    </button>
                    <PhotoSourceMenu open={legPhotoMenuOpen} onClose={() => setLegPhotoMenuOpen(false)} onFiles={files => { if (files[0]) handleLegPhotoFile(files[0]) }} />
                  </div>
                ) : (
                  <div className="relative">
                    <button onClick={() => setLegPhotoMenuOpen(o => !o)} {...legPhotoDropProps}
                      className={`w-full border-2 border-dashed rounded-xl py-10 flex flex-col items-center gap-3 transition-colors ${
                        isDraggingLegPhoto ? 'border-success bg-success/10 text-success' : 'text-muted-foreground hover:border-success hover:text-success'
                      }`}>
                      <div className="h-12 w-12 rounded-full bg-success/10 flex items-center justify-center">
                        <Camera className="h-6 w-6 text-success" />
                      </div>
                      <div className="text-center">
                        <p className="font-medium text-sm">{isDraggingLegPhoto ? 'Drop to upload' : 'Take, upload, or drag photo'}</p>
                        <p className="text-xs mt-0.5">{legActionModal.action === 'dispatch' ? 'Proof of dispatch' : 'Proof of arrival'}</p>
                      </div>
                    </button>
                    <PhotoSourceMenu open={legPhotoMenuOpen} onClose={() => setLegPhotoMenuOpen(false)} onFiles={files => { if (files[0]) handleLegPhotoFile(files[0]) }} />
                  </div>
                )}
              </div>
              <div className="flex justify-end gap-2 px-5 py-4 border-t shrink-0">
                <button onClick={() => setLegActionModal(null)} className="px-4 py-2 text-sm border rounded-lg hover:bg-muted transition-colors">Cancel</button>
                <button onClick={submitLegAction} disabled={!legPhoto || legSaving}
                  className="flex items-center gap-2 px-5 py-2 text-sm bg-success text-success-foreground rounded-lg hover:bg-success/90 disabled:opacity-40 font-semibold transition-colors">
                  {legSaving
                    ? <><div className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />Saving…</>
                    : (legActionModal.action === 'dispatch' ? 'Confirm Dispatch' : 'Confirm Arrival')}
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Follow-up Modal */}
      {followUpModal && detail && (
        <>
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50" onClick={() => setFollowUpModal(false)} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
            <div className="pointer-events-auto bg-card rounded-2xl shadow-2xl w-full max-w-md">
              <div className="flex items-center justify-between px-5 py-4 border-b">
                <div>
                  <h3 className="font-semibold">Log Follow-up</h3>
                  <p className="text-xs text-muted-foreground mt-0.5">{detail.poNumber} · {detail.supplierName ?? 'No supplier'}</p>
                </div>
                <button onClick={() => setFollowUpModal(false)} className="text-muted-foreground hover:text-foreground text-xl leading-none">×</button>
              </div>
              <div className="p-5 space-y-4">
                {followUpError && <div className="rounded-lg bg-destructive/10 border border-destructive/30 text-destructive text-sm px-3 py-2">{followUpError}</div>}
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Note <span className="text-destructive">*</span></label>
                  <textarea
                    autoFocus
                    rows={3}
                    className="w-full border rounded-xl px-3 py-2.5 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-ring"
                    placeholder="e.g. Called supplier, dispatch promised by Friday…"
                    value={followUpNote}
                    onChange={e => setFollowUpNote(e.target.value)}
                  />
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={followUpIsEscalation} onChange={e => setFollowUpIsEscalation(e.target.checked)} />
                  This is an escalation
                </label>
                {followUpIsEscalation && (
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Escalate to (optional)</label>
                    <select
                      className="w-full h-10 border rounded-lg px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                      value={followUpEscalatedToId}
                      onChange={e => setFollowUpEscalatedToId(e.target.value)}
                    >
                      <option value="">— None —</option>
                      {escalationTargets.map(u => <option key={u.id} value={u.id}>{u.name ?? u.id}</option>)}
                    </select>
                  </div>
                )}
              </div>
              <div className="flex justify-end gap-2 px-5 py-4 border-t">
                <button onClick={() => setFollowUpModal(false)} className="px-4 py-2 text-sm border rounded-lg hover:bg-muted transition-colors">Cancel</button>
                <button onClick={saveFollowUp} disabled={!followUpNote.trim() || followUpSaving}
                  className="flex items-center gap-2 px-5 py-2 text-sm bg-primary text-primary-foreground rounded-lg hover:bg-primary-hover disabled:opacity-40 font-semibold transition-colors">
                  {followUpSaving ? <><div className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />Saving…</> : 'Save'}
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Cancel Modal */}
      {cancelModal && detail && (
        <>
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50" onClick={() => setCancelModal(false)} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
            <div className="pointer-events-auto bg-card rounded-2xl shadow-2xl w-full max-w-md">
              <div className="flex items-center justify-between px-5 py-4 border-b">
                <div>
                  <h3 className="font-semibold">Cancel Purchase Order</h3>
                  <p className="text-xs text-muted-foreground mt-0.5">{detail.poNumber} · {detail.supplierName ?? 'No supplier'}</p>
                </div>
                <button onClick={() => setCancelModal(false)} className="text-muted-foreground hover:text-foreground text-xl leading-none">×</button>
              </div>
              <div className="p-5 space-y-4">
                {cancelError && <div className="rounded-lg bg-destructive/10 border border-destructive/30 text-destructive text-sm px-3 py-2">{cancelError}</div>}
                <div className="rounded-lg bg-warning/10 border border-warning/30 px-4 py-3 text-sm text-warning">
                  This action cannot be undone. The PO will be permanently marked as cancelled.
                </div>
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Reason for cancellation <span className="text-destructive">*</span></label>
                  <textarea
                    autoFocus
                    rows={3}
                    className="w-full border rounded-xl px-3 py-2.5 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-destructive"
                    placeholder="e.g. Supplier unable to fulfil, budget reallocation, duplicate order…"
                    value={cancelReason}
                    onChange={e => setCancelReason(e.target.value)}
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 px-5 py-4 border-t">
                <button onClick={() => setCancelModal(false)} className="px-4 py-2 text-sm border rounded-lg hover:bg-muted transition-colors">Go back</button>
                <button onClick={cancelPO} disabled={!cancelReason.trim() || cancelSaving}
                  className="flex items-center gap-2 px-5 py-2 text-sm bg-destructive text-destructive-foreground rounded-lg hover:bg-destructive/90 disabled:opacity-40 font-semibold transition-colors">
                  {cancelSaving ? <><div className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />Cancelling…</> : 'Cancel PO'}
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Edit PO Modal — same fields as Create PO, since this is meant to be a full CRUD edit, not a 3-field patch */}
      {editPOModal && detail && (
        <>
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50" onClick={() => setEditPOModal(false)} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
            <div className="pointer-events-auto bg-card rounded-2xl shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col">
              <div className="flex items-center justify-between px-5 py-4 border-b shrink-0">
                <div>
                  <h3 className="font-semibold">Edit PO</h3>
                  <p className="text-xs text-muted-foreground mt-0.5">{detail.poNumber} · {detail.supplierName ?? 'No supplier'}</p>
                </div>
                <button onClick={() => setEditPOModal(false)} className="text-muted-foreground hover:text-foreground text-xl leading-none">×</button>
              </div>
              <div className="p-5 space-y-4 overflow-y-auto">
                {editPOError && <div className="rounded-lg bg-destructive/10 border border-destructive/30 text-destructive text-sm px-3 py-2">{editPOError}</div>}
                {renderOrderFormFields(poFinancialsLocked(detail))}
              </div>
              <div className="flex justify-end gap-2 px-5 py-4 border-t shrink-0">
                <button onClick={() => setEditPOModal(false)} className="px-4 py-2 text-sm border rounded-lg hover:bg-muted transition-colors">Cancel</button>
                <button onClick={submitEditPO} disabled={editPOSaving}
                  className="flex items-center gap-2 px-5 py-2 text-sm bg-primary text-primary-foreground rounded-lg hover:bg-primary-hover disabled:opacity-40 font-semibold transition-colors">
                  {editPOSaving ? <><div className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />Saving…</> : 'Save Changes'}
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Request Payment Modal */}
      {paymentModal && detail && (
        <>
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50" onClick={() => setPaymentModal(false)} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
            <div className="pointer-events-auto bg-card rounded-2xl shadow-2xl w-full max-w-md">
              <div className="flex items-center justify-between px-5 py-4 border-b">
                <div>
                  <h3 className="font-semibold">{paymentEditId ? 'Edit ' : ''}{paymentMode === 'DIRECT' ? 'Debit Paid' : 'Request Payment'}</h3>
                  <p className="text-xs text-muted-foreground mt-0.5">{detail.poNumber} · {detail.supplierName ?? 'No supplier'}</p>
                </div>
                <button onClick={() => setPaymentModal(false)} className="text-muted-foreground hover:text-foreground text-xl leading-none">×</button>
              </div>
              <div className="p-5 space-y-4">
                {paymentMode === 'DIRECT' && (
                  <div className="rounded-lg bg-success/10 border border-success/30 px-3 py-2.5 text-sm text-success">
                    Use this when purchasing already paid via debit. This will be recorded as paid immediately — finance is just notified, no approval needed.
                  </div>
                )}
                {paymentError && <div className="rounded-lg bg-destructive/10 border border-destructive/30 text-destructive text-sm px-3 py-2">{paymentError}</div>}

                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Amount <span className="text-destructive">*</span></label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">Rp</span>
                    <input type="text" inputMode="numeric" autoFocus
                      className="w-full h-10 border rounded-lg pl-9 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                      placeholder="e.g. 1.500.000"
                      value={paymentAmount ? new Intl.NumberFormat('id-ID').format(Number(paymentAmount)) : ''}
                      onChange={e => setPaymentAmount(e.target.value.replace(/\D/g, ''))} />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Receipt <span className="text-destructive">*</span></label>
                  <p className="text-xs text-muted-foreground">JPG, PNG, or PDF — you can attach more than one file</p>
                  <MultiFilePicker files={paymentPhotos} onChange={setPaymentPhotos} />
                </div>

                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Receipt Date</label>
                  <input type="date"
                    className="w-full h-10 border rounded-lg px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                    value={paymentNotaDate} onChange={e => setPaymentNotaDate(e.target.value)} />
                </div>

                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Notes</label>
                  <textarea rows={2}
                    className="w-full border rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-ring"
                    placeholder="Payment terms, urgency, etc. (optional)"
                    value={paymentNotes} onChange={e => setPaymentNotes(e.target.value)} />
                </div>

                <p className="text-xs text-muted-foreground">
                  {paymentMode === 'DIRECT' ? 'Paid by' : 'Requested by'} <span className="font-medium text-foreground">{session?.user?.name ?? 'You'}</span>
                </p>
              </div>
              <div className="flex justify-end gap-2 px-5 py-4 border-t">
                <button onClick={() => setPaymentModal(false)} className="px-4 py-2 text-sm border rounded-lg hover:bg-muted transition-colors">Cancel</button>
                <button onClick={submitPaymentRequest} disabled={!paymentAmount || paymentPhotos.length === 0 || paymentSaving}
                  className={`flex items-center gap-2 px-5 py-2 text-sm rounded-lg disabled:opacity-40 font-semibold transition-colors ${paymentMode === 'DIRECT' ? 'bg-success hover:bg-success/90 text-success-foreground' : 'bg-primary hover:bg-primary-hover text-primary-foreground'}`}>
                  {paymentSaving
                    ? <><div className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />Saving…</>
                    : paymentMode === 'DIRECT' ? <><CheckCircle2 className="h-3.5 w-3.5" />Mark as Paid</> : <><Wallet className="h-3.5 w-3.5" />Send to Finance</>}
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {paymentPhotoView && (
        <PhotoLightbox photoKey={paymentPhotoView} onClose={() => setPaymentPhotoView(null)} />
      )}

      {/* Reimbursement Modal */}
      {reimburseModal && detail && (
        <>
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50" onClick={() => setReimburseModal(false)} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
            <div className="pointer-events-auto bg-card rounded-2xl shadow-2xl w-full max-w-md max-h-[92vh] overflow-y-auto">
              <div className="flex items-center justify-between px-5 py-4 border-b">
                <div>
                  <h3 className="font-semibold">{reimburseEditId ? 'Edit Reimbursement' : 'Reimburse'}</h3>
                  <p className="text-xs text-muted-foreground mt-0.5">{detail.poNumber} · {detail.supplierName ?? 'No supplier'}</p>
                </div>
                <button onClick={() => setReimburseModal(false)} className="text-muted-foreground hover:text-foreground text-xl leading-none">×</button>
              </div>
              <div className="p-5 space-y-4">
                {reimburseError && <div className="rounded-lg bg-destructive/10 border border-destructive/30 text-destructive text-sm px-3 py-2">{reimburseError}</div>}

                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Amount <span className="text-destructive">*</span></label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">Rp</span>
                    <input type="text" inputMode="numeric" autoFocus
                      className="w-full h-10 border rounded-lg pl-9 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                      placeholder="e.g. 1.500.000"
                      value={reimburseAmount ? new Intl.NumberFormat('id-ID').format(Number(reimburseAmount)) : ''}
                      onChange={e => setReimburseAmount(e.target.value.replace(/\D/g, ''))} />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Name <span className="text-destructive">*</span></label>
                  <input
                    className="w-full h-10 border rounded-lg px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                    placeholder="Requester's full name"
                    value={reimburseRequesterName} onChange={e => setReimburseRequesterName(e.target.value)} />
                </div>

                <div className="space-y-1.5">
                  <ReimburseAccountCombobox
                    accounts={reimburseAccounts}
                    onPick={a => {
                      setReimburseBankName(a.bankName); setReimburseAccountNumber(a.accountNumber); setReimburseAccountHolderName(a.accountHolderName)
                      setReimburseSaveAccount(false)
                    }}
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Bank Name <span className="text-destructive">*</span></label>
                    <input
                      className="w-full h-10 border rounded-lg px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                      placeholder="e.g. BCA, Mandiri"
                      value={reimburseBankName} onChange={e => setReimburseBankName(e.target.value)} />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Account Number <span className="text-destructive">*</span></label>
                    <input
                      className="w-full h-10 border rounded-lg px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                      placeholder="e.g. 1234567890"
                      value={reimburseAccountNumber} onChange={e => setReimburseAccountNumber(e.target.value)} />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Account Holder Name <span className="text-destructive">*</span></label>
                  <input
                    className="w-full h-10 border rounded-lg px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                    placeholder="Name on the bank account"
                    value={reimburseAccountHolderName} onChange={e => setReimburseAccountHolderName(e.target.value)} />
                </div>

                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input type="checkbox" checked={reimburseSaveAccount} onChange={e => setReimburseSaveAccount(e.target.checked)} />
                  Save this account for future reimbursements
                </label>

                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Receipt <span className="text-destructive">*</span></label>
                  <p className="text-xs text-muted-foreground">JPG, PNG, or PDF — you can attach more than one file</p>
                  <MultiFilePicker files={reimbursePhotos} onChange={setReimbursePhotos} />
                </div>

                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Receipt Date</label>
                  <input type="date"
                    className="w-full h-10 border rounded-lg px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                    value={reimburseNotaDate} onChange={e => setReimburseNotaDate(e.target.value)} />
                </div>

                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Notes</label>
                  <textarea rows={2}
                    className="w-full border rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-ring"
                    placeholder="What is this reimbursement for? (optional)"
                    value={reimburseNotes} onChange={e => setReimburseNotes(e.target.value)} />
                </div>

                <p className="text-xs text-muted-foreground">
                  Requested by <span className="font-medium text-foreground">{session?.user?.name ?? 'You'}</span>
                </p>
              </div>
              <div className="flex justify-end gap-2 px-5 py-4 border-t">
                <button onClick={() => setReimburseModal(false)} className="px-4 py-2 text-sm border rounded-lg hover:bg-muted transition-colors">Cancel</button>
                <button onClick={submitReimbursement}
                  disabled={!reimburseAmount || reimbursePhotos.length === 0 || !reimburseRequesterName.trim() || !reimburseBankName.trim() || !reimburseAccountNumber.trim() || !reimburseAccountHolderName.trim() || reimburseSaving}
                  className="flex items-center gap-2 px-5 py-2 text-sm bg-primary text-primary-foreground rounded-lg hover:bg-primary-hover disabled:opacity-40 font-semibold transition-colors">
                  {reimburseSaving
                    ? <><div className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />Saving…</>
                    : <><Banknote className="h-3.5 w-3.5" />Send to Finance</>}
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Receive Modal */}
      {receiveModal && detail && (
        <>
          <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50" onClick={() => setReceiveModal(false)} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
            <div className="pointer-events-auto bg-card rounded-2xl shadow-2xl w-full max-w-xl max-h-[92vh] flex flex-col overflow-hidden">

              {/* Header */}
              <div className="flex items-start justify-between px-6 py-5 border-b shrink-0">
                <div>
                  <h3 className="font-bold text-lg">Receive Items</h3>
                  <p className="text-xs text-muted-foreground mt-0.5">{detail.poNumber} · {detail.supplierName}</p>
                </div>
                <button onClick={() => setReceiveModal(false)} className="text-muted-foreground hover:text-foreground mt-0.5">
                  <X className="h-5 w-5" />
                </button>
              </div>

              {/* Body */}
              <div className="overflow-y-auto flex-1 min-h-0 px-6 py-5 space-y-6">
                {receiveError && (
                  <div className="rounded-lg bg-destructive/10 border border-destructive/30 text-destructive text-sm px-4 py-2.5">{receiveError}</div>
                )}

                {/* Location + Receiver */}
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-sm font-semibold">{detail.transitStops && detail.transitStops.length > 0 ? 'Receiving At (transit stop)' : 'Delivery Location'}</label>
                    <div className="w-full border rounded-xl px-3 py-2.5 text-sm bg-muted/40 text-foreground">
                      {locations.find(l => l.id === receiveLocation)?.name ?? '—'}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-sm font-semibold">Received By</label>
                    <input className="w-full border rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                      placeholder="Receiver name"
                      value={receiverName} onChange={e => setReceiverName(e.target.value)} />
                  </div>
                </div>

                {/* Items */}
                <div className="space-y-2">
                  <label className="text-sm font-semibold">Items Received</label>
                  <div className="space-y-3">
                    {receiveLines.map((line, i) => (
                      <div key={i} className="rounded-xl border bg-muted/50 p-4 space-y-3">
                        {/* Item name + qty */}
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-sm">{line.itemName}</span>
                          <div className="flex items-center gap-1.5">
                            <input type="number" min={0}
                              className="w-16 border rounded-lg px-2 py-1 text-sm text-center font-semibold focus:outline-none focus:ring-2 focus:ring-ring"
                              value={line.receivedQty}
                              onChange={e => setReceiveLines(l => l.map((li, idx) => idx !== i ? li : { ...li, receivedQty: Number(e.target.value) }))} />
                            {line.unit && <span className="text-xs font-medium text-muted-foreground">{line.unit}</span>}
                            <span className="text-xs text-muted-foreground">/ {line.orderedQty} {line.unit ?? ''}</span>
                          </div>
                        </div>
                        {/* Actual unit cost + expiry — price hidden from price-blind roles (keeps the PO price) */}
                        <div className="grid grid-cols-2 gap-3">
                          {!hidePrices && <div className="space-y-1">
                            <label className="text-xs text-muted-foreground font-medium">Actual Price / {line.unit ?? 'unit'} <span className="text-primary">*</span></label>
                            <input type="number" min={0} step="any"
                              className="w-full border rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-ring text-right"
                              value={line.unitCost}
                              onChange={e => setReceiveLines(l => l.map((li, idx) => idx !== i ? li : { ...li, unitCost: Number(e.target.value) }))} />
                          </div>}
                          <div className="space-y-1">
                            <label className="text-xs text-muted-foreground font-medium">Exp. Date</label>
                            <input type="date" className="w-full border rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
                              value={line.expiryDate}
                              onChange={e => setReceiveLines(l => l.map((li, idx) => idx !== i ? li : { ...li, expiryDate: e.target.value }))} />
                          </div>
                        </div>
                        {/* Outcome + Batch */}
                        <div className="grid grid-cols-2 gap-3">
                          <div className="space-y-1">
                            <label className="text-xs text-muted-foreground font-medium">Outcome</label>
                            <select className="w-full border rounded-lg px-2.5 py-1.5 text-xs bg-card focus:outline-none focus:ring-2 focus:ring-ring"
                              value={line.outcome}
                              onChange={e => setReceiveLines(l => l.map((li, idx) => idx !== i ? li : { ...li, outcome: e.target.value }))}>
                              <option value="ACCEPTED">Accepted</option>
                              <option value="DAMAGED">Damaged</option>
                              <option value="WRONG_ITEM">Wrong Item</option>
                              <option value="REJECTED">Rejected</option>
                              <option value="BACKORDERED">Backordered</option>
                            </select>
                          </div>
                          <div className="space-y-1">
                            <label className="text-xs text-muted-foreground font-medium">Batch / Lot No.</label>
                            <input type="text" placeholder="e.g. LOT-2025-001"
                              className="w-full border rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
                              value={line.batch}
                              onChange={e => setReceiveLines(l => l.map((li, idx) => idx !== i ? li : { ...li, batch: e.target.value }))} />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Receipt photo */}
                <div className="space-y-2">
                  <label className="text-sm font-semibold">Receipt Photo <span className="text-destructive">*</span></label>
                  {receivePhoto ? (
                    <div className="relative space-y-2">
                      <img src={receivePhoto} alt="Receipt proof" className="w-full rounded-xl object-cover max-h-52 border" />
                      <button onClick={() => { setReceivePhoto(null); setReceivePhotoMenuOpen(true) }}
                        className="w-full py-1.5 text-xs text-muted-foreground border rounded-lg hover:bg-muted transition-colors">
                        Replace photo
                      </button>
                      <PhotoSourceMenu open={receivePhotoMenuOpen} onClose={() => setReceivePhotoMenuOpen(false)} onFiles={files => { if (files[0]) handleReceivePhotoFile(files[0]) }} />
                    </div>
                  ) : (
                    <div className="relative">
                      <button onClick={() => setReceivePhotoMenuOpen(o => !o)} {...receivePhotoDropProps}
                        className={`w-full border-2 border-dashed rounded-xl py-8 flex flex-col items-center gap-2.5 transition-colors ${
                          isDraggingReceivePhoto ? 'border-success bg-success/10 text-success' : 'text-muted-foreground hover:border-success hover:text-success'
                        }`}>
                        <div className="h-10 w-10 rounded-full bg-success/10 flex items-center justify-center">
                          <Camera className="h-5 w-5 text-success" />
                        </div>
                        <div className="text-center">
                          <p className="font-medium text-sm">{isDraggingReceivePhoto ? 'Drop to upload' : 'Take, upload, or drag photo'}</p>
                          <p className="text-xs mt-0.5">Photo of the goods, packaging, or condition on arrival</p>
                        </div>
                      </button>
                      <PhotoSourceMenu open={receivePhotoMenuOpen} onClose={() => setReceivePhotoMenuOpen(false)} onFiles={files => { if (files[0]) handleReceivePhotoFile(files[0]) }} />
                    </div>
                  )}
                </div>

                {/* Notes */}
                <div className="space-y-1.5">
                  <label className="text-sm font-semibold">Notes</label>
                  <textarea className="w-full border rounded-xl px-3 py-2.5 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-ring" rows={2}
                    placeholder="Additional notes…"
                    value={receiveNotes} onChange={e => setReceiveNotes(e.target.value)} />
                </div>
              </div>

              {/* Footer */}
              <div className="flex justify-end gap-2 px-6 py-4 border-t shrink-0">
                <button onClick={() => setReceiveModal(false)} className="px-4 py-2 text-sm border rounded-xl hover:bg-muted transition-colors">Cancel</button>
                <button onClick={submitReceive} disabled={receiveSaving}
                  className="flex items-center gap-2 px-5 py-2 text-sm bg-success text-success-foreground rounded-xl hover:bg-success/90 disabled:opacity-40 font-semibold transition-colors">
                  {receiveSaving
                    ? <><div className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />Saving…</>
                    : 'Confirm Receipt'}
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Get Receive Link Modal */}
      {receiveLinkModal && detail && (
        <>
          <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50" onClick={() => setReceiveLinkModal(false)} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
            <div className="pointer-events-auto bg-card rounded-2xl shadow-2xl w-full max-w-md">
              <div className="flex items-center justify-between p-5 border-b">
                <h3 className="font-bold text-lg">Crew Receive Link</h3>
                <button onClick={() => setReceiveLinkModal(false)}><X className="h-5 w-5 text-muted-foreground" /></button>
              </div>
              <div className="p-5 space-y-4">
                <p className="text-sm text-muted-foreground">
                  Send this link to the vessel crew (e.g. via WhatsApp) — they can confirm receipt of the items on this PO directly without logging in to the ERP. Valid for 14 days.
                </p>
                {receiveLinkError && <div className="text-sm text-destructive bg-destructive/10 rounded px-3 py-2">{receiveLinkError}</div>}
                {receiveLinkLoading ? (
                  <div className="text-sm text-muted-foreground py-4 text-center">Creating link…</div>
                ) : receiveLink && (
                  <>
                    <div className="border rounded-md px-3 py-2.5 text-sm font-mono bg-muted/30 break-all">{receiveLink}</div>
                    <div className="flex gap-2">
                      <button
                        onClick={() => { navigator.clipboard.writeText(receiveLink); setReceiveLinkCopied(true); setTimeout(() => setReceiveLinkCopied(false), 2000) }}
                        className="flex-1 px-4 py-2 text-sm border rounded-md hover:bg-muted font-medium">
                        {receiveLinkCopied ? 'Copied!' : 'Copy Link'}
                      </button>
                      <a
                        href={`https://wa.me/?text=${encodeURIComponent(`Tolong konfirmasi penerimaan barang ${detail?.poNumber ?? ''} di sini: ${receiveLink}`)}`}
                        target="_blank" rel="noopener noreferrer"
                        className="flex-1 px-4 py-2 text-sm bg-success text-success-foreground rounded-md hover:bg-success/90 font-medium text-center">
                        Share via WhatsApp
                      </a>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
