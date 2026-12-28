'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { useSession } from 'next-auth/react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Separator } from '@/components/ui/separator'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Skeleton } from '@/components/ui/skeleton'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DialogFooter } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  FileText, Search, X, Loader2, CheckCircle2, XCircle, Clock,
  TrendingUp, AlertCircle, Check, Ban,
  Receipt, Building2, User, Ship, Calendar, Download, UserCheck, RotateCw,
  FilePlus, Eye, CreditCard, ArrowLeftRight, Banknote, Link2, Copy,
} from 'lucide-react'
import { toast } from 'sonner'
import { compressImage } from '@/lib/compressImage'
import { extFromDataUrl, readUploadFile } from '@/lib/fileUpload'
import { FilePreview } from '@/components/ui/file-preview'
import { useFileDrop } from '@/hooks/useFileDrop'
import TripSheet from './TripSheet'
import { getAgentCommissionPct } from '@/lib/agent-commission'
import { formatDate, formatMoney, formatNumber } from '@/lib/format'
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge'
import CreateFlywireLinkDialog, { partLabel } from '@/components/finance/flywire/CreateFlywireLinkDialog'
import { ServiceInvoiceDetail } from '@/components/service-invoices/ServiceInvoiceDetail'
import type { ServiceInvoiceStatusValue } from '@/lib/service-invoice-shared'

interface Bank {
  id: string
  name: string
  bankAddress: string | null
  swiftCode: string | null
  beneficiaryName: string | null
  idrAccount: string | null
  usdAccount: string | null
  address: string | null
  isActive: boolean
}

interface Payment {
  id: string
  invoiceNumber: string
  bookingId: string
  paymentType: string
  paymentMethod: string | null
  amount: number
  previouslyPaid: number
  currency: string
  exchangeRate: number | null
  status: string
  notes: string | null
  proofOfTransfer: string | null
  proofOfTransferExtra?: string[]
  hasProof?: boolean
  changeProofNote?: string | null
  hasChangeProof?: boolean
  billToType: string | null
  showNetAmount: boolean
  showCommissionNote: boolean
  bankId: string | null
  paymentLink: string | null
  submittedByName: string | null
  confirmedBy: string | null
  confirmedAt: string | null
  createdAt: string
  paymentDate?: string | null
  hasDocument?: boolean
  parentPaymentId?: string | null
  parentPayment?: { invoiceNumber: string } | null
  history?: Array<{ id: string; amount: number; paymentDate: string | null; createdAt: string; status: string; currency: string; exchangeRate: number | null }>
  booking: {
    bookingCode: string
    totalPrice: number
    discount: number
    discountType?: string | null
    discountValue?: number | null
    showDiscountOnInvoice?: boolean | null
    depositPaid: number
    services: { price: number; quantity: number }[]
    startDate: string
    endDate: string
    destination: string | null
    tripType: string
    tripNumber?: number | null
    source: string | null
    useB2BCommission?: boolean | null
    salesperson: string | null
    depositDueDate: string | null
    finalDueDate: string | null
    currency: string
    exchangeRate: number | null
    customer: { name: string; email: string | null; phone: string | null }
    yacht: { name: string; model: string | null } | null
    openTrip: { title: string; destination: string; tripNumber?: number | null; endDate?: string } | null
    agent: { name: string; commissionOpenTrip: number | null; commissionPrivateCharter: number | null; commissionB2B?: number | null } | null
    clawbackEntries: { amount: number }[]
  }
}

const STATUS_CONFIG: Record<string, { label: string; tone: StatusTone; icon: React.ElementType }> = {
  requested:            { label: 'Needs Invoice',    tone: 'info',        icon: FilePlus },
  invoice_ready:        { label: 'Invoice Ready',    tone: 'primary',     icon: FileText },
  pending_confirmation: { label: 'Proof Submitted',  tone: 'warning',     icon: Clock },
  confirmed:            { label: 'Confirmed',        tone: 'success',     icon: CheckCircle2 },
  rejected:             { label: 'Rejected',         tone: 'destructive', icon: XCircle },
  cancelled:            { label: 'Cancelled',        tone: 'neutral',     icon: XCircle },
  refunded:             { label: 'Refunded',         tone: 'info',        icon: XCircle },
}

/** Additional Services invoice (src/components/service-invoices) — listed in its own tab here. */
type ServiceInvoiceRow = {
  id: string
  invoiceNumber: string
  bookingId: string
  status: ServiceInvoiceStatusValue
  currency: string
  total: number
  paymentMethod: string | null
  paymentLink: string | null
  createdByName: string | null
  confirmedByName: string | null
  createdAt: string
  items: { name: string }[]
  booking: {
    bookingCode: string
    tripType: string
    customer: { name: string }
    agent: { name: string } | null
    yacht: { name: string; model: string | null } | null
    openTrip: { title: string; yacht: { name: string } | null } | null
  }
}

/** Service invoice status → the Payments status it lines up with (drafts stay with Sales). */
const SERVICE_TO_PAYMENT_STATUS: Partial<Record<ServiceInvoiceStatusValue, string>> = {
  requested: 'requested', issued: 'invoice_ready', pending_confirmation: 'pending_confirmation', paid: 'confirmed', cancelled: 'cancelled',
}

type PaymentSource = 'all' | 'booking' | 'service'

/** One line of the list — a charter payment or an Additional Services invoice. */
type ListRow =
  | { kind: 'booking'; id: string; status: string; createdAt: string; vessel: string | null; p: Payment }
  | { kind: 'service'; id: string; status: string; createdAt: string; vessel: string | null; s: ServiceInvoiceRow }

const serviceTrip = (s: ServiceInvoiceRow) =>
  s.booking.tripType === 'OPEN_TRIP' ? (s.booking.openTrip?.title ?? s.booking.openTrip?.yacht?.name ?? null) : (s.booking.yacht?.name ?? null)

const CONVERT_CURRENCIES = ['EUR', 'IDR', 'SGD', 'AUD', 'GBP'] as const


/** Total price net of agent commission and clawback. Commission applies only to the TRIP portion (price excl. additional services). */
function netOfCommission(booking: {
  totalPrice: number; discount: number; tripType: string
  services: { price: number; quantity: number }[]
  agent: { commissionOpenTrip: number | null; commissionPrivateCharter: number | null } | null
  source?: string | null
  clawbackEntries?: { amount: number }[]
}, commPct: number) {
  return commissionBreakdown(booking, commPct).net
}

/** Published total → clawback → agent commission → net, for showing the deduction lines. */
function commissionBreakdown(booking: Parameters<typeof netOfCommission>[0], commPct: number) {
  const svcTotal = booking.services.reduce((s, x) => s + x.price * (x.quantity ?? 1), 0)
  // totalPrice is already net of discount (see BookingWizard: total = max(0, base - discountAmt) + services)
  const trip = Math.max(0, booking.totalPrice - svcTotal)
  // Clawback entries auto-deducted for this booking are stored as negative amounts. Only
  // surfaced when commission itself is being applied (commPct > 0, i.e. the "net" view) —
  // a "Published" total shouldn't leak this internal agent/company ledger detail either.
  const clawbackAmt = commPct > 0
    ? Math.abs((booking.clawbackEntries ?? []).reduce((s, e) => s + Math.min(0, e.amount), 0))
    : 0
  const commAmt = commPct > 0 ? Math.max(0, trip - clawbackAmt) * commPct / 100 : 0
  return { published: booking.totalPrice, clawbackAmt, commAmt, net: trip - clawbackAmt - commAmt + svcTotal }
}

export default function Payments({ deepLinkId, onDeepLinkHandled }: { deepLinkId?: string | null; onDeepLinkHandled?: () => void } = {}) {
  const { data: session } = useSession()
  const userRole = session?.user?.role ?? ''
  const isFinance = userRole === 'FINANCE' || userRole === 'ADMIN'

  const [payments, setPayments] = useState<Payment[]>([])
  const [loading, setLoading]   = useState(true)
  const [search, setSearch]     = useState('')
  const [filter, setFilter]     = useState<'all' | 'requested' | 'invoice_ready' | 'pending_confirmation' | 'confirmed' | 'rejected' | 'cancelled' | 'refunded'>('all')
  const [vesselFilter, setVesselFilter] = useState<string>('all')
  const [dateFrom,     setDateFrom]     = useState<string>('')
  const [dateTo,       setDateTo]       = useState<string>('')
  const [selected, setSelected] = useState<Payment | null>(null)
  const [acting, setActing]     = useState(false)
  const [rejectNotes, setRejectNotes]   = useState('')
  const [showRejectInput, setShowRejectInput] = useState(false)
  const [proofPreview, setProofPreview] = useState<string | null>(null)
  const [proofLoading, setProofLoading] = useState(false)
  const [tableView,    setTableView]    = useState<'payments' | 'refunds' | 'trip-sheet'>('payments')
  // Booking (charter) invoices vs Additional Services invoices — "All" shows both in one list.
  const [source,       setSource]       = useState<PaymentSource>('all')
  const [svcInvoices,  setSvcInvoices]  = useState<ServiceInvoiceRow[]>([])
  const [svcOpenId,    setSvcOpenId]    = useState<string | null>(null)
  const [svcLoaded,    setSvcLoaded]    = useState(false)
  const [svcLinkDone,  setSvcLinkDone]  = useState<string | null>(null)

  /* generate invoice */
  const [genInvSaving,       setGenInvSaving]      = useState(false)
  const [genInvAmount,       setGenInvAmount]      = useState('')
  const [genInvType,         setGenInvType]        = useState('DP')
  const [genInvMethod,       setGenInvMethod]      = useState('Transfer Bank')
  const [genInvNotes,        setGenInvNotes]       = useState('')
  const [genInvBillTo,       setGenInvBillTo]      = useState<'AGENT' | 'CUSTOMER'>('CUSTOMER')
  const [genInvEditing,      setGenInvEditing]     = useState(false)
  const [genInvConfirmEdit,  setGenInvConfirmEdit] = useState(false)
  const [genInvBankId,       setGenInvBankId]      = useState<string | null>(null)
  const [genInvUsePayLink,   setGenInvUsePayLink]  = useState(false)
  const [genInvPayLink,      setGenInvPayLink]     = useState('')
  const [genInvShowNet,      setGenInvShowNet]     = useState(false)
  const [genInvShowNote,     setGenInvShowNote]    = useState(false)
  const [genInvShowDiscount, setGenInvShowDiscount] = useState(false)
  const [banks,              setBanks]             = useState<Bank[]>([])
  // Flywire payment link for the open invoice (newest one) — see src/components/finance/flywire
  const [flywireOpen,        setFlywireOpen]       = useState(false)
  const [flywireLink,        setFlywireLink]       = useState<{
    id: string; reference: string; publicLink: string; status: string; currency: string; amountCents: number; amountPaidCents: number
    viewedAt: string | null; paidAt: string | null; mode?: string
    installments?: { seq: number; kind: string; amountCents: number; amountPaidCents: number; status: string; paidAt: string | null; dueDate: string | null; payment: { id: string } | null }[]
  } | null>(null)
  // The installment of that link that pays THIS invoice (deposit, balance, or the single payment).
  const flywireInst = flywireLink?.installments?.find(i => i.payment?.id === selected?.id) ?? null
  const flywirePaidHere = flywireInst ? flywireInst.status === 'PAID' : flywireLink?.status === 'PAID'
  // Optional "what changed" note + evidence Finance can attach when editing an already-generated
  // invoice — shown to Sales on the booking instead of forcing them to resubmit proof of transfer.
  const [changeProofNote,    setChangeProofNote]   = useState('')
  const [changeProofUrl,     setChangeProofUrl]    = useState('')
  const [changeProofUploading, setChangeProofUploading] = useState(false)
  const changeProofInputRef = useRef<HTMLInputElement>(null)
  const [changeProofSaving,  setChangeProofSaving] = useState(false)

  // ── Convert a foreign-currency amount received into the USD figure for Amount (USD) ──
  const [amtConvertOpen,     setAmtConvertOpen]     = useState(false)
  const [amtConvertCurrency, setAmtConvertCurrency] = useState<string>('EUR')
  const [amtConvertForeign,  setAmtConvertForeign]  = useState('')
  const [amtConvertRate,     setAmtConvertRate]     = useState('')

  // ── Ad-hoc currency conversion for invoice download ──
  const [convertOpen,     setConvertOpen]     = useState(false)
  const [convertCurrency, setConvertCurrency] = useState<string>('EUR')
  const [convertRate,     setConvertRate]     = useState('')
  const [convertSaving,   setConvertSaving]   = useState(false)

  /* refund decisions */
  interface RefundBooking {
    id: string; bookingCode: string; status: string; cancelReason: string | null
    refundStatus: string | null; refundDecision: string | null; refundReason: string | null
    refundProof: string | null; refundConfirmedAt: string | null; refundConfirmedBy: string | null
    payments: { id: string; invoiceNumber: string; amount: number; paymentType: string }[]
  }
  const [refundBookings,  setRefundBookings]  = useState<RefundBooking[]>([])
  const [refundLoading,   setRefundLoading]   = useState(false)
  const [refundSelected,  setRefundSelected]  = useState<RefundBooking | null>(null)
  const [refundDecision,  setRefundDecision]  = useState<'no_refund' | 'refund' | null>(null)
  const [refundReason,    setRefundReason]    = useState('')
  const [refundProof,     setRefundProof]     = useState('')
  const [refundSaving,    setRefundSaving]    = useState(false)
  const refundProofInputRef = useRef<HTMLInputElement>(null)
  const processRefundProofFile = (file: File) => { compressImage(file).then(setRefundProof).catch(() => {}) }
  const { isDragging: isDraggingRefundProof, dropProps: refundProofDropProps } = useFileDrop(files => { if (files[0]) processRefundProofFile(files[0]) })

  interface RefundHistoryItem {
    id: string; bookingCode: string; status: string; cancelReason: string | null; updatedAt: string
    refundStatus: string | null; refundDecision: string | null; refundReason: string | null
    refundProof: string | null
    refundConfirmedAt: string | null; refundConfirmedBy: string | null
    customer: { name: string }
    salespersonUser: { name: string | null } | null
    payments: { id: string; invoiceNumber: string; amount: number; paymentType: string }[]
  }
  const [refundHistory,        setRefundHistory]        = useState<RefundHistoryItem[]>([])
  const [refundHistoryLoading, setRefundHistoryLoading] = useState(false)
  const [refundHistorySelected,setRefundHistorySelected]= useState<RefundHistoryItem | null>(null)

  const fetchRefundBookings = useCallback(async () => {
    setRefundLoading(true)
    try {
      const res = await fetch('/api/bookings/pending-refund?view=finance')
      if (res.ok) setRefundBookings(await res.json())
    } finally { setRefundLoading(false) }
  }, [])

  const fetchRefundHistory = useCallback(async () => {
    setRefundHistoryLoading(true)
    try {
      const res = await fetch('/api/bookings/refund-history')
      if (res.ok) setRefundHistory(await res.json())
    } finally { setRefundHistoryLoading(false) }
  }, [])

  const fetchPayments = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/payments')
      if (res.ok) setPayments(await res.json())
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { fetchPayments() }, [fetchPayments])

  const loadServiceInvoices = useCallback(async (): Promise<ServiceInvoiceRow[]> => {
    const res = await fetch('/api/service-invoices').catch(() => null)
    const list = res?.ok ? await res.json().catch(() => []) : []
    return (Array.isArray(list) ? list : []).filter((s: ServiceInvoiceRow) => s.status !== 'draft')
  }, [])
  const fetchServiceInvoices = useCallback(() => { loadServiceInvoices().then(setSvcInvoices) }, [loadServiceInvoices])
  useEffect(() => {
    let alive = true
    loadServiceInvoices().then(list => { if (alive) { setSvcInvoices(list); setSvcLoaded(true) } })
    return () => { alive = false }
  }, [loadServiceInvoices])
  useEffect(() => { if (isFinance) { fetchRefundBookings(); fetchRefundHistory() } }, [fetchRefundBookings, fetchRefundHistory, isFinance])

  useEffect(() => {
    fetch('/api/banks').then(r => r.json()).then(d => setBanks(Array.isArray(d) ? d.filter((b: Bank) => b.isActive) : [])).catch(() => {})
  }, [])

  const bookingRows: ListRow[] = payments.map(p => ({
    kind: 'booking', id: p.id, status: p.status, createdAt: p.createdAt, vessel: p.booking.yacht?.name ?? null, p,
  }))
  const serviceRows: ListRow[] = svcInvoices.map(s => ({
    kind: 'service', id: s.id, status: SERVICE_TO_PAYMENT_STATUS[s.status] ?? s.status, createdAt: s.createdAt,
    vessel: s.booking.openTrip?.yacht?.name ?? s.booking.yacht?.name ?? null, s,
  }))
  const scopedRows: ListRow[] = source === 'booking' ? bookingRows
    : source === 'service' ? serviceRows
    : [...bookingRows, ...serviceRows].sort((a, b) => b.createdAt.localeCompare(a.createdAt))

  const vessels = Array.from(new Set(
    scopedRows.map(r => r.vessel).filter(Boolean) as string[]
  )).sort()

  // Rows needing finance action (generate an invoice, or confirm/reject a submitted
  // transfer proof) float to the top so they don't get buried under a long history of
  // already-settled rows — everything else keeps its original (date-desc) order.
  const ACTION_NEEDED_STATUSES = ['pending_confirmation', 'requested']
  const filtered = scopedRows
    .filter(r => {
      if (filter !== 'all' && r.status !== filter) return false
      if (vesselFilter !== 'all' && r.vessel !== vesselFilter) return false
      if (dateFrom && r.createdAt < dateFrom) return false
      if (dateTo   && r.createdAt > dateTo + 'T23:59:59') return false
      if (search) {
        const q = search.toLowerCase()
        const hay = r.kind === 'booking'
          ? [r.p.invoiceNumber, r.p.booking.bookingCode, r.p.booking.customer.name, r.p.submittedByName]
          : [r.s.invoiceNumber, r.s.booking.bookingCode, r.s.booking.customer.name, r.s.booking.agent?.name, r.s.createdByName, ...r.s.items.map(i => i.name)]
        return hay.some(h => (h ?? '').toLowerCase().includes(q))
      }
      return true
    })
    .sort((a, b) => {
      const rankOf = (status: string) => {
        const idx = ACTION_NEEDED_STATUSES.indexOf(status)
        return idx === -1 ? ACTION_NEEDED_STATUSES.length : idx
      }
      return rankOf(a.status) - rankOf(b.status)
    })

  const countStatus = (st: string) => scopedRows.filter(r => r.status === st).length
  const counts = {
    all:                  scopedRows.length,
    requested:            countStatus('requested'),
    invoice_ready:        countStatus('invoice_ready'),
    pending_confirmation: countStatus('pending_confirmation'),
    confirmed:            countStatus('confirmed'),
    rejected:             countStatus('rejected'),
    cancelled:            countStatus('cancelled'),
    refunded:             countStatus('refunded'),
  }
  const needsFinance = (rows: ListRow[]) => rows.filter(r => ACTION_NEEDED_STATUSES.includes(r.status)).length
  const sourceTabs: { id: PaymentSource; label: string; total: number; waiting: number }[] = [
    { id: 'all',     label: 'All',                 total: bookingRows.length + serviceRows.length, waiting: needsFinance(bookingRows) + needsFinance(serviceRows) },
    { id: 'booking', label: 'Booking',             total: bookingRows.length,                      waiting: needsFinance(bookingRows) },
    { id: 'service', label: 'Additional Services', total: serviceRows.length,                      waiting: needsFinance(serviceRows) },
  ]

  const totalConfirmed = payments
    .filter(p => p.status === 'confirmed')
    .reduce((s, p) => s + p.amount, 0)

  const genInvPaymentDestMissing = !genInvBankId && !(genInvUsePayLink && genInvPayLink.trim())

  async function handleChangeProofFile(file: File) {
    if (!['image/jpeg', 'image/jpg', 'image/png', 'application/pdf'].includes(file.type)) {
      toast.error('Only JPG, PNG, or PDF files are allowed')
      return
    }
    setChangeProofUploading(true)
    try {
      setChangeProofUrl(await readUploadFile(file))
    } catch {
      toast.error('Failed to read file')
    } finally {
      setChangeProofUploading(false)
    }
  }
  const { isDragging: changeProofDragging, dropProps: changeProofDropProps } = useFileDrop(files => {
    if (files[0]) handleChangeProofFile(files[0])
  })

  // "What changed?" note + proof-of-change upload — shared by the Edit Invoice form and the
  // standalone section on additional-DP records (which have no invoice form of their own).
  const renderChangeProofFields = () => (
    <>
      <div className="space-y-1.5">
        <Label className="text-xs flex items-center gap-1.5">
          <AlertCircle className="h-3.5 w-3.5" /> What changed? <span className="font-normal text-muted-foreground">(optional — shown to Sales)</span>
        </Label>
        <Textarea
          rows={2} className="text-sm resize-none"
          placeholder="e.g. Amount received doesn't match the DP on file — actual $500 vs system $600"
          value={changeProofNote}
          onChange={e => setChangeProofNote(e.target.value)}
        />
      </div>
      <div className="space-y-1.5">
        <Label className="text-xs">Proof of change (optional)</Label>
        {changeProofUrl ? (
          <div className="relative rounded-lg overflow-hidden border">
            <FilePreview src={changeProofUrl} alt="Proof of change" className="max-h-40 w-full object-contain bg-muted/30" />
            <button
              type="button"
              onClick={() => setChangeProofUrl('')}
              className="absolute top-2 right-2 bg-black/50 text-white rounded-full p-1"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <div
            {...changeProofDropProps}
            onClick={() => changeProofInputRef.current?.click()}
            className={`flex flex-col items-center justify-center gap-1.5 border-2 border-dashed rounded-lg py-4 cursor-pointer transition-colors ${
              changeProofDragging ? 'border-info bg-info/10 text-info' : 'text-muted-foreground hover:bg-muted/30'
            }`}
          >
            {changeProofUploading ? <Loader2 className="h-5 w-5 animate-spin" /> : <FilePlus className="h-5 w-5" />}
            <span className="text-xs">{changeProofUploading ? 'Uploading…' : 'Tap or drag to upload image/PDF'}</span>
          </div>
        )}
        <input
          ref={changeProofInputRef}
          type="file"
          accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
          className="hidden"
          onChange={e => { const f = e.target.files?.[0]; if (f) handleChangeProofFile(f); e.target.value = '' }}
        />
      </div>
    </>
  )

  // Additional-DP records only — saves the note/proof on its own and notifies Sales.
  const handleSaveChangeProof = async () => {
    if (!selected) return
    setChangeProofSaving(true)
    try {
      const res = await fetch(`/api/payments/${selected.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save_change_proof', changeProofNote: changeProofNote.trim(), changeProofUrl }),
      })
      if (!res.ok) throw new Error(await res.text())
      toast.success(changeProofNote.trim() || changeProofUrl ? 'Change note saved — Sales has been notified' : 'Change note cleared')
      const note = changeProofNote.trim() || null
      setSelected(prev => prev ? { ...prev, changeProofNote: note, hasChangeProof: !!changeProofUrl } : prev)
      setPayments(prev => prev.map(p => p.id === selected.id ? { ...p, changeProofNote: note, hasChangeProof: !!changeProofUrl } : p))
      window.dispatchEvent(new CustomEvent('payment-updated'))
    } catch (err) {
      console.error(err)
      toast.error('Failed to save change note')
    } finally {
      setChangeProofSaving(false)
    }
  }

  const handleGenerateInvoice = async (silent = false) => {
    if (!selected) return
    const amount = parseFloat(genInvAmount.replace(/,/g, '')) || 0
    if (amount <= 0) return
    if (genInvPaymentDestMissing) {
      toast.error('Select a bank account or provide a payment link before generating the invoice')
      return
    }
    const isFirstGeneration = selected.status === 'requested'
    setGenInvSaving(true)
    try {
      const res = await fetch(`/api/payments/${selected.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'generate_invoice',
          amount,
          paymentType: genInvType,
          paymentMethod: genInvMethod || null,
          notes: genInvNotes || null,
          billToType: genInvBillTo,
          showNetAmount: genInvShowNet,
          showCommissionNote: genInvShowNet && genInvShowNote,
          ...(selected.booking.discount > 0 && { showDiscountOnInvoice: genInvShowDiscount }),
          bankId: genInvBankId || null,
          paymentLink: genInvUsePayLink ? (genInvPayLink || null) : null,
          silent: silent && !isFirstGeneration,
          changeProofNote: !isFirstGeneration ? (changeProofNote.trim() || null) : undefined,
          changeProofUrl: !isFirstGeneration ? (changeProofUrl || null) : undefined,
        }),
      })
      if (!res.ok) throw new Error(await res.text())
      toast.success(isFirstGeneration ? 'Invoice generated successfully' : silent ? 'Invoice saved' : 'Invoice updated — Sales has been notified')
      setSelected(null)
      setGenInvAmount(''); setGenInvType('DP'); setGenInvMethod('Transfer Bank'); setGenInvNotes(''); setGenInvBillTo('CUSTOMER'); setGenInvBankId(null); setGenInvUsePayLink(false); setGenInvPayLink(''); setGenInvEditing(false); setGenInvConfirmEdit(false)
      setChangeProofNote(''); setChangeProofUrl('')
      fetchPayments()
      window.dispatchEvent(new CustomEvent('payment-updated'))
    } catch (err) {
      console.error(err)
      toast.error('Failed to generate invoice')
    } finally {
      setGenInvSaving(false)
    }
  }

  const handleSetCurrency = async (currency: string, rate: number | null) => {
    if (!selected) return false
    setConvertSaving(true)
    try {
      const res = await fetch(`/api/payments/${selected.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set_currency', currency, exchangeRate: rate }),
      })
      if (!res.ok) throw new Error(await res.text())
      setSelected(prev => prev ? { ...prev, currency, exchangeRate: rate } : prev)
      setPayments(prev => prev.map(p => p.id === selected.id ? { ...p, currency, exchangeRate: rate } : p))
      return true
    } catch (err) {
      console.error(err)
      toast.error('Failed to save currency')
      return false
    } finally {
      setConvertSaving(false)
    }
  }

  const handleAction = async (action: 'confirm' | 'reject') => {
    if (!selected) return
    setActing(true)
    try {
      const res = await fetch(`/api/payments/${selected.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, notes: action === 'reject' ? rejectNotes : undefined }),
      })
      if (!res.ok) throw new Error()
      toast.success(action === 'confirm' ? 'Payment confirmed' : 'Payment rejected')
      setSelected(null)
      setShowRejectInput(false)
      setRejectNotes('')
      fetchPayments()
      window.dispatchEvent(new CustomEvent('payment-updated'))
    } catch {
      toast.error('Failed to process payment')
    } finally {
      setActing(false)
    }
  }

  const handleRefundDecision = async () => {
    if (!refundSelected || !refundDecision || !refundReason.trim()) return
    setRefundSaving(true)
    try {
      const res = await fetch(`/api/bookings/${refundSelected.id}/refund`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: refundDecision, reason: refundReason }),
      })
      if (!res.ok) throw new Error()
      toast.success(refundDecision === 'no_refund' ? 'No refund decision saved' : 'Refund approved — please upload proof')
      if (refundDecision === 'no_refund') {
        setRefundSelected(null)
      } else {
        setRefundBookings(prev => prev.map(b => b.id === refundSelected.id ? { ...b, refundStatus: 'refund_pending', refundDecision, refundReason } : b))
        setRefundSelected(prev => prev ? { ...prev, refundStatus: 'refund_pending', refundDecision, refundReason } : null)
      }
      setRefundDecision(null)
      setRefundReason('')
      fetchRefundBookings()
      fetchRefundHistory()
    } catch { toast.error('Failed to save decision') }
    finally { setRefundSaving(false) }
  }

  const handleUploadRefundProof = async () => {
    if (!refundSelected || !refundProof) return
    setRefundSaving(true)
    try {
      const res = await fetch(`/api/bookings/${refundSelected.id}/refund`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'upload_proof', proofFile: refundProof }),
      })
      if (!res.ok) throw new Error()
      toast.success('Refund proof uploaded — waiting for sales confirmation')
      setRefundSelected(null)
      setRefundProof('')
      fetchRefundBookings()
      fetchRefundHistory()
    } catch { toast.error('Failed to upload proof') }
    finally { setRefundSaving(false) }
  }

  const openDetail = async (p: Payment) => {
    setSelected(p)
    setShowRejectInput(false)
    setRejectNotes('')
    setProofPreview(null)
    const commPct = p.booking.source === 'AGENT' ? getAgentCommissionPct(p.booking.agent, p.booking.tripType, p.booking.useB2BCommission) : 0
    const net = netOfCommission(p.booking, commPct)
    const remaining = Math.max(0, net - p.previouslyPaid)
    const isFullPayment = p.amount > 0 && Math.abs(p.amount - remaining) < 0.01
    setGenInvAmount(p.amount > 0 ? p.amount.toFixed(2) : '')
    setGenInvType(isFullPayment ? 'PELUNASAN' : 'DP')
    setGenInvMethod(p.paymentMethod ?? 'Transfer Bank')
    setGenInvNotes(p.notes ?? '')
    setGenInvBillTo((p.billToType as 'AGENT' | 'CUSTOMER') ?? (p.booking.source === 'AGENT' ? 'AGENT' : 'CUSTOMER'))
    setGenInvBankId(p.bankId ?? null)
    setGenInvUsePayLink(!!p.paymentLink)
    setGenInvPayLink(p.paymentLink ?? '')
    setGenInvShowNet(p.showNetAmount ?? false)
    setGenInvShowNote(p.showCommissionNote ?? false)
    setGenInvShowDiscount(p.booking.showDiscountOnInvoice ?? p.booking.source !== 'AGENT')
    setGenInvEditing(false)
    setGenInvConfirmEdit(false)
    setChangeProofNote(p.changeProofNote ?? '')
    setChangeProofUrl('')
    setFlywireLink(null)
    if (isFinance) {
      fetch(`/api/finance/flywire?paymentId=${encodeURIComponent(p.id)}`)
        .then(r => r.ok ? r.json() : null)
        .then(j => { if (j?.rows?.[0]) setFlywireLink(prev => prev ?? j.rows[0]) })
        .catch(() => {})
    }
    setConvertOpen(false)
    const savedCurrency = p.currency !== 'USD' ? p.currency : (p.booking.currency !== 'USD' ? p.booking.currency : 'EUR')
    setConvertCurrency(savedCurrency)
    setConvertRate(p.currency !== 'USD' && p.exchangeRate ? String(p.exchangeRate) : '')
    setAmtConvertOpen(false)
    setAmtConvertCurrency(savedCurrency)
    setAmtConvertForeign('')
    setAmtConvertRate(p.currency !== 'USD' && p.exchangeRate ? String(p.exchangeRate) : '')
    if (p.status === 'pending_confirmation' || p.status === 'invoice_ready' || p.status === 'confirmed') {
      setProofLoading(true)
      try {
        const res = await fetch(`/api/payments/${p.id}`)
        if (res.ok) {
          const full = await res.json()
          setSelected(prev => prev?.id === full.id ? ({ ...prev, proofOfTransfer: full.proofOfTransfer ?? null, proofOfTransferExtra: full.proofOfTransferExtra ?? [], paymentDate: full.paymentDate ?? null, history: full.history ?? [] }) as Payment : prev)
          // Prefill the saved proof-of-change (stripped from the list) unless Finance already picked a new file
          if (full.changeProofUrl) setChangeProofUrl(prev => prev || full.changeProofUrl)
        }
      } catch { /* non-critical */ } finally {
        setProofLoading(false)
      }
    }
  }

  // Deep-link from a notification click — openDetail reads straight off the full row
  // (p.booking.source, p.amount, ...), so find the real row in the already-loaded list
  // rather than opening a bare {id} stub.
  useEffect(() => {
    if (!deepLinkId || deepLinkId.startsWith('svc:') || payments.length === 0) return
    const found = payments.find(p => p.id === deepLinkId)
    if (found) openDetail(found)
    onDeepLinkHandled?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLinkId, payments])

  // "svc:<bookingId>" — a Service Invoice notice (requested / proof submitted): open that
  // booking's invoice that's waiting on Finance (else its newest) in the Additional Services tab.
  if (deepLinkId?.startsWith('svc:') && svcLoaded && svcLinkDone !== deepLinkId) {
    const bookingId = deepLinkId.slice(4)
    const mine = svcInvoices.filter(x => x.bookingId === bookingId)
    const pick = mine.find(x => x.status === 'requested' || x.status === 'pending_confirmation') ?? mine[0]
    setSvcLinkDone(deepLinkId)
    setTableView('payments')
    setSource('service')
    if (pick) setSvcOpenId(pick.id)
  }
  useEffect(() => {
    if (deepLinkId && deepLinkId === svcLinkDone) onDeepLinkHandled?.()
  }, [deepLinkId, svcLinkDone, onDeepLinkHandled])

  // ── Additional Services invoice rows (same columns as a charter payment) ──
  const renderServiceCard = (row: Extract<ListRow, { kind: 'service' }>) => {
    const sv = row.s
    const sc = STATUS_CONFIG[row.status]
    const StatusIcon = sc?.icon ?? Clock
    const trip = serviceTrip(sv)
    return (
      <div key={`svc-${sv.id}`} role="button" tabIndex={0} onClick={() => setSvcOpenId(sv.id)} onKeyDown={e => { if (e.key === 'Enter') setSvcOpenId(sv.id) }}
        className="rounded-2xl border bg-card px-4 py-3.5 shadow-xs active:bg-muted/40 transition-colors cursor-pointer">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[15px] font-semibold truncate">{sv.booking.customer.name}</p>
            <p className="text-xs text-muted-foreground truncate mt-0.5">{[trip, sv.items.map(i => i.name).join(', ')].filter(Boolean).join(' · ')}</p>
          </div>
          <p className="shrink-0 text-base font-bold tabular-nums">{formatMoney(sv.total, { currency: sv.currency })}</p>
        </div>
        <div className="mt-2 flex items-center justify-between gap-2">
          <StatusBadge size="sm" tone={sc?.tone ?? 'neutral'} className="font-semibold">
            <StatusIcon className="h-3 w-3" /> {sc?.label ?? row.status}
          </StatusBadge>
          <span className="text-[11px] text-muted-foreground truncate">
            {[sv.paymentMethod, formatDate(sv.createdAt)].filter(Boolean).join(' · ')}
          </span>
        </div>
        <div className="mt-2.5 pt-2 border-t flex items-center gap-2 text-[11px] text-muted-foreground">
          <Receipt className="h-3.5 w-3.5 shrink-0 text-primary" />
          <span className="font-mono text-foreground/80 truncate">{sv.invoiceNumber}</span>
          <span className="truncate">· Additional Services</span>
          {isFinance && (row.status === 'requested' || row.status === 'pending_confirmation') && (
            <span className="ml-auto shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary-strong">
              {row.status === 'requested' ? 'Generate invoice' : 'Review'}
            </span>
          )}
        </div>
      </div>
    )
  }

  const renderServiceRow = (row: Extract<ListRow, { kind: 'service' }>) => {
    const sv = row.s
    const sc = STATUS_CONFIG[row.status]
    const StatusIcon = sc?.icon ?? Clock
    return (
      <TableRow key={`svc-${sv.id}`} className="cursor-pointer hover:bg-muted/50 text-sm" onClick={() => setSvcOpenId(sv.id)}>
        <TableCell>
          <div className="flex items-center gap-1.5">
            <Receipt className="h-3.5 w-3.5 text-primary shrink-0" />
            <div className="min-w-0">
              <span className="font-mono text-xs font-medium">{sv.invoiceNumber}</span>
              <div className="text-[10px] text-muted-foreground mt-0.5 truncate max-w-[180px]" title={sv.items.map(i => i.name).join(', ')}>
                Additional Services{sv.items.length ? ` · ${sv.items.map(i => i.name).join(', ')}` : ''}
              </div>
            </div>
          </div>
        </TableCell>
        <TableCell className="hidden sm:table-cell">
          <span className="font-mono text-xs bg-muted px-1.5 py-0.5 rounded">{sv.booking.bookingCode}</span>
        </TableCell>
        <TableCell className="font-medium">{sv.booking.customer.name}</TableCell>
        <TableCell className="font-semibold whitespace-nowrap">{formatMoney(sv.total, { currency: sv.currency })}</TableCell>
        <TableCell className="hidden md:table-cell text-xs text-muted-foreground whitespace-nowrap">
          {sv.paymentMethod ?? (sv.paymentLink ? 'Payment link' : '—')}
        </TableCell>
        <TableCell className="hidden sm:table-cell text-sm">
          <div className="font-medium leading-tight">{serviceTrip(sv) ?? '—'}</div>
          {sv.booking.tripType !== 'OPEN_TRIP' && sv.booking.yacht?.model && (
            <div className="text-xs text-muted-foreground">{sv.booking.yacht.model}</div>
          )}
        </TableCell>
        <TableCell className="hidden lg:table-cell text-muted-foreground text-xs">{sv.createdByName ?? '—'}</TableCell>
        <TableCell className="hidden md:table-cell text-muted-foreground text-xs">{formatDate(sv.createdAt)}</TableCell>
        <TableCell>
          <StatusBadge size="sm" tone={sc?.tone ?? 'neutral'}>
            <StatusIcon className="h-3 w-3" />
            <span className="hidden xs:inline">{sc?.label ?? row.status}</span>
          </StatusBadge>
        </TableCell>
        <TableCell className="hidden lg:table-cell text-xs text-muted-foreground">{sv.confirmedByName ?? '—'}</TableCell>
        <TableCell className="text-right">
          <div className="flex justify-end gap-1" onClick={e => e.stopPropagation()}>
            {isFinance && row.status === 'requested' && (
              <Button size="sm" variant="ghost" className="h-7 px-2 text-xs font-medium text-info hover:text-info/80 hover:bg-info/10 gap-1" onClick={() => setSvcOpenId(sv.id)}>
                <FilePlus className="h-3.5 w-3.5" /><span className="hidden sm:inline">Generate</span>
              </Button>
            )}
            {isFinance && row.status === 'pending_confirmation' && (
              <Button size="sm" variant="ghost" className="h-7 px-2 text-xs font-medium text-success hover:text-success/80 hover:bg-success/10 gap-1" onClick={() => setSvcOpenId(sv.id)}>
                <Eye className="h-3.5 w-3.5" /><span className="hidden sm:inline">Review</span>
              </Button>
            )}
          </div>
        </TableCell>
      </TableRow>
    )
  }

  const tripLabel = (p: Payment) =>
    p.booking.openTrip?.title ?? p.booking.destination ?? p.booking.yacht?.name ?? '—'

  return (
    <div className="space-y-6 max-w-full overflow-hidden">
      {/* Header */}
      <div>
        <div className="flex items-center gap-2">
          <h3 className="text-2xl font-bold tracking-tight">Payment Management</h3>
          <button onClick={() => fetchPayments()} title="Refresh" className="text-muted-foreground hover:text-foreground transition-colors mt-0.5">
            <RotateCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
        <p className="text-muted-foreground max-sm:text-sm">Manage and confirm payments from the sales team</p>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-4">
        {[
          { label: 'Pending Action', value: counts.requested + counts.invoice_ready + counts.pending_confirmation, icon: AlertCircle, color: 'text-warning', bg: 'bg-warning/10' },
          { label: 'Confirmed',      value: counts.confirmed,            icon: CheckCircle2,  color: 'text-success',  bg: 'bg-success/10' },
          { label: 'Rejected',       value: counts.rejected,             icon: XCircle,       color: 'text-destructive',    bg: 'bg-destructive/10' },
          { label: 'Total Paid',     value: formatMoney(totalConfirmed, { currency: 'USD' }),   icon: TrendingUp,    color: 'text-info',   bg: 'bg-info/10' },
        ].map(s => (
          <Card key={s.label} className="overflow-hidden max-md:py-0 max-md:rounded-2xl">
            <CardContent className="pt-4 pb-3 px-4 max-md:p-3">
              <div className="flex items-center justify-between mb-2 max-md:mb-1">
                <span className="text-xs text-muted-foreground font-medium truncate">{s.label}</span>
                <div className={`${s.bg} p-1.5 rounded-md shrink-0`}>
                  <s.icon className={`h-3.5 w-3.5 ${s.color}`} />
                </div>
              </div>
              <p className="text-2xl max-md:text-xl font-bold tabular-nums truncate">{s.value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* ── Pending Refund Decisions (Finance only) ── */}
      {isFinance && (refundLoading || refundBookings.length > 0) && (
        <Card className="border-warning/30 bg-warning/5 max-md:py-4 max-md:gap-3 max-md:rounded-2xl">
          <CardHeader className="pb-3 max-md:px-4 max-md:pb-0">
            <CardTitle className="flex items-center gap-2 text-warning">
              <AlertCircle className="h-4 w-4" />
              Pending Refund Decisions
              {refundBookings.length > 0 && (
                <span className="ml-1 text-xs font-bold bg-warning/15 text-warning border border-warning/30 rounded-full px-2 py-0.5">{refundBookings.length}</span>
              )}
            </CardTitle>
            <CardDescription>Cancelled bookings with confirmed payments awaiting refund decision</CardDescription>
          </CardHeader>
          <CardContent className="max-md:px-4">
            {refundLoading ? (
              <div className="space-y-2">{[...Array(2)].map((_, i) => <div key={i} className="h-12 rounded bg-muted animate-pulse" />)}</div>
            ) : (
              <div className="space-y-2">
                {refundBookings.map(b => (
                  <div key={b.id} className="flex items-center justify-between gap-3 rounded-lg border bg-background px-4 py-3 max-sm:flex-col max-sm:items-stretch max-sm:px-3.5">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-xs font-semibold bg-muted px-1.5 py-0.5 rounded">{b.bookingCode}</span>
                        <StatusBadge size="sm" tone={
                          b.refundStatus === 'pending_decision'  ? 'warning' :
                          b.refundStatus === 'refund_pending'    ? 'info' :
                          b.refundStatus === 'refund_uploaded'   ? 'info' :
                          'neutral'
                        }>
                          {b.refundStatus === 'pending_decision' ? 'Decision Needed' :
                           b.refundStatus === 'refund_pending'   ? 'Refund Approved — Awaiting Proof' :
                           b.refundStatus === 'refund_uploaded'  ? 'Proof Uploaded — Awaiting Sales Confirm' :
                           b.refundStatus}
                        </StatusBadge>
                      </div>
                      {b.cancelReason && <p className="text-xs text-muted-foreground mt-0.5">Cancel reason: {b.cancelReason}</p>}
                      <p className="text-xs text-muted-foreground">
                        Confirmed payments: {b.payments.map(p => `${p.invoiceNumber} (${formatMoney(p.amount, { currency: 'USD' })})`).join(', ')}
                      </p>
                    </div>
                    <Button size="sm" variant="outline" className="shrink-0 max-sm:w-full max-sm:h-9" onClick={() => { setRefundSelected(b); setRefundDecision(b.refundDecision as 'no_refund' | 'refund' | null ?? null); setRefundReason(b.refundReason ?? ''); setRefundProof('') }}>
                      {b.refundStatus === 'pending_decision' ? 'Decide' : b.refundStatus === 'refund_pending' ? 'Upload Proof' : 'View'}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Table card */}
      <Card className="overflow-hidden max-md:overflow-visible max-md:border-0 max-md:shadow-none max-md:bg-transparent max-md:py-0 max-md:gap-3">
        <CardHeader className="pb-3 space-y-3 max-md:px-0 max-md:pb-0">
          {/* Row 1: title + view toggle + search (phones: toggle drops to its own full-width row) */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 max-sm:flex-col max-sm:items-stretch">
              <div>
                <CardTitle>{tableView === 'payments' ? (source === 'service' ? 'Additional Services' : source === 'booking' ? 'Booking Payments' : 'All Payments') : tableView === 'refunds' ? 'Refund Records' : 'Trip Sheet'}</CardTitle>
                <CardDescription>
                  {tableView === 'payments' ? `${filtered.length} record(s) found` : tableView === 'refunds' ? `${refundHistory.length} record(s)` : 'Trip-by-trip guest & payment breakdown'}
                </CardDescription>
              </div>
              <div className="flex items-center gap-0.5 rounded-lg border p-0.5 bg-muted/40 shrink-0 max-sm:grid max-sm:grid-flow-col max-sm:auto-cols-fr max-sm:rounded-full max-sm:p-1 max-sm:[&>button]:rounded-full max-sm:[&>button]:py-2">
                <button
                  onClick={() => setTableView('payments')}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors ${tableView === 'payments' ? 'bg-background shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  Payments
                </button>
                <button
                  onClick={() => setTableView('trip-sheet')}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors ${tableView === 'trip-sheet' ? 'bg-background shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  Trip Sheet
                </button>
                {isFinance && (
                  <button
                    onClick={() => setTableView('refunds')}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors ${tableView === 'refunds' ? 'bg-background shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                  >
                    Refunds
                  </button>
                )}
              </div>
            </div>
            {tableView !== 'trip-sheet' && (
              <div className="relative w-full">
                <Search className="absolute left-2.5 max-md:left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 max-md:h-4 max-md:w-4 text-muted-foreground pointer-events-none" />
                <Input
                  aria-label="Search payments"
                  placeholder="Search invoice, booking, name…"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  className="pl-8 w-full h-8 text-sm max-md:h-10 max-md:pl-9 max-md:rounded-full max-md:bg-muted/60 max-md:border-0"
                />
                {search && (
                  <button onClick={() => setSearch('')} className="absolute right-2 top-1/2 -translate-y-1/2">
                    <X className="h-3.5 w-3.5 text-muted-foreground" />
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Row 2: status + date filters — payments view only */}
          {tableView === 'payments' && (
            <div className="flex flex-col gap-2">

              {/* Source: charter (booking) invoices vs Additional Services invoices */}
              <div role="tablist" aria-label="Invoice type" className="flex gap-0.5 rounded-lg border p-0.5 bg-muted/40 w-fit max-w-full overflow-x-auto max-sm:w-full max-sm:grid max-sm:grid-flow-col max-sm:auto-cols-fr">
                {sourceTabs.map(t => (
                  <button
                    key={t.id}
                    role="tab"
                    aria-selected={source === t.id}
                    onClick={() => { setSource(t.id); setVesselFilter('all') }}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center justify-center gap-1.5 ${source === t.id ? 'bg-background shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                  >
                    {t.id === 'service' && <Receipt className="h-3.5 w-3.5" />}
                    {t.label}
                    <span className="opacity-60 tabular-nums">{t.total}</span>
                    {isFinance && t.waiting > 0 && (
                      <span className="rounded-full bg-primary px-1.5 text-[10px] leading-4 font-semibold text-primary-foreground tabular-nums">{t.waiting}</span>
                    )}
                  </button>
                ))}
              </div>

              {/* Status: dropdown on mobile, chips on sm+ */}
              <div className="sm:hidden">
                <Select value={filter} onValueChange={v => setFilter(v as typeof filter)}>
                  <SelectTrigger className="h-9 text-sm w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(['all', 'requested', 'invoice_ready', 'pending_confirmation', 'confirmed', 'rejected', 'cancelled', 'refunded'] as const).map(f => (
                      <SelectItem key={f} value={f}>
                        {f === 'all' ? 'All' : STATUS_CONFIG[f]?.label} ({counts[f]})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="hidden sm:flex gap-1 flex-wrap">
                {(['all', 'requested', 'invoice_ready', 'pending_confirmation', 'confirmed', 'rejected', 'cancelled', 'refunded'] as const).map(f => (
                  <button
                    key={f}
                    onClick={() => setFilter(f)}
                    className={[
                      'px-3 py-1 rounded-full text-xs font-medium transition-colors border',
                      filter === f
                        ? 'bg-brand text-brand-foreground border-brand'
                        : 'text-muted-foreground border-border hover:bg-muted',
                    ].join(' ')}
                  >
                    {f === 'all' ? 'All' : STATUS_CONFIG[f]?.label}
                    {' '}<span className="opacity-70">({counts[f]})</span>
                  </button>
                ))}
              </div>

              {/* Date range + vessel */}
              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                <div className="flex items-center gap-1.5 min-w-0 flex-1">
                  <input
                    type="date"
                    value={dateFrom}
                    onChange={e => setDateFrom(e.target.value)}
                    aria-label="From date"
                    className="h-8 max-md:h-9 rounded-md border border-input bg-background px-2 text-xs text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring flex-1 min-w-0"
                  />
                  <span className="text-xs text-muted-foreground shrink-0">–</span>
                  <input
                    type="date"
                    value={dateTo}
                    min={dateFrom}
                    onChange={e => setDateTo(e.target.value)}
                    aria-label="To date"
                    className="h-8 max-md:h-9 rounded-md border border-input bg-background px-2 text-xs text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring flex-1 min-w-0"
                  />
                  {(dateFrom || dateTo) && (
                    <button onClick={() => { setDateFrom(''); setDateTo('') }} className="text-muted-foreground hover:text-foreground shrink-0">
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                {vessels.length > 0 && (
                  <Select value={vesselFilter} onValueChange={setVesselFilter}>
                    <SelectTrigger className="h-8 text-xs w-full sm:w-36">
                      <SelectValue placeholder="All Vessels" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Vessels</SelectItem>
                      {vessels.map(v => <SelectItem key={v} value={v}>{v}</SelectItem>)}
                    </SelectContent>
                  </Select>
                )}
              </div>
            </div>
          )}
        </CardHeader>

        <CardContent className="p-0">
          {tableView === 'trip-sheet' ? (
            <div className="p-3 max-md:p-0">
              <TripSheet />
            </div>
          ) : tableView === 'refunds' ? (
            /* ── Refund Records Table ── */
            refundHistoryLoading ? (
              <div className="p-4 space-y-2">{[...Array(3)].map((_, i) => <div key={i} className="h-10 rounded bg-muted animate-pulse" />)}</div>
            ) : refundHistory.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-12">No refund records yet.</p>
            ) : (
              <>
              {/* Phones: one card per refund */}
              <div className="md:hidden space-y-2.5">
                {refundHistory.map(r => {
                  const totalAmount = r.payments.reduce((s, p) => s + p.amount, 0)
                  const tone: StatusTone = r.refundStatus === 'no_refund' ? 'destructive' : r.refundStatus === 'refund_confirmed' ? 'success' : r.refundStatus ? 'info' : 'neutral'
                  const label = ({ no_refund: 'No Refund', refund_pending: 'Pending', refund_uploaded: 'Awaiting', refund_confirmed: 'Confirmed' } as Record<string, string>)[r.refundStatus ?? ''] ?? r.refundStatus ?? '—'
                  return (
                    <button key={r.id} type="button" onClick={() => setRefundHistorySelected(r)}
                      className="w-full text-left rounded-2xl border bg-card px-4 py-3.5 shadow-xs active:bg-muted/40 transition-colors">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-[15px] font-semibold truncate">{r.customer.name}</p>
                          <p className="font-mono text-[11px] text-muted-foreground mt-0.5">{r.bookingCode}</p>
                        </div>
                        <StatusBadge size="sm" tone={tone} className="shrink-0 font-semibold">{label}</StatusBadge>
                      </div>
                      <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span className="truncate">{r.refundDecision === 'refund' ? 'Refund' : r.refundDecision === 'no_refund' ? 'No refund' : 'No decision'}{r.cancelReason ? ` · ${r.cancelReason}` : ''}</span>
                        <span className="shrink-0 text-sm font-semibold text-foreground tabular-nums">{formatMoney(totalAmount, { currency: 'USD' })}</span>
                      </div>
                    </button>
                  )
                })}
              </div>
              <div className="max-md:hidden overflow-x-auto rounded-b-md border-t">
                <Table>
                  <TableHeader>
                    <TableRow className="text-xs">
                      <TableHead>Booking</TableHead>
                      <TableHead>Customer</TableHead>
                      <TableHead className="hidden sm:table-cell">Amount</TableHead>
                      <TableHead className="hidden md:table-cell">Cancel Reason</TableHead>
                      <TableHead className="hidden sm:table-cell">Decision</TableHead>
                      <TableHead className="hidden md:table-cell">Refund Reason</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="hidden lg:table-cell">Confirmed By</TableHead>
                      <TableHead className="hidden md:table-cell">Date</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {refundHistory.map(r => {
                      const totalAmount = r.payments.reduce((s, p) => s + p.amount, 0)
                      const statusCfg: Record<string, StatusTone> = {
                        no_refund:        'destructive',
                        refund_pending:   'info',
                        refund_uploaded:  'info',
                        refund_confirmed: 'success',
                      }
                      const statusLabel: Record<string, string> = {
                        no_refund:        'No Refund',
                        refund_pending:   'Pending',
                        refund_uploaded:  'Awaiting',
                        refund_confirmed: 'Confirmed',
                      }
                      return (
                        <TableRow key={r.id} className="text-sm cursor-pointer hover:bg-muted/50" onClick={() => setRefundHistorySelected(r)}>
                          <TableCell>
                            <div className="font-mono text-xs font-semibold bg-muted px-1.5 py-0.5 rounded inline-block">{r.bookingCode}</div>
                            <div className="sm:hidden text-xs font-semibold mt-0.5">{formatMoney(totalAmount, { currency: 'USD' })}</div>
                          </TableCell>
                          <TableCell className="font-medium">{r.customer.name}</TableCell>
                          <TableCell className="hidden sm:table-cell font-semibold whitespace-nowrap">{formatMoney(totalAmount, { currency: 'USD' })}</TableCell>
                          <TableCell className="hidden md:table-cell text-xs text-muted-foreground max-w-[140px] truncate" title={r.cancelReason ?? ''}>{r.cancelReason ?? '—'}</TableCell>
                          <TableCell className="hidden sm:table-cell">
                            <StatusBadge size="sm" className="font-semibold" tone={r.refundDecision === 'refund' ? 'success' : r.refundDecision === 'no_refund' ? 'destructive' : 'neutral'}>
                              {r.refundDecision === 'refund' ? 'Refund' : r.refundDecision === 'no_refund' ? 'No Refund' : '—'}
                            </StatusBadge>
                          </TableCell>
                          <TableCell className="hidden md:table-cell text-xs text-muted-foreground max-w-[160px] truncate" title={r.refundReason ?? ''}>{r.refundReason ?? '—'}</TableCell>
                          <TableCell>
                            <StatusBadge size="sm" tone={statusCfg[r.refundStatus ?? ''] ?? 'neutral'}>
                              {statusLabel[r.refundStatus ?? ''] ?? r.refundStatus ?? '—'}
                            </StatusBadge>
                          </TableCell>
                          <TableCell className="hidden lg:table-cell text-xs text-muted-foreground">{r.refundConfirmedBy ?? '—'}</TableCell>
                          <TableCell className="hidden md:table-cell text-xs text-muted-foreground whitespace-nowrap">
                            {formatDate(r.updatedAt)}
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>
              </>
            )
          ) : (
          <>
          {/* Phones: one card per payment */}
          <div className="md:hidden space-y-2.5">
            {loading ? (
              [...Array(5)].map((_, i) => <Skeleton key={i} className="h-28 w-full rounded-2xl" />)
            ) : filtered.length === 0 ? (
              <p className="rounded-2xl border border-dashed py-10 text-center text-sm text-muted-foreground">No payments found</p>
            ) : filtered.map(row => {
              if (row.kind === 'service') return renderServiceCard(row)
              const p = row.p
              const sc = STATUS_CONFIG[p.status]
              const StatusIcon = sc?.icon ?? Clock
              const trip = p.booking.tripType === 'OPEN_TRIP' ? (p.booking.openTrip?.title ?? p.booking.destination) : p.booking.yacht?.name
              return (
                <div key={p.id} role="button" tabIndex={0} onClick={() => openDetail(p)} onKeyDown={e => { if (e.key === 'Enter') openDetail(p) }}
                  className="rounded-2xl border bg-card px-4 py-3.5 shadow-xs active:bg-muted/40 transition-colors cursor-pointer">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[15px] font-semibold truncate">{p.booking.customer.name}</p>
                      {trip && <p className="text-xs text-muted-foreground truncate mt-0.5">{trip}</p>}
                    </div>
                    <p className="shrink-0 text-base font-bold tabular-nums">{formatMoney(p.amount, { currency: 'USD' })}</p>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <StatusBadge size="sm" tone={sc?.tone ?? 'neutral'} className="font-semibold">
                      <StatusIcon className="h-3 w-3" /> {sc?.label ?? p.status}
                    </StatusBadge>
                    <span className="text-[11px] text-muted-foreground truncate">
                      {[p.paymentMethod, formatDate(p.createdAt)].filter(Boolean).join(' · ')}
                    </span>
                  </div>
                  <div className="mt-2.5 pt-2 border-t flex items-center gap-2 text-[11px] text-muted-foreground">
                    <FileText className="h-3.5 w-3.5 shrink-0" />
                    <span className="font-mono text-foreground/80 truncate">{p.invoiceNumber}</span>
                    <span className="font-mono truncate">· {p.booking.bookingCode}</span>
                    {isFinance && (p.status === 'requested' || p.status === 'pending_confirmation') && (
                      <span className="ml-auto shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary-strong">
                        {p.status === 'requested' ? 'Generate invoice' : 'Review'}
                      </span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
          <div className="max-md:hidden rounded-b-md border-t overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="text-xs">
                  <TableHead>Invoice</TableHead>
                  <TableHead className="hidden sm:table-cell">Booking</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>Amount</TableHead>
                  <TableHead className="hidden md:table-cell">Method</TableHead>
                  <TableHead className="hidden sm:table-cell">Vessel / Trip</TableHead>
                  <TableHead className="hidden lg:table-cell">Submitted By</TableHead>
                  <TableHead className="hidden md:table-cell">Date</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden lg:table-cell">Confirmed By</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  [...Array(5)].map((_, i) => (
                    <TableRow key={i}>
                      {[...Array(5)].map((_, j) => (
                        <TableCell key={j}><Skeleton className="h-3.5 w-full" /></TableCell>
                      ))}
                    </TableRow>
                  ))
                ) : filtered.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={11} className="py-12 text-center text-muted-foreground text-sm">
                      No payments found
                    </TableCell>
                  </TableRow>
                ) : filtered.map(row => {
                  if (row.kind === 'service') return renderServiceRow(row)
                  const p = row.p
                  const sc = STATUS_CONFIG[p.status]
                  const StatusIcon = sc?.icon ?? Clock
                  return (
                    <TableRow
                      key={p.id}
                      className="cursor-pointer hover:bg-muted/50 text-sm"
                      onClick={() => openDetail(p)}
                    >
                      <TableCell>
                        <div className="flex items-center gap-1.5">
                          <FileText className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                          <div>
                            <span className="font-mono text-xs font-medium">{p.invoiceNumber}</span>
                            <div className="sm:hidden font-mono text-[10px] text-muted-foreground mt-0.5">{p.booking.bookingCode}</div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">
                        <span className="font-mono text-xs bg-muted px-1.5 py-0.5 rounded">{p.booking.bookingCode}</span>
                      </TableCell>
                      <TableCell className="font-medium">{p.booking.customer.name}</TableCell>
                      <TableCell className="font-semibold whitespace-nowrap">
                        {formatMoney(p.amount, { currency: 'USD' })}
                      </TableCell>
                      <TableCell className="hidden md:table-cell text-xs text-muted-foreground whitespace-nowrap">
                        {p.paymentMethod ?? '—'}
                      </TableCell>
                      <TableCell className="hidden sm:table-cell text-sm">
                        <div className="font-medium leading-tight">
                          {p.booking.tripType === 'OPEN_TRIP'
                            ? (p.booking.openTrip?.title ?? p.booking.destination ?? '—')
                            : (p.booking.yacht?.name ?? '—')}
                        </div>
                        {p.booking.tripType !== 'OPEN_TRIP' && p.booking.yacht?.model && (
                          <div className="text-xs text-muted-foreground">{p.booking.yacht.model}</div>
                        )}
                      </TableCell>
                      <TableCell className="hidden lg:table-cell text-muted-foreground text-xs">
                        {p.submittedByName ?? p.booking.salesperson ?? '—'}
                      </TableCell>
                      <TableCell className="hidden md:table-cell text-muted-foreground text-xs">{formatDate(p.createdAt)}</TableCell>
                      <TableCell>
                        <StatusBadge size="sm" tone={sc?.tone ?? 'neutral'}>
                          <StatusIcon className="h-3 w-3" />
                          <span className="hidden xs:inline">{sc?.label ?? p.status}</span>
                        </StatusBadge>
                      </TableCell>
                      <TableCell className="hidden lg:table-cell text-xs text-muted-foreground">
                        {p.confirmedBy ?? '—'}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1" onClick={e => e.stopPropagation()}>
                          {p.status === 'requested' && isFinance && (
                            <Button
                              size="sm" variant="ghost"
                              className="h-7 px-2 text-xs font-medium text-info hover:text-info/80 hover:bg-info/10 gap-1"
                              onClick={() => openDetail(p)}
                            >
                              <FilePlus className="h-3.5 w-3.5" /><span className="hidden sm:inline">Generate</span>
                            </Button>
                          )}
                          {p.status === 'pending_confirmation' && isFinance && (
                            <>
                              <Button
                                size="sm" variant="ghost"
                                className="h-7 px-2 text-success hover:text-success/80 hover:bg-success/10"
                                onClick={() => openDetail(p)}
                              >
                                <Check className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                size="sm" variant="ghost"
                                className="h-7 px-2 text-destructive hover:text-destructive/80 hover:bg-destructive/10"
                                onClick={() => openDetail(p)}
                              >
                                <Ban className="h-3.5 w-3.5" />
                              </Button>
                            </>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
          </>
          )}
        </CardContent>
      </Card>

      {/* ── Detail Dialog ── */}
      {selected && (
        <Dialog open={!!selected} onOpenChange={v => { if (!v) setSelected(null) }}>
          <DialogContent className="sm:max-w-4xl max-h-[90vh] overflow-y-auto overflow-x-hidden grid-cols-[minmax(0,1fr)]">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Receipt className="h-4 w-4 text-muted-foreground" />
                {selected.invoiceNumber}
              </DialogTitle>
            </DialogHeader>

            <div className="space-y-4 min-w-0">
              {/* Status badge + Download Invoice */}
              <div className="flex items-center justify-between gap-2 flex-wrap">
                {(() => {
                  const sc = STATUS_CONFIG[selected.status]
                  const Icon = sc?.icon ?? Clock
                  return (
                    <StatusBadge tone={sc?.tone ?? 'neutral'} className="gap-1.5 px-3 py-1 text-sm [&>svg]:size-3.5">
                      <Icon className="h-3.5 w-3.5" /> {sc?.label}
                    </StatusBadge>
                  )
                })()}
                {selected.hasDocument === false ? (
                  <p className="text-xs text-muted-foreground italic">
                    No invoice document — additional DP linked to {selected.parentPayment?.invoiceNumber ?? 'a previous invoice'}
                  </p>
                ) : (() => {
                  const netParam = selected.booking.source === 'AGENT' ? `showNet=${genInvShowNet}` : null
                  const noteParam = selected.booking.source === 'AGENT' ? `showNote=${genInvShowNet && genInvShowNote}` : null
                  const discParam = selected.booking.discount > 0 ? `showDiscount=${genInvShowDiscount}` : null
                  const invoiceUrl = (currency?: string) => {
                    const params = [currency && `currency=${currency}`, netParam, noteParam, discParam].filter(Boolean)
                    return `/print/invoice/${selected.id}${params.length ? `?${params.join('&')}` : ''}`
                  }
                  const hasConverted = selected.currency !== 'USD' && !!selected.exchangeRate
                  const rateNum = parseFloat(convertRate) || 0
                  return (
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Button size="sm" variant="outline" className="h-8 text-xs gap-1.5"
                        onClick={() => window.open(invoiceUrl(hasConverted ? 'USD' : undefined), '_blank')}>
                        <Download className="h-3.5 w-3.5" /> {hasConverted ? 'USD' : 'Download Invoice'}
                      </Button>
                      {hasConverted && (
                        <Button size="sm" variant="outline" className="h-8 text-xs gap-1.5 border-warning/30 text-warning hover:bg-warning/10"
                          onClick={() => window.open(invoiceUrl(selected.currency), '_blank')}>
                          <Download className="h-3.5 w-3.5" /> {selected.currency}
                        </Button>
                      )}
                      <Popover open={convertOpen} onOpenChange={setConvertOpen}>
                        <PopoverTrigger asChild>
                          <Button size="sm" variant="outline" className="h-8 text-xs gap-1.5">
                            <ArrowLeftRight className="h-3.5 w-3.5" /> Convert Currency
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-72 space-y-3" align="end">
                          <p className="text-xs text-muted-foreground">
                            Customer paying in a different currency? Save the conversion rate here — it's stored on this invoice, so it stays the currency going forward.
                          </p>
                          {hasConverted && (
                            <div className="flex items-center justify-between rounded-md bg-warning/10 border border-warning/30 px-2.5 py-1.5 text-[11px]">
                              <span className="text-warning font-medium">Saved: {selected.currency} @ {selected.exchangeRate!.toLocaleString('en-US')}</span>
                              <button
                                type="button"
                                className="text-muted-foreground hover:text-foreground underline"
                                disabled={convertSaving}
                                onClick={async () => { await handleSetCurrency('USD', null); setConvertRate('') }}
                              >
                                Reset to USD
                              </button>
                            </div>
                          )}
                          <div className="grid grid-cols-2 gap-2">
                            <div className="space-y-1.5">
                              <Label className="text-xs">Currency</Label>
                              <Select value={convertCurrency} onValueChange={setConvertCurrency}>
                                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                                <SelectContent>
                                  {CONVERT_CURRENCIES.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                                </SelectContent>
                              </Select>
                            </div>
                            <div className="space-y-1.5">
                              <Label className="text-xs">1 USD =</Label>
                              <Input
                                type="text" inputMode="decimal" className="h-8 text-xs"
                                placeholder="rate"
                                value={convertRate}
                                onChange={e => setConvertRate(e.target.value.replace(/[^0-9.]/g, ''))}
                              />
                            </div>
                          </div>
                          {rateNum > 0 && selected.amount > 0 && (
                            <p className="text-[11px] text-muted-foreground">
                              ≈ {formatMoney(selected.amount * rateNum, { currency: convertCurrency })}
                            </p>
                          )}
                          <Button
                            size="sm" className="w-full h-8 text-xs"
                            disabled={rateNum <= 0 || convertSaving}
                            onClick={async () => {
                              const ok = await handleSetCurrency(convertCurrency, rateNum)
                              if (ok) {
                                window.open(invoiceUrl(convertCurrency), '_blank')
                                setConvertOpen(false)
                              }
                            }}
                          >
                            {convertSaving ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Download className="h-3.5 w-3.5 mr-1.5" />}
                            Save &amp; Generate {convertCurrency} Invoice
                          </Button>
                        </PopoverContent>
                      </Popover>
                    </div>
                  )
                })()}
              </div>

              {/* Amount summary */}
              <Card className="bg-muted/40">
                <CardContent className="pt-4 pb-3 px-4 grid grid-cols-3 gap-2 sm:gap-4 text-center">
                  <div>
                    <p className="text-xs text-muted-foreground mb-0.5">Previously Paid</p>
                    <p className="font-semibold text-sm">{formatMoney(selected.previouslyPaid, { currency: 'USD' })}</p>
                  </div>
                  <div className="border-x">
                    <p className="text-xs text-muted-foreground mb-0.5">Invoice Amount</p>
                    <p className="font-bold text-lg text-brand">
                      {selected.amount > 0 ? formatMoney(selected.amount, { currency: 'USD' }) : <span className="text-muted-foreground text-sm">—</span>}
                    </p>
                  </div>
                  <div>
                    <div className="flex items-center justify-center gap-1.5 mb-0.5">
                      <p className="text-xs text-muted-foreground">Total Booking</p>
                      {selected.booking.source === 'AGENT' && (
                        <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${selected.showNetAmount ? 'bg-warning/15 text-warning' : 'bg-muted text-muted-foreground'}`}>
                          {selected.showNetAmount ? 'Net' : 'Published'}
                        </span>
                      )}
                    </div>
                    <p className="font-semibold text-sm">{formatMoney(
                      (() => {
                        const isNet = selected.booking.source === 'AGENT' && selected.showNetAmount
                        const commPct = isNet ? getAgentCommissionPct(selected.booking.agent, selected.booking.tripType, selected.booking.useB2BCommission) : 0
                        return netOfCommission(selected.booking, commPct)
                      })(),
                      { currency: 'USD' },
                    )}</p>
                  </div>
                </CardContent>
              </Card>

              {/* Payment history — every confirmed payment on this booking, chronological,
                  so Finance sees the full deposit picture (not just this one invoice) when reviewing. */}
              {!!selected.history?.length && (() => {
                const ORDINALS = ['Deposit', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth']
                const ordinalPayment = (n: number) => `${ORDINALS[n - 1] ?? `${n}th`} Payment`
                type HistoryEntry = NonNullable<Payment['history']>[number] & { ordinal: number; cumAfter: number }
                const historyRows = selected.history!.reduce<HistoryEntry[]>((acc, h, i) => {
                  const cumAfter = (acc[i - 1]?.cumAfter ?? 0) + h.amount
                  acc.push({ ...h, ordinal: i + 1, cumAfter })
                  return acc
                }, [])
                const currentRow = historyRows.find(h => h.id === selected.id)
                // What's actually owed — for an agent booking always net of commission and clawback,
                // the same figure booking status is settled on. Published/Net is only how the invoice
                // document is shown; it must not change the balance.
                const commPct = selected.booking.source === 'AGENT' ? getAgentCommissionPct(selected.booking.agent, selected.booking.tripType, selected.booking.useB2BCommission) : 0
                const packageTotal = netOfCommission(selected.booking, commPct)
                // The balance payment is the closing one even when a few dollars short (bank fees).
                const isClosingPayment = !!currentRow && (selected.paymentType === 'PELUNASAN' || currentRow.cumAfter >= packageTotal - 0.01)
                const grandTotal = historyRows.length ? historyRows[historyRows.length - 1].cumAfter : selected.amount
                const balanceAfterAll = Math.max(0, packageTotal - grandTotal)

                return (
                  <Card className="bg-muted/40">
                    <CardContent className="pt-4 pb-3 px-4 space-y-2">
                      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Payment History</p>
                      {historyRows.map(h => (
                        <div key={h.id} className="flex justify-between items-center text-xs gap-2">
                          <span className={h.id === selected.id ? 'font-semibold text-brand' : 'text-muted-foreground italic'}>
                            {ordinalPayment(h.ordinal)} on {formatDate(h.paymentDate ?? h.createdAt)}{h.id === selected.id ? ' (this payment)' : ''}
                          </span>
                          <span className={h.id === selected.id ? 'font-semibold text-brand shrink-0' : 'font-medium text-success shrink-0'}>{formatMoney(h.amount, { currency: 'USD' })}</span>
                        </div>
                      ))}
                      <Separator />
                      <div className="flex justify-between items-center">
                        <span className="text-xs font-semibold uppercase tracking-wide">{isClosingPayment ? 'Total Paid' : selected.status === 'confirmed' ? 'Total Deposit Paid' : 'Total Deposit Due'}</span>
                        <span className="font-bold text-sm">{formatMoney(grandTotal, { currency: 'USD' })}</span>
                      </div>
                      {selected.booking.source === 'AGENT' && (() => {
                        const bd = commissionBreakdown(selected.booking, commPct)
                        return (
                          <>
                            <div className="flex justify-between items-center text-xs text-muted-foreground">
                              <span>Total booking (published)</span>
                              <span>{formatMoney(bd.published, { currency: 'USD' })}</span>
                            </div>
                            {bd.clawbackAmt > 0 && (
                              <div className="flex justify-between items-center text-xs text-muted-foreground">
                                <span>Less clawback</span>
                                <span>−{formatMoney(bd.clawbackAmt, { currency: 'USD' })}</span>
                              </div>
                            )}
                            <div className="flex justify-between items-center text-xs text-muted-foreground">
                              <span>Less agent commission ({commPct}%{selected.booking.useB2BCommission ? ' B2B' : ''})</span>
                              <span>−{formatMoney(bd.commAmt, { currency: 'USD' })}</span>
                            </div>
                            <div className="flex justify-between items-center text-xs text-muted-foreground">
                              <span>Agent total (net of commission{bd.clawbackAmt > 0 ? ' & clawback' : ''})</span>
                              <span>{formatMoney(packageTotal, { currency: 'USD' })}</span>
                            </div>
                          </>
                        )
                      })()}
                      <div className="flex justify-between items-center text-xs">
                        <span className={balanceAfterAll > 0.01 ? 'text-warning' : 'text-success'}>{balanceAfterAll > 0.01 ? 'Balance Due' : 'Fully Paid'}</span>
                        <span className={`font-medium ${balanceAfterAll > 0.01 ? 'text-warning' : 'text-success'}`}>{formatMoney(balanceAfterAll, { currency: 'USD' })}</span>
                      </div>
                    </CardContent>
                  </Card>
                )
              })()}

              {/* Payment method chip */}
              {selected.paymentMethod && (
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold bg-muted text-foreground border">
                    {selected.paymentMethod}
                  </span>
                </div>
              )}

              {/* Booking info */}
              <div className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
                <div className="flex items-start gap-2">
                  <Receipt className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <div>
                    <p className="text-xs text-muted-foreground">Booking Code</p>
                    <p className="font-mono font-semibold">{selected.booking.bookingCode}</p>
                  </div>
                </div>
                <div className="flex items-start gap-2">
                  <User className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <div>
                    <p className="text-xs text-muted-foreground">Customer</p>
                    <p className="font-medium">{selected.booking.customer.name}</p>
                    {selected.booking.customer.email && <p className="text-xs text-muted-foreground">{selected.booking.customer.email}</p>}
                  </div>
                </div>
                <div className="flex items-start gap-2">
                  <Ship className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <div>
                    <p className="text-xs text-muted-foreground">Vessel / Trip</p>
                    <p className="font-medium">
                      {selected.booking.tripType === 'OPEN_TRIP'
                        ? (selected.booking.openTrip?.title ?? selected.booking.destination ?? '—')
                        : (selected.booking.yacht?.name ?? '—')}
                    </p>
                    {selected.booking.tripType !== 'OPEN_TRIP' && selected.booking.yacht?.model && (
                      <p className="text-xs text-muted-foreground">{selected.booking.yacht.model}</p>
                    )}
                    {selected.booking.tripType === 'OPEN_TRIP' && selected.booking.openTrip?.destination && (
                      <p className="text-xs text-muted-foreground">{selected.booking.openTrip.destination}</p>
                    )}
                  </div>
                </div>
                <div className="flex items-start gap-2">
                  <Calendar className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <div>
                    <p className="text-xs text-muted-foreground">Trip Date</p>
                    <p className="font-medium">{formatDate(selected.booking.startDate)} – {formatDate(selected.booking.endDate)}</p>
                    {(() => {
                      // Open trips carry the number on the OpenTrip, charters on the booking; the
                      // year is the trip's checkout year, same bucket renumberTripYear() uses.
                      const b = selected.booking
                      const isOT = b.tripType === 'OPEN_TRIP'
                      const no = isOT ? b.openTrip?.tripNumber : b.tripNumber
                      if (no == null) return null
                      const year = new Date((isOT ? b.openTrip?.endDate : null) ?? b.endDate).getUTCFullYear()
                      return <p className="text-xs font-mono text-muted-foreground">Trip #{no}/{year}</p>
                    })()}
                  </div>
                </div>
                {selected.booking.depositDueDate && (
                  <div className="flex items-start gap-2">
                    <Calendar className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                    <div>
                      <p className="text-xs text-muted-foreground">Deposit Due</p>
                      <p className="font-medium text-warning">{formatDate(selected.booking.depositDueDate)}</p>
                    </div>
                  </div>
                )}
                {selected.booking.finalDueDate && (
                  <div className="flex items-start gap-2">
                    <Calendar className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                    <div>
                      <p className="text-xs text-muted-foreground">Final Balance Due</p>
                      <p className="font-medium text-warning">{formatDate(selected.booking.finalDueDate)}</p>
                    </div>
                  </div>
                )}
                {selected.booking.agent && (
                  <div className="flex items-start gap-2">
                    <Building2 className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                    <div>
                      <p className="text-xs text-muted-foreground">Agent</p>
                      <p className="font-medium">{selected.booking.agent.name}</p>
                      {selected.booking.source === 'AGENT' && (() => {
                        const pct = getAgentCommissionPct(selected.booking.agent, selected.booking.tripType, selected.booking.useB2BCommission)
                        const { commAmt } = commissionBreakdown(selected.booking, pct)
                        return (
                          <p className="text-xs text-muted-foreground">
                            Commission {pct}%{selected.booking.useB2BCommission ? ' (B2B)' : ''} · {formatMoney(commAmt, { currency: 'USD' })}
                          </p>
                        )
                      })()}
                    </div>
                  </div>
                )}
                {/* How much of this agent's clawback debt got auto-deducted when this booking
                    was created — also reflected in Balance Due above and, when disclosed, on
                    the invoice itself. */}
                {selected.booking.agent && selected.booking.clawbackEntries.some(e => e.amount < 0) && (
                  <div className="flex items-start gap-2">
                    <Banknote className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                    <div>
                      <p className="text-xs text-muted-foreground">Clawback Deducted</p>
                      <p className="font-medium text-destructive">
                        -{formatMoney(Math.abs(selected.booking.clawbackEntries.reduce((s, e) => s + Math.min(0, e.amount), 0)), { currency: 'USD' })}
                      </p>
                    </div>
                  </div>
                )}
                {selected.booking.salesperson && (
                  <div className="flex items-start gap-2">
                    <UserCheck className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                    <div>
                      <p className="text-xs text-muted-foreground">Salesperson</p>
                      <p className="font-medium">{selected.booking.salesperson}</p>
                    </div>
                  </div>
                )}
                <div className="flex items-start gap-2">
                  <User className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <div>
                    <p className="text-xs text-muted-foreground">Submitted By</p>
                    <p className="font-medium">{selected.submittedByName ?? selected.booking.salesperson ?? '—'}</p>
                    <p className="text-xs text-muted-foreground">{formatDate(selected.createdAt, 'datetime')}</p>
                  </div>
                </div>
              </div>

              {selected.notes && (
                <div className="rounded-md bg-muted/50 p-3 text-sm">
                  <p className="text-xs text-muted-foreground font-medium mb-1">Notes</p>
                  <p>{selected.notes}</p>
                </div>
              )}

              {/* Generate / Edit Invoice (Finance only) — editable while requested, invoice_ready, or pending_confirmation.
                  Not applicable to hasDocument:false records — those are additional DPs with no invoice of their own. */}
              {isFinance && selected.hasDocument !== false && ['requested', 'invoice_ready', 'pending_confirmation'].includes(selected.status) && (() => {
                const isFirstGeneration = selected.status === 'requested'
                return (
                <>
                  <Separator />
                  <div className="space-y-3">
                    {/* Header row */}
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-semibold text-info flex items-center gap-1.5">
                        <FilePlus className="h-4 w-4" /> {isFirstGeneration ? 'Generate Invoice' : 'Edit Invoice'}
                      </p>
                      {!genInvEditing && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 px-2.5 text-xs gap-1.5 border-warning/30 text-warning hover:bg-warning/10"
                          onClick={() => setGenInvConfirmEdit(true)}
                        >
                          <Receipt className="h-3.5 w-3.5" /> Edit
                        </Button>
                      )}
                      {genInvEditing && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2.5 text-xs text-muted-foreground"
                          onClick={() => setGenInvEditing(false)}
                        >
                          Cancel Edit
                        </Button>
                      )}
                    </div>

                    {/* Edit confirmation prompt */}
                    {genInvConfirmEdit && !genInvEditing && (
                      <div className="rounded-lg border border-warning/30 bg-warning/10 p-3 space-y-2">
                        <p className="text-xs font-medium text-warning">Are you sure you want to edit these details?</p>
                        <p className="text-xs text-warning">Changes will differ from the original sales request. Make sure any adjustments have been agreed upon.</p>
                        <div className="flex gap-2 pt-0.5">
                          <Button
                            size="sm"
                            className="h-7 px-3 text-xs bg-warning hover:bg-warning/90 text-warning-foreground"
                            onClick={() => { setGenInvEditing(true); setGenInvConfirmEdit(false) }}
                          >
                            Yes, Edit
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-3 text-xs"
                            onClick={() => setGenInvConfirmEdit(false)}
                          >
                            Cancel
                          </Button>
                        </div>
                      </div>
                    )}

                    {(() => {
                      const bRate  = selected.booking.exchangeRate ?? 1
                      const hasIDR = selected.booking.currency === 'IDR' && bRate > 1
                      const rawNum = parseFloat(genInvAmount.replace(/,/g, '')) || 0
                      return (
                    <div className="space-y-3">
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <Label className="text-xs">Amount (USD) <span className="text-destructive">*</span></Label>
                          <div className="relative">
                            <span className="absolute left-3 top-2.5 text-xs text-muted-foreground">$</span>
                            <Input
                              type="text"
                              inputMode="decimal"
                              className="pl-6 h-9 text-sm"
                              placeholder="0.00"
                              value={genInvAmount}
                              disabled={!genInvEditing}
                              onChange={e => setGenInvAmount(e.target.value.replace(/,/g, '').replace(/[^0-9.]/g, ''))}
                            />
                          </div>
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-xs">Type</Label>
                          <Select value={genInvType} onValueChange={setGenInvType} disabled={!genInvEditing}>
                            <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="DP">DP</SelectItem>
                              <SelectItem value="PELUNASAN">Full Payment</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                      {hasIDR && rawNum > 0 && (
                        <div className="rounded-md bg-warning/10 border border-warning/30 px-3 py-2 text-xs flex items-center justify-between">
                          <span className="text-muted-foreground">Equivalent (IDR @ {formatNumber(bRate, { decimals: 3 })})</span>
                          <span className="font-semibold text-warning">{formatMoney(rawNum * bRate)}</span>
                        </div>
                      )}

                      {genInvEditing && (
                        <div className="rounded-md border border-dashed p-2.5 space-y-2">
                          <button
                            type="button"
                            className="text-[11px] font-medium text-info hover:underline"
                            onClick={() => setAmtConvertOpen(v => !v)}
                          >
                            {amtConvertOpen ? 'Hide' : 'Customer paid in a different currency? Convert to USD'}
                          </button>
                          {amtConvertOpen && (() => {
                            const foreignNum = parseFloat(amtConvertForeign) || 0
                            const rateNum2 = parseFloat(amtConvertRate) || 0
                            const computedUsd = rateNum2 > 0 ? foreignNum / rateNum2 : 0
                            return (
                              <div className="space-y-2">
                                <div className="grid grid-cols-3 gap-2">
                                  <Select value={amtConvertCurrency} onValueChange={setAmtConvertCurrency}>
                                    <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                      {CONVERT_CURRENCIES.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                                    </SelectContent>
                                  </Select>
                                  <Input
                                    type="text" inputMode="decimal" className="h-8 text-xs"
                                    placeholder="Amount received"
                                    value={amtConvertForeign}
                                    onChange={e => setAmtConvertForeign(e.target.value.replace(/[^0-9.]/g, ''))}
                                  />
                                  <Input
                                    type="text" inputMode="decimal" className="h-8 text-xs"
                                    placeholder="1 USD ="
                                    value={amtConvertRate}
                                    onChange={e => setAmtConvertRate(e.target.value.replace(/[^0-9.]/g, ''))}
                                  />
                                </div>
                                <Button
                                  type="button" size="sm" variant="outline" className="w-full h-7 text-xs"
                                  disabled={computedUsd <= 0}
                                  onClick={() => { setGenInvAmount(computedUsd.toFixed(2)); setAmtConvertOpen(false) }}
                                >
                                  {computedUsd > 0
                                    ? `Use ${formatMoney(computedUsd, { currency: 'USD' })} (${formatMoney(foreignNum, { currency: amtConvertCurrency })} ÷ ${rateNum2})`
                                    : 'Enter amount & rate'}
                                </Button>
                              </div>
                            )
                          })()}
                        </div>
                      )}
                    </div>
                      )
                    })()}

                    {/* Bill To — only for AGENT bookings */}
                    {selected.booking.source === 'AGENT' && selected.booking.agent && (
                      <p className="text-[11px] text-muted-foreground">
                        Bill To and Published/Net apply to every invoice on this booking — changing them here updates the DP and Pelunasan invoices together.
                      </p>
                    )}
                    {selected.booking.source === 'AGENT' && selected.booking.agent && (
                      <div className="space-y-1.5">
                        <Label className="text-xs flex items-center gap-1.5">
                          <CreditCard className="h-3.5 w-3.5" /> Bill To
                        </Label>
                        <div className={`flex rounded-lg border overflow-hidden text-xs ${!genInvEditing ? 'opacity-60 pointer-events-none' : ''}`}>
                          {(['AGENT', 'CUSTOMER'] as const).map(opt => (
                            <button
                              key={opt}
                              type="button"
                              disabled={!genInvEditing}
                              onClick={() => setGenInvBillTo(opt)}
                              className={`flex-1 py-2 px-3 font-medium transition-colors flex items-center justify-center gap-1.5 ${genInvBillTo === opt ? 'bg-brand text-brand-foreground' : 'text-muted-foreground hover:bg-muted'}`}
                            >
                              {opt === 'AGENT'
                                ? <><Building2 className="h-3.5 w-3.5" />{selected.booking.agent!.name}</>
                                : <><User className="h-3.5 w-3.5" />{selected.booking.customer.name}</>
                              }
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Published / Net toggle — always interactive, AGENT bookings only */}
                    {selected.booking.source === 'AGENT' && (() => {
                      const commPct   = getAgentCommissionPct(selected.booking.agent, selected.booking.tripType, selected.booking.useB2BCommission)
                      const grossAmt  = selected.booking.totalPrice // already net of discount
                      const netAmt    = netOfCommission(selected.booking, commPct)
                      return (
                        <div className="rounded-lg border overflow-hidden">
                          <div className="flex items-center justify-between px-3 py-2.5">
                            <p className="text-xs font-medium">Invoice Amount</p>
                            <div className="flex items-center gap-2">
                              <span className={`text-xs font-medium ${!genInvShowNet ? 'text-foreground' : 'text-muted-foreground'}`}>Published</span>
                              <button
                                type="button"
                                onClick={() => setGenInvShowNet(v => !v)}
                                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${genInvShowNet ? 'bg-warning' : 'bg-brand'}`}
                              >
                                <span className={`pointer-events-none block h-4 w-4 rounded-full bg-background shadow-lg transition-transform ${genInvShowNet ? 'translate-x-4' : 'translate-x-0'}`} />
                              </button>
                              <span className={`text-xs font-medium ${genInvShowNet ? 'text-warning' : 'text-muted-foreground'}`}>Net</span>
                            </div>
                          </div>
                          <div className="grid grid-cols-2 border-t text-xs">
                            <div className={`px-3 py-2 border-r ${!genInvShowNet ? 'bg-muted/40' : ''}`}>
                              <p className="text-muted-foreground mb-0.5">Published</p>
                              <p className={`font-semibold ${!genInvShowNet ? 'text-foreground' : 'text-muted-foreground'}`}>{formatMoney(grossAmt, { currency: 'USD' })}</p>
                            </div>
                            <div className={`px-3 py-2 ${genInvShowNet ? 'bg-warning/10' : ''}`}>
                              <p className="text-muted-foreground mb-0.5">Net ({commPct}% off)</p>
                              <p className={`font-semibold ${genInvShowNet ? 'text-warning' : 'text-muted-foreground'}`}>{formatMoney(netAmt, { currency: 'USD' })}</p>
                            </div>
                          </div>
                        </div>
                      )
                    })()}

                    {/* Commission breakdown disclosure — only meaningful when Net is selected */}
                    {selected.booking.source === 'AGENT' && genInvShowNet && (
                      <div className="flex items-center justify-between rounded-lg border px-3 py-2.5">
                        <div>
                          <p className="text-xs font-medium">Show Commission on Invoice</p>
                          <p className="text-[11px] text-muted-foreground mt-0.5">
                            {genInvShowNote ? 'Invoice shows published price + a "less commission" line.' : 'Invoice shows only the final net amount, no breakdown.'}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setGenInvShowNote(v => !v)}
                          className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${genInvShowNote ? 'bg-warning' : 'bg-muted-foreground/30'}`}
                        >
                          <span className={`pointer-events-none block h-4 w-4 rounded-full bg-background shadow-lg transition-transform ${genInvShowNote ? 'translate-x-4' : 'translate-x-0'}`} />
                        </button>
                      </div>
                    )}

                    {/* Discount line disclosure — booking-level switch (same as Edit Booking) */}
                    {selected.booking.discount > 0 && (
                      <div className="flex items-center justify-between rounded-lg border px-3 py-2.5">
                        <div>
                          <p className="text-xs font-medium">
                            Show Discount on Invoice
                            <span className="ml-1.5 font-normal text-muted-foreground">
                              ({selected.booking.discountType === 'PERCENT' && selected.booking.discountValue ? `${selected.booking.discountValue}% · ` : ''}{formatMoney(selected.booking.discount, { currency: 'USD' })})
                            </span>
                          </p>
                          <p className="text-[11px] text-muted-foreground mt-0.5">
                            {genInvShowDiscount ? 'Invoice shows the price before discount + a "Discount" line.' : 'Discount is folded into the price, no separate line.'}
                          </p>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={genInvShowDiscount}
                          aria-label="Show Discount on Invoice"
                          onClick={() => setGenInvShowDiscount(v => !v)}
                          className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${genInvShowDiscount ? 'bg-success' : 'bg-muted-foreground/30'}`}
                        >
                          <span className={`pointer-events-none block h-4 w-4 rounded-full bg-background shadow-lg transition-transform ${genInvShowDiscount ? 'translate-x-4' : 'translate-x-0'}`} />
                        </button>
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <Label className="text-xs">Payment Method</Label>
                      <Select value={genInvMethod} onValueChange={v => { setGenInvMethod(v); if (!v.toLowerCase().includes('transfer bank') && !v.toLowerCase().includes('wire')) setGenInvBankId(null) }} disabled={!genInvEditing}>
                        <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="Transfer Bank">Bank Transfer</SelectItem>
                          <SelectItem value="Transfer Bank (BCA)">Bank Transfer (BCA)</SelectItem>
                          <SelectItem value="Transfer Bank (Mandiri)">Bank Transfer (Mandiri)</SelectItem>
                          <SelectItem value="Transfer Bank (BRI)">Bank Transfer (BRI)</SelectItem>
                          <SelectItem value="Transfer Bank (BNI)">Bank Transfer (BNI)</SelectItem>
                          <SelectItem value="Wire Transfer">Wire Transfer (International)</SelectItem>
                          <SelectItem value="Cash">Cash</SelectItem>
                          <SelectItem value="Credit Card">Credit Card</SelectItem>
                          <SelectItem value="PayPal">PayPal</SelectItem>
                          <SelectItem value="Flywire">Flywire (online payment link)</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-1.5">
                      <Label className="text-xs">Notes</Label>
                      <Textarea
                        rows={2} className="text-sm resize-none"
                        placeholder="Additional notes…"
                        disabled={!genInvEditing}
                        value={genInvNotes}
                        onChange={e => setGenInvNotes(e.target.value)}
                      />
                    </div>

                    {/* Payment link / bank selector — always editable by finance */}
                    {(
                      <>
                        <Separator />

                        {banks.length > 0 && (
                          <div className="space-y-1.5">
                            <Label className="text-xs flex items-center gap-1.5">
                              <Building2 className="h-3.5 w-3.5" /> Bank Account for Invoice
                            </Label>
                            <Select value={genInvBankId ?? ''} onValueChange={v => setGenInvBankId(v || null)}>
                              <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="Select bank account…" /></SelectTrigger>
                              <SelectContent>
                                {banks.map(b => (
                                  <SelectItem key={b.id} value={b.id}>{b.name}{b.beneficiaryName ? ` — ${b.beneficiaryName}` : ''}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            {genInvBankId && (() => {
                              const bk = banks.find(b => b.id === genInvBankId)
                              if (!bk) return null
                              return (
                                <div className="rounded-md bg-muted/40 border px-3 py-2 text-[11px] space-y-0.5 text-muted-foreground">
                                  {bk.swiftCode  && <div><span className="font-medium text-foreground">Swift:</span> {bk.swiftCode}</div>}
                                  {bk.idrAccount && <div><span className="font-medium text-foreground">IDR:</span> {bk.idrAccount}</div>}
                                  {bk.usdAccount && <div><span className="font-medium text-foreground">USD:</span> {bk.usdAccount}</div>}
                                </div>
                              )
                            })()}
                          </div>
                        )}

                        {/* Flywire — create a real payment link and drop it into the Payment Link field */}
                        {isFinance && (() => {
                          const live = flywireLink && ['ACTIVE', 'PAID'].includes(flywireLink.status) ? flywireLink : null
                          if (live) {
                            const paid = flywirePaidHere
                            return (
                              <div className={`rounded-lg border p-3 flex items-center justify-between gap-3 ${paid ? 'border-success/30 bg-success/5' : 'border-primary/30 bg-primary/5'}`}>
                                <div className="min-w-0">
                                  <p className="text-xs font-medium flex items-center gap-1.5">
                                    <Link2 className="h-3.5 w-3.5" /> Flywire {live.reference} ·{' '}
                                    {paid ? <span className="text-success">Paid</span> : live.viewedAt ? <span className="text-info">Opened by guest</span> : <span className="text-warning">Waiting for payment</span>}
                                  </p>
                                  <p className="text-[11px] text-muted-foreground truncate">
                                    {live.mode === 'INSTALLMENTS' && live.installments?.length
                                      ? live.installments.map(i => `${partLabel(i.kind, i.seq)} ${formatMoney(i.amountCents / 100, { currency: live.currency })}${i.status === 'PAID' ? ' ✓' : ''}`).join(' + ')
                                      : formatMoney(live.amountCents / 100, { currency: live.currency })} · {live.publicLink}
                                  </p>
                                </div>
                                <Button type="button" variant="outline" size="sm" className="h-7 shrink-0" onClick={() => { navigator.clipboard.writeText(live.publicLink).then(() => toast.success('Link copied'), () => {}) }}>
                                  <Copy className="h-3.5 w-3.5 mr-1" /> Copy
                                </Button>
                              </div>
                            )
                          }
                          return (
                            <div className="rounded-lg border border-primary/30 bg-primary/5 p-3 flex items-center justify-between gap-3">
                              <div>
                                <p className="text-xs font-medium flex items-center gap-1.5"><Link2 className="h-3.5 w-3.5 text-primary" /> Let the guest pay online with Flywire</p>
                                <p className="text-[11px] text-muted-foreground">Card or bank transfer in their own currency. The link goes on the invoice; we&apos;re notified when it&apos;s paid.</p>
                              </div>
                              <Button type="button" size="sm" className="shrink-0" onClick={() => setFlywireOpen(true)} disabled={(parseFloat(genInvAmount) || 0) <= 0}>
                                Create link
                              </Button>
                            </div>
                          )
                        })()}

                        {/* Pay link toggle */}
                        <div className="flex items-center gap-2">
                          <Checkbox
                            id="usePayLink"
                            checked={genInvUsePayLink}
                            onCheckedChange={v => { setGenInvUsePayLink(!!v); if (!v) setGenInvPayLink('') }}
                          />
                          <Label htmlFor="usePayLink" className="text-xs cursor-pointer">Also include a Payment Link</Label>
                        </div>

                        {genInvUsePayLink && (
                          <div className="space-y-1.5">
                            <Label className="text-xs">Payment Link URL</Label>
                            <Input
                              type="url"
                              placeholder="https://pay.example.com/..."
                              value={genInvPayLink}
                              onChange={e => setGenInvPayLink(e.target.value)}
                              className="text-sm"
                            />
                            {genInvPayLink && (
                              <p className="text-[11px] text-muted-foreground">This link will appear on the invoice for the client to pay directly.</p>
                            )}
                          </div>
                        )}
                      </>
                    )}

                    {!isFirstGeneration && (
                      <>
                        <Separator />
                        {renderChangeProofFields()}
                      </>
                    )}

                    {genInvPaymentDestMissing && (
                      <p className="text-[11px] text-destructive">
                        Select a bank account or add a payment link before generating the invoice.
                      </p>
                    )}

                    <DialogFooter className="flex-col gap-2 sm:flex-col">
                      <Button
                        className="bg-info hover:bg-info/90 text-info-foreground w-full"
                        disabled={genInvSaving || !genInvAmount || (parseFloat(genInvAmount) || 0) <= 0 || genInvPaymentDestMissing}
                        onClick={() => handleGenerateInvoice(false)}
                      >
                        {genInvSaving ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <FilePlus className="h-4 w-4 mr-1.5" />}
                        {isFirstGeneration ? 'Generate & Notify Sales' : 'Save Changes & Notify Sales'}
                      </Button>
                      {!isFirstGeneration && (
                        <Button
                          variant="outline"
                          className="w-full"
                          disabled={genInvSaving || !genInvAmount || (parseFloat(genInvAmount) || 0) <= 0 || genInvPaymentDestMissing}
                          onClick={() => handleGenerateInvoice(true)}
                        >
                          {genInvSaving ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <FilePlus className="h-4 w-4 mr-1.5" />}
                          Save Only (No Notification)
                        </Button>
                      )}
                    </DialogFooter>
                  </div>
                </>
                )
              })()}

              {/* What changed / proof of change — additional-DP records have no Edit Invoice form,
                  so Finance gets this standalone section to explain a discrepancy to Sales. */}
              {isFinance && selected.hasDocument === false && ['invoice_ready', 'pending_confirmation'].includes(selected.status) && (
                <>
                  <Separator />
                  <div className="space-y-3">
                    <p className="text-sm font-semibold text-info flex items-center gap-1.5">
                      <AlertCircle className="h-4 w-4" /> Change Note for Sales
                    </p>
                    {renderChangeProofFields()}
                    <div className="flex justify-end">
                      <Button
                        size="sm"
                        className="bg-info hover:bg-info/90 text-info-foreground"
                        disabled={changeProofSaving || changeProofUploading}
                        onClick={handleSaveChangeProof}
                      >
                        {changeProofSaving ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <CheckCircle2 className="h-4 w-4 mr-1.5" />}
                        Save & Notify Sales
                      </Button>
                    </div>
                  </div>
                </>
              )}

              {/* Proof of transfer */}
              {(selected.status === 'pending_confirmation' || selected.status === 'invoice_ready' || selected.status === 'confirmed' || selected.status === 'rejected') && (
                <>
                  <Separator />
                  <div>
                    <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Transfer Proof
                    </Label>
                    {proofLoading ? (
                      <div className="mt-2 flex items-center gap-2.5 border-2 border-dashed rounded-md p-3 text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                        <span className="text-sm">Checking transfer proof…</span>
                      </div>
                    ) : selected.proofOfTransfer ? (() => {
                      const proofs = [selected.proofOfTransfer, ...(selected.proofOfTransferExtra ?? [])]
                      return (
                      <div className="mt-2 space-y-2">
                        <div className="flex items-center gap-2">
                          <CheckCircle2 className="h-4 w-4 text-success shrink-0" />
                          <span className="text-sm text-success font-medium">
                            Proof submitted by Sales{proofs.length > 1 ? ` (${proofs.length} files)` : ''}
                          </span>
                        </div>
                        {proofs.map((src, i) => (
                          <div key={i} className="space-y-2">
                            <div className="flex items-center gap-1.5">
                              {proofs.length > 1 && <span className="text-xs text-muted-foreground">File {i + 1}</span>}
                              <div className="ml-auto flex items-center gap-1.5">
                                <Button
                                  size="sm" variant="outline"
                                  className="h-7 text-xs"
                                  onClick={() => setProofPreview(proofPreview === src ? null : src)}
                                >
                                  <Eye className="h-3 w-3 mr-1" />
                                  {proofPreview === src ? 'Hide' : 'View'}
                                </Button>
                                <a
                                  href={src}
                                  download={`proof-${selected.invoiceNumber}${proofs.length > 1 ? `-${i + 1}` : ''}.${extFromDataUrl(src)}`}
                                  className="inline-flex items-center gap-1 h-7 px-2.5 text-xs border rounded-md hover:bg-muted transition-colors text-muted-foreground hover:text-foreground"
                                >
                                  <Download className="h-3 w-3" /> Download
                                </a>
                              </div>
                            </div>
                            {proofPreview === src && (
                              <FilePreview
                                src={src}
                                alt={`Transfer Proof ${i + 1}`}
                                className="max-h-64 rounded-md border object-contain w-full"
                              />
                            )}
                          </div>
                        ))}
                      </div>
                      )
                    })() : (
                      <div className="mt-2 flex items-center gap-2 text-sm text-muted-foreground">
                        <AlertCircle className="h-4 w-4" />
                        Transfer proof not yet submitted by Sales
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* Confirmed info */}
              {selected.confirmedBy && (
                <>
                  <Separator />
                  {(() => {
                    const s = selected.status
                    const isGood = s === 'confirmed' || s === 'refunded'
                    const label = s === 'confirmed' ? '✓ Confirmed'
                               : s === 'refunded'  ? '↩ Refunded'
                               : s === 'cancelled' ? '✕ Cancelled'
                               : '✕ Rejected'
                    const bg    = isGood ? 'bg-success/10'  : s === 'cancelled' ? 'bg-muted/50' : 'bg-destructive/10'
                    const text  = isGood ? 'text-success' : s === 'cancelled' ? 'text-muted-foreground' : 'text-destructive'
                    const sub   = isGood ? 'text-success' : s === 'cancelled' ? 'text-muted-foreground/70' : 'text-destructive'
                    return (
                      <div className={`rounded-md p-3 text-sm ${bg}`}>
                        <p className={`font-medium ${text}`}>{label} by {selected.confirmedBy}</p>
                        {selected.confirmedAt && (
                          <p className={`text-xs mt-0.5 ${sub}`}>{formatDate(selected.confirmedAt, 'datetime')}</p>
                        )}
                      </div>
                    )
                  })()}
                </>
              )}

              {/* Paid through Flywire — no transfer proof, the callback is the proof */}
              {isFinance && flywireLink && flywirePaidHere && (
                <div className="rounded-md border border-success/30 bg-success/10 p-3 text-sm flex gap-2">
                  <CheckCircle2 className="h-4 w-4 text-success shrink-0 mt-0.5" />
                  <div>
                    <p className="font-medium text-success">
                      {flywireInst && flywireInst.kind !== 'FULL' ? partLabel(flywireInst.kind, flywireInst.seq) : 'Paid'} via Flywire —{' '}
                      {formatMoney(((flywireInst ? flywireInst.amountPaidCents || flywireInst.amountCents : flywireLink.amountPaidCents || flywireLink.amountCents)) / 100, { currency: flywireLink.currency })}
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {flywireLink.reference}{(flywireInst?.paidAt ?? flywireLink.paidAt) ? ` · ${formatDate((flywireInst?.paidAt ?? flywireLink.paidAt)!, 'datetime')}` : ''}. Check the amount, then Confirm Payment to book it on the booking.
                    </p>
                  </div>
                </div>
              )}

              {/* Finance: confirm/reject (pending_confirmation) */}
              {isFinance && selected.status === 'pending_confirmation' && (
                <>
                  <Separator />
                  {!showRejectInput ? (
                    <div className="flex gap-2 justify-end">
                      <Button
                        variant="outline"
                        className="border-destructive/30 text-destructive hover:bg-destructive/10"
                        onClick={() => setShowRejectInput(true)}
                        disabled={acting}
                      >
                        <Ban className="h-4 w-4 mr-1.5" /> Reject
                      </Button>
                      <Button
                        className="bg-success hover:bg-success/90 text-success-foreground"
                        onClick={() => handleAction('confirm')}
                        disabled={acting}
                      >
                        {acting ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <CheckCircle2 className="h-4 w-4 mr-1.5" />}
                        Confirm Payment
                      </Button>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <Label className="text-sm">Rejection reason (optional)</Label>
                      <Textarea
                        rows={2}
                        value={rejectNotes}
                        onChange={e => setRejectNotes(e.target.value)}
                        placeholder="e.g. Transfer proof is invalid…"
                        className="text-sm"
                      />
                      <div className="flex gap-2 justify-end">
                        <Button variant="outline" onClick={() => setShowRejectInput(false)} disabled={acting}>
                          Cancel
                        </Button>
                        <Button
                          className="bg-destructive hover:bg-destructive/90 text-destructive-foreground"
                          onClick={() => handleAction('reject')}
                          disabled={acting}
                        >
                          {acting ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Ban className="h-4 w-4 mr-1.5" />}
                          Reject Payment
                        </Button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* Proof preview modal */}
      {proofPreview && !selected && (
        <Dialog open onOpenChange={() => setProofPreview(null)}>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>Transfer Proof</DialogTitle>
            </DialogHeader>
            <FilePreview src={proofPreview} alt="Transfer Proof" className="rounded-md border w-full object-contain" />
          </DialogContent>
        </Dialog>
      )}

      {/* ── Refund Decision Dialog (Finance) ── */}
      {refundSelected && (
        <Dialog open onOpenChange={v => { if (!v) { setRefundSelected(null); setRefundDecision(null); setRefundReason(''); setRefundProof('') } }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Receipt className="h-4 w-4 text-muted-foreground" />
                Refund Decision — {refundSelected.bookingCode}
              </DialogTitle>
            </DialogHeader>

            <div className="space-y-4">
              {/* Confirmed payments summary */}
              <div className="rounded-lg border bg-muted/30 p-3 space-y-1">
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1.5">Confirmed Payments</p>
                {refundSelected.payments.map(p => (
                  <div key={p.id} className="flex justify-between text-sm">
                    <span className="text-muted-foreground">{p.invoiceNumber} ({p.paymentType})</span>
                    <span className="font-semibold">{formatMoney(p.amount, { currency: 'USD' })}</span>
                  </div>
                ))}
              </div>

              {/* Phase 1: Choose decision */}
              {refundSelected.refundStatus === 'pending_decision' && (
                <>
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Decision</Label>
                    <div className="grid grid-cols-2 gap-2">
                      {(['no_refund', 'refund'] as const).map(d => (
                        <button key={d} type="button" onClick={() => setRefundDecision(d)}
                          className={`py-2.5 px-3 rounded-lg border text-sm font-medium transition-colors ${refundDecision === d ? d === 'no_refund' ? 'bg-destructive text-destructive-foreground border-destructive' : 'bg-success text-success-foreground border-success' : 'hover:bg-muted'}`}>
                          {d === 'no_refund' ? '✕ No Refund' : '✓ Refund'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Reason <span className="text-destructive">*</span>
                    </Label>
                    <Textarea rows={3} placeholder={refundDecision === 'no_refund' ? 'Reason for no refund…' : 'Reason for refund…'} value={refundReason} onChange={e => setRefundReason(e.target.value)} />
                  </div>
                  <DialogFooter>
                    <Button variant="outline" onClick={() => setRefundSelected(null)}>Cancel</Button>
                    <Button disabled={!refundDecision || !refundReason.trim() || refundSaving} onClick={handleRefundDecision}>
                      {refundSaving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
                      Confirm Decision
                    </Button>
                  </DialogFooter>
                </>
              )}

              {/* Phase 2: Upload refund proof */}
              {(refundSelected.refundStatus === 'refund_pending' || refundSelected.refundStatus === 'refund_uploaded') && (
                <>
                  <div className="rounded-md border bg-success/10 px-3 py-2 text-sm text-success">
                    <strong>Refund approved.</strong> Reason: {refundSelected.refundReason}
                  </div>
                  {refundSelected.refundStatus === 'refund_uploaded' ? (
                    <div className="rounded-md border bg-violet-50 px-3 py-2 text-sm text-violet-700 dark:bg-violet-500/15 dark:text-violet-300">
                      Proof uploaded. Waiting for sales team to confirm with guest.
                    </div>
                  ) : (
                    <>
                      <div className="space-y-1.5">
                        <Label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Upload Refund Proof</Label>
                        <div
                          {...refundProofDropProps}
                          onClick={() => refundProofInputRef.current?.click()}
                          className={`border-2 border-dashed rounded-xl flex flex-col items-center justify-center transition-colors min-h-28 overflow-hidden cursor-pointer ${
                            isDraggingRefundProof ? 'border-primary bg-primary/5' : 'hover:border-primary/50'
                          }`}
                        >
                          {refundProof ? (
                            <img src={refundProof} alt="Refund proof preview" className="w-full max-h-40 object-contain" />
                          ) : (
                            <div className="flex flex-col items-center gap-1.5 py-6 text-muted-foreground">
                              <FilePlus className="h-6 w-6 opacity-40" />
                              <p className="text-sm">{isDraggingRefundProof ? 'Drop to upload' : 'Click or drag image to upload'}</p>
                            </div>
                          )}
                        </div>
                        <input ref={refundProofInputRef} type="file" accept="image/*" className="hidden"
                          onChange={e => { const file = e.target.files?.[0]; if (file) processRefundProofFile(file) }}
                        />
                      </div>
                      <DialogFooter>
                        <Button variant="outline" onClick={() => setRefundSelected(null)}>Close</Button>
                        <Button disabled={!refundProof || refundSaving} onClick={handleUploadRefundProof}>
                          {refundSaving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
                          Upload Proof
                        </Button>
                      </DialogFooter>
                    </>
                  )}
                </>
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* ── Refund History Detail Dialog ── */}
      {refundHistorySelected && (() => {
        const r = refundHistorySelected
        const total = r.payments.reduce((s, p) => s + p.amount, 0)
        const statusLabel: Record<string, string> = {
          no_refund:        'No Refund',
          refund_pending:   'Awaiting Proof',
          refund_uploaded:  'Proof Uploaded — Awaiting Confirmation',
          refund_confirmed: 'Refund Confirmed',
        }
        const statusTone: Record<string, StatusTone> = {
          no_refund:        'destructive',
          refund_pending:   'info',
          refund_uploaded:  'info',
          refund_confirmed: 'success',
        }
        return (
          <Dialog open onOpenChange={v => { if (!v) setRefundHistorySelected(null) }}>
            <DialogContent className="sm:max-w-2xl">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  Refund Detail
                  <span className="font-mono text-sm bg-muted px-1.5 py-0.5 rounded">{r.bookingCode}</span>
                </DialogTitle>
              </DialogHeader>
              <div className="flex gap-4 py-1">
                {/* Left: info */}
                <div className="flex-1 min-w-0 space-y-3">
                  <div className="rounded-lg border divide-y text-sm">
                    {[
                      { label: 'Customer',      value: <span className="font-medium">{r.customer.name}</span> },
                      { label: 'Sales',         value: r.salespersonUser?.name ?? '—' },
                      { label: 'Total Paid',    value: <span className="font-semibold">{formatMoney(total, { currency: 'USD' })}</span> },
                      { label: 'Cancel Reason', value: r.cancelReason ?? '—' },
                      { label: 'Decision',      value: (
                        <StatusBadge size="sm" className="font-semibold" tone={r.refundDecision === 'refund' ? 'success' : r.refundDecision === 'no_refund' ? 'destructive' : 'neutral'}>
                          {r.refundDecision === 'refund' ? 'Refund' : r.refundDecision === 'no_refund' ? 'No Refund' : '—'}
                        </StatusBadge>
                      )},
                      { label: 'Refund Reason', value: r.refundReason ?? '—' },
                      { label: 'Status',        value: (
                        <StatusBadge size="sm" tone={statusTone[r.refundStatus ?? ''] ?? 'neutral'}>
                          {statusLabel[r.refundStatus ?? ''] ?? r.refundStatus ?? '—'}
                        </StatusBadge>
                      )},
                      ...(r.refundConfirmedBy ? [{ label: 'Confirmed By', value: `${r.refundConfirmedBy}${r.refundConfirmedAt ? ` · ${formatDate(r.refundConfirmedAt)}` : ''}` }] : []),
                    ].map(row => (
                      <div key={row.label} className="flex justify-between items-center px-3 py-2">
                        <span className="text-muted-foreground text-xs shrink-0">{row.label}</span>
                        <span className="text-right text-xs ml-2">{row.value}</span>
                      </div>
                    ))}
                  </div>
                  {r.payments.length > 0 && (
                    <div className="rounded-lg border divide-y text-xs">
                      {r.payments.map(p => (
                        <div key={p.id} className="flex justify-between px-3 py-2">
                          <span className="font-mono text-muted-foreground">{p.invoiceNumber}</span>
                          <span className="font-semibold">{formatMoney(p.amount, { currency: 'USD' })}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Right: proof image */}
                {r.refundProof ? (
                  <div className="w-48 shrink-0 flex flex-col gap-1">
                    <p className="text-xs font-semibold text-muted-foreground">Refund Proof</p>
                    <img
                      src={r.refundProof}
                      alt="Refund proof"
                      className="rounded-lg border w-full object-cover bg-muted"
                      style={{ aspectRatio: '3/4', maxHeight: '260px' }}
                    />
                    <a
                      href={r.refundProof}
                      download="refund-proof"
                      className="inline-flex items-center justify-center gap-1.5 w-full text-xs font-medium text-brand border border-brand/30 rounded-md py-1.5 hover:bg-brand/5 transition-colors"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                      Download
                    </a>
                  </div>
                ) : null}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setRefundHistorySelected(null)}>Close</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )
      })()}

      {/* Additional Services invoice — Finance generates (bank / payment link), confirms or rejects proof */}
      {svcOpenId && (
        <ServiceInvoiceDetail
          key={svcOpenId}
          invoiceId={svcOpenId}
          open
          onOpenChange={v => !v && setSvcOpenId(null)}
          onChanged={fetchServiceInvoices}
          onOpenInvoice={id => setSvcOpenId(id)}
        />
      )}

      {/* Flywire payment link for the open invoice */}
      <CreateFlywireLinkDialog
        open={flywireOpen}
        onOpenChange={setFlywireOpen}
        paymentId={selected?.id ?? null}
        defaultAmount={parseFloat(genInvAmount) || null}
        onCreated={link => {
          setGenInvUsePayLink(true)
          setGenInvPayLink(link.publicLink)
          setGenInvMethod('Flywire')
          // The invoice now carries what the link charges for it (the deposit, in Deposit + Balance mode).
          if (link.invoiceAmount > 0) setGenInvAmount(link.invoiceAmount.toFixed(2))
          setFlywireLink({
            id: link.id, reference: link.reference, publicLink: link.publicLink, status: 'ACTIVE', currency: link.currency,
            amountCents: link.amountCents, amountPaidCents: 0, viewedAt: null, paidAt: null, mode: link.mode,
            installments: link.installments.map(i => ({ ...i, amountPaidCents: 0, status: 'NOT_INITIATED', paidAt: null, payment: i.seq === 1 && selected ? { id: selected.id } : null })),
          })
          if (selected) {
            setSelected(prev => prev ? { ...prev, paymentLink: link.publicLink } : prev)
            setPayments(prev => prev.map(p => p.id === selected.id ? { ...p, paymentLink: link.publicLink } : p))
          }
        }}
      />
    </div>
  )
}
