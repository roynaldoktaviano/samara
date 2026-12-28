'use client'

// One Additional Services invoice in one wide pop-up: the real invoice (preview) on the left,
// what it's about + the actions its status allows on the right. Same hand-off as a charter
// invoice — Sales: edit draft / request / withdraw / submit proof; Finance: check the Bill To
// (Sales set it, Finance can change it), pick the bank account and/or a payment link (e.g.
// Flywire) right next to the preview and Generate in one click (or return it to Sales). Once
// issued Finance can still change those and Regenerate (same number). Then confirm or reject
// the proof. Both can revise (new number, for item changes) / cancel.
import { useCallback, useEffect, useState } from 'react'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import {
  Building2, CheckCircle2, ExternalLink, FileDown, FilePlus, Link2, Loader2, Pencil, RefreshCw, RotateCcw, Send, Undo2, Upload, XCircle,
} from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { NativeSelect } from '@/components/ui/native-select'
import { StatusBadge } from '@/components/ui/status-badge'
import { FilePreview } from '@/components/ui/file-preview'
import { useConfirm, usePrompt } from '@/components/ui/confirm-dialog'
import { ProofFilesInput } from '@/components/bookings/ProofFilesInput'
import { formatDate, formatDateRange, formatMoney } from '@/lib/format'
import { roleMatches } from '@/lib/role-utils'
import { SERVICE_INVOICE_STATUS, canActAsServiceSales, type ServiceInvoiceStatusValue } from '@/lib/service-invoice-shared'
import { ServiceInvoiceEditor } from './ServiceInvoiceEditor'

type Detail = {
  id: string
  invoiceNumber: string
  bookingId: string
  status: ServiceInvoiceStatusValue
  billToType: string
  currency: string
  vatPercent: number
  subtotal: number
  total: number
  paxCount: number | null
  dueDate: string | null
  notes: string | null
  issuedAt: string | null
  paymentMethod: string | null
  paymentDate: string | null
  proofOfTransfer: string | null
  proofOfTransferExtra: string[]
  rejectReason: string | null
  confirmedByName: string | null
  confirmedAt: string | null
  cancelReason: string | null
  createdByName: string | null
  createdAt: string
  updatedAt: string
  revisedFromNumber: string | null
  revisedBy: { id: string; invoiceNumber: string } | null
  bankId: string | null
  /** The bank last used for this yacht — preselected for Finance while none is chosen. */
  suggestedBankId: string | null
  paymentLink: string | null
  /** false → Sales before Finance generated it: no PDF / preview / payment details yet. */
  documentReady: boolean
  bank: { name: string; beneficiaryName: string | null } | null
  items: { id: string; name: string; description: string | null; guestLabel: string | null; quantity: number; unit: string | null; unitPrice: number }[]
  requests: { id: string; serviceName: string; quantity: number; unit: string | null; requestedByName: string | null }[]
  booking: {
    bookingCode: string; startDate: string; endDate: string; salesperson: string | null
    customer: { name: string }
    agent: { name: string } | null
    yacht: { name: string } | null
    openTrip: { yacht: { name: string } | null } | null
  }
}

type Bank = {
  id: string; name: string; beneficiaryName: string | null; swiftCode: string | null
  idrAccount: string | null; usdAccount: string | null; isActive: boolean
}

const PAYMENT_METHODS = ['Bank Transfer', 'Credit Card', 'Cash', 'Flywire', 'Other']

/** "pay.flywire.com/…" → "https://pay.flywire.com/…" (the API does the same). */
const normalizeLink = (v: string) => {
  const t = v.trim()
  return t ? (/^https?:\/\//i.test(t) ? t : `https://${t}`) : ''
}
const looksLikeUrl = (v: string) => /^(https?:\/\/)?[^\s.]+\.[^\s]+$/i.test(v.trim())

export function ServiceInvoiceDetail({
  invoiceId, open, onOpenChange, onChanged, onOpenInvoice,
}: {
  invoiceId: string | null
  open: boolean
  onOpenChange: (v: boolean) => void
  /** Called after any change so the list behind can refresh. */
  onChanged?: () => void
  /** Jump to another invoice (e.g. the new draft after Revise). */
  onOpenInvoice?: (id: string) => void
}) {
  const { data: session } = useSession()
  const role = (session?.user as { role?: string })?.role ?? ''
  const isSales = canActAsServiceSales(session?.user as { role?: string; accountRole?: string } | undefined)
  const isFinance = roleMatches(role, ['FINANCE', 'ADMIN'])
  const confirm = useConfirm()
  const prompt = usePrompt()

  const [inv, setInv] = useState<Detail | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [editOpen, setEditOpen] = useState(false)
  const [proofMode, setProofMode] = useState(false)
  const [proofs, setProofs] = useState<string[]>([])
  const [payMethod, setPayMethod] = useState('Bank Transfer')
  const [payDate, setPayDate] = useState(() => new Date().toISOString().slice(0, 10))

  // Finance's choices — shown in the preview straight away, saved with Generate / Regenerate.
  const [banks, setBanks] = useState<Bank[] | null>(null)
  const [billTo, setBillTo] = useState<'AGENT' | 'CUSTOMER'>('CUSTOMER')
  const [bankId, setBankId] = useState('')
  const [useLink, setUseLink] = useState(false)
  const [link, setLink] = useState('')
  const [previewLink, setPreviewLink] = useState('') // the link as last committed (blur / Enter)
  const [loadedSrc, setLoadedSrc] = useState('')

  // Mounted fresh per invoice (parents render it keyed by id), so this only loads data.
  const fetchInvoice = useCallback(async (): Promise<Detail> => {
    const res = await fetch(`/api/service-invoices/${invoiceId}`)
    if (!res.ok) throw new Error()
    return res.json()
  }, [invoiceId])
  // keepPayment: after Finance edits the items, keep the bank / link they were picking.
  const apply = (d: Detail, keepPayment = false) => {
    setInv(d)
    setLoading(false)
    if (keepPayment) return
    setBillTo(d.billToType === 'AGENT' && d.booking.agent ? 'AGENT' : 'CUSTOMER')
    setBankId(d.bankId ?? d.suggestedBankId ?? '')
    setUseLink(!!d.paymentLink)
    setLink(d.paymentLink ?? '')
    setPreviewLink(d.paymentLink ?? '')
  }
  const fail = () => { toast.error('Failed to load invoice'); setLoading(false) }
  const load = (keepPayment = false) => { fetchInvoice().then(d => apply(d, keepPayment), fail) }

  useEffect(() => {
    if (!invoiceId) return
    let alive = true
    fetchInvoice().then(d => { if (alive) apply(d) }, () => { if (alive) fail() })
    return () => { alive = false }
  }, [invoiceId, fetchInvoice])

  useEffect(() => {
    if (!isFinance) return
    let alive = true
    fetch('/api/banks').then(r => (r.ok ? r.json() : [])).catch(() => [])
      .then((list: Bank[]) => { if (alive) setBanks(Array.isArray(list) ? list.filter(b => b.isActive) : []) })
    return () => { alive = false }
  }, [isFinance])

  const act = async (action: string, extra: Record<string, unknown> = {}, okMsg = 'Saved') => {
    if (!inv) return null
    setBusy(action)
    try {
      const res = await fetch(`/api/service-invoices/${inv.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...extra }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed')
      toast.success(okMsg)
      onChanged?.()
      return data
    } catch (e) {
      toast.error((e as Error).message)
      return null
    } finally {
      setBusy(null)
    }
  }

  // Finance sets Bill To / bank / link while requested (Generate) or issued (Regenerate).
  const payMode = !!inv && isFinance && (inv.status === 'requested' || inv.status === 'issued')
  const regenMode = payMode && inv?.status === 'issued'
  const effectiveLink = useLink ? normalizeLink(link) : ''
  const linkInvalid = useLink && !!link.trim() && !looksLikeUrl(link)
  const missingDest = !bankId && !effectiveLink
  const bank = banks?.find(b => b.id === bankId) ?? null
  const payDirty = !!inv && (billTo !== inv.billToType || bankId !== (inv.bankId ?? '') || effectiveLink !== (inv.paymentLink ?? ''))
  const noAccountForCurrency = !!bank && !!inv && ((inv.currency === 'IDR' && !bank.idrAccount) || (inv.currency === 'USD' && !bank.usdAccount))

  const onRequest = async () => {
    if (!await confirm({ title: `Request invoice ${inv?.invoiceNumber}?`, description: 'Finance checks the figures, chooses the bank account / payment link and generates the invoice. You can no longer edit it unless you withdraw the request.', confirmLabel: 'Request Invoice' })) return
    if (await act('request', {}, 'Invoice requested — Finance will generate it')) load()
  }
  const onWithdraw = async () => {
    if (!await confirm({ title: `Withdraw the request for ${inv?.invoiceNumber}?`, description: 'It goes back to draft so you can edit it, then request again.', confirmLabel: 'Withdraw' })) return
    if (await act('withdraw', {}, 'Request withdrawn — back to draft')) load()
  }
  const onReturn = async () => {
    const reason = await prompt({ title: 'Return to Sales', label: 'Note for Sales', placeholder: 'e.g. price for massage should be Rp 1.750.000/day', confirmLabel: 'Return' })
    if (reason === null) return
    if (await act('return', { reason }, 'Returned to Sales')) load()
  }
  const onGenerate = async () => {
    if (!inv) return
    if (missingDest) { toast.error('Choose a bank account or add a payment link'); return }
    if (linkInvalid) { toast.error('The payment link does not look like a web address'); return }
    const regen = inv.status === 'issued'
    if (regen && !await confirm({
      title: `Regenerate ${inv.invoiceNumber}?`,
      description: 'Same invoice number with the new Bill To / payment details. Sales is notified to send the new PDF — the old one should no longer be used.',
      confirmLabel: 'Regenerate',
    })) return
    if (await act(regen ? 'regenerate' : 'generate', { billToType: billTo, bankId: bankId || null, paymentLink: effectiveLink || null },
      regen ? `${inv.invoiceNumber} regenerated — Sales will send the new PDF` : `${inv.invoiceNumber} generated — Sales can send it now`)) load()
  }
  const onRevise = async () => {
    const toFinance = isFinance && !isSales
    if (!await confirm({ title: `Revise ${inv?.invoiceNumber}?`, description: `This invoice is cancelled and copied into a new one with a new number${toFinance ? ' (ready for you to edit and generate again)' : ' — edit it and request it again'}.`, confirmLabel: 'Revise' })) return
    const data = await act('revise', {}, toFinance ? 'Revision created' : 'New draft created')
    if (data?.id) onOpenInvoice?.(data.id)
  }
  const onCancel = async () => {
    if (!inv) return
    const reason = inv.status !== 'draft'
      ? await prompt({ title: `Cancel ${inv.invoiceNumber}?`, label: 'Reason', placeholder: 'e.g. guest changed their mind', confirmLabel: 'Cancel invoice' })
      : (await confirm({ title: `Cancel draft ${inv.invoiceNumber}?`, confirmLabel: 'Cancel draft', destructive: true })) ? '' : null
    if (reason === null) return
    if (await act('cancel', { reason }, 'Invoice cancelled')) load()
  }
  const onSubmitProof = async () => {
    if (!proofs.length) { toast.error('Attach the proof of transfer'); return }
    if (await act('submit_proof', { proofs, paymentMethod: payMethod, paymentDate: payDate }, 'Proof sent to Finance')) { setProofMode(false); load() }
  }
  const onConfirm = async () => {
    if (!await confirm({ title: `Confirm payment for ${inv?.invoiceNumber}?`, description: `${formatMoney(inv?.total ?? 0, { currency: inv?.currency })} received.`, confirmLabel: 'Confirm Paid' })) return
    if (await act('confirm', {}, 'Payment confirmed')) load()
  }
  const onReject = async () => {
    const reason = await prompt({ title: 'Reject proof of transfer', label: 'Reason (sent to Sales)', placeholder: 'e.g. amount received is short by Rp 500.000', confirmLabel: 'Reject' })
    if (reason === null) return
    if (await act('reject', { reason }, 'Proof rejected')) load()
  }

  const money = (n: number) => formatMoney(n, { currency: inv?.currency })
  const yacht = inv ? (inv.booking.openTrip?.yacht?.name ?? inv.booking.yacht?.name ?? '—') : ''
  const allProofs = inv ? [inv.proofOfTransfer, ...inv.proofOfTransferExtra].filter((x): x is string => !!x) : []
  const canCancel = !!inv && ((isSales && ['draft', 'requested', 'issued'].includes(inv.status)) || (isFinance && ['requested', 'issued'].includes(inv.status)))

  // The preview is the real invoice page; in Finance's pay mode it also shows the unsaved choice.
  const previewSrc = inv
    ? `/print/service-invoice/${inv.id}?embed=1&v=${encodeURIComponent(inv.updatedAt)}${payMode
      ? `&billToType=${billTo}&bankId=${encodeURIComponent(bankId)}&paymentLink=${encodeURIComponent(useLink && looksLikeUrl(previewLink) ? normalizeLink(previewLink) : '')}`
      : ''}`
    : ''
  const previewLoading = loadedSrc !== previewSrc
  const commitLink = () => setPreviewLink(link)
  const shownBillTo = payMode ? billTo : inv?.billToType
  const showDoc = !!inv && inv.documentReady !== false

  return (
    <>
      <Dialog open={open} onOpenChange={v => !busy && onOpenChange(v)}>
        <DialogContent className={`p-0 gap-0 flex flex-col overflow-hidden ${!inv || showDoc ? 'sm:max-w-[min(1240px,calc(100vw-2rem))] h-[92vh]' : 'sm:max-w-xl max-h-[92vh]'}`}>
          <DialogHeader className="px-5 pt-5 pb-3 border-b pr-12">
            <DialogTitle className="flex flex-wrap items-center gap-2">
              <span className="font-mono">{inv?.invoiceNumber ?? 'Service Invoice'}</span>
              {inv && <StatusBadge tone={SERVICE_INVOICE_STATUS[inv.status].tone}>{SERVICE_INVOICE_STATUS[inv.status].label}</StatusBadge>}
            </DialogTitle>
            <DialogDescription>Additional services · separate from the charter invoice</DialogDescription>
          </DialogHeader>

          {loading || !inv ? (
            <div className="flex flex-1 items-center justify-center text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /></div>
          ) : (
            <div className={`flex-1 min-h-0 grid ${showDoc ? 'lg:grid-cols-[minmax(0,1fr)_400px]' : ''}`}>
              {/* ── Invoice preview (once there is a document to show) ── */}
              {showDoc && <div className="relative hidden lg:block min-h-0 bg-muted/50 border-r">
                {previewLoading && (
                  <div className="absolute inset-0 z-10 flex items-center justify-center bg-muted/40 text-muted-foreground">
                    <Loader2 className="h-5 w-5 animate-spin" />
                  </div>
                )}
                <iframe
                  key={previewSrc}
                  title={`Preview ${inv.invoiceNumber}`}
                  src={previewSrc}
                  onLoad={() => setLoadedSrc(previewSrc)}
                  className="h-full w-full bg-white"
                />
              </div>}

              {/* ── Details + actions ── */}
              <div className="flex flex-col min-h-0">
                <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4 text-sm">
                  {inv.rejectReason && (inv.status === 'issued' || inv.status === 'draft') && (
                    <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                      <span className="font-semibold">{inv.status === 'draft' ? 'Returned by Finance:' : 'Proof rejected by Finance:'}</span> {inv.rejectReason}
                    </div>
                  )}
                  {inv.status === 'requested' && !isFinance && (
                    <div className="rounded-md border border-info/30 bg-info/10 px-3 py-2 text-xs text-info">
                      Waiting for Finance to choose the bank account / payment link and generate the invoice. Withdraw it if you need to change something.
                    </div>
                  )}
                  {inv.status === 'cancelled' && (
                    <div className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                      Cancelled{inv.cancelReason ? ` — ${inv.cancelReason}` : ''}
                      {inv.revisedBy && onOpenInvoice && (
                        <> · <button className="underline underline-offset-2" onClick={() => onOpenInvoice(inv.revisedBy!.id)}>open {inv.revisedBy.invoiceNumber}</button></>
                      )}
                    </div>
                  )}

                  {/* Summary */}
                  <div className="rounded-lg border divide-y">
                    <div className="px-3 py-2.5 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Total</p>
                        <p className="text-xl font-semibold tabular-nums">{money(inv.total)}</p>
                      </div>
                      <div className="text-right text-xs text-muted-foreground shrink-0">
                        <p>Due {formatDate(inv.dueDate, 'medium', { utc: true })}</p>
                        <p>{inv.items.length} item{inv.items.length === 1 ? '' : 's'}{inv.vatPercent > 0 ? ` · VAT ${inv.vatPercent}%` : ''}</p>
                      </div>
                    </div>
                    <div className="px-3 py-2.5 grid grid-cols-2 gap-3">
                      <div className="min-w-0">
                        <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Trip</p>
                        <p className="font-mono text-xs font-semibold">{inv.booking.bookingCode}</p>
                        <p className="text-xs truncate">{yacht}</p>
                        <p className="text-xs text-muted-foreground">{formatDateRange(inv.booking.startDate, inv.booking.endDate, { utc: true })}</p>
                      </div>
                      <div className="min-w-0">
                        <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Bill To</p>
                        <p className="text-xs font-semibold truncate">{shownBillTo === 'AGENT' && inv.booking.agent ? inv.booking.agent.name : inv.booking.customer.name}</p>
                        <p className="text-xs text-muted-foreground truncate">
                          {shownBillTo === 'AGENT' && inv.booking.agent ? `Agent · guest ${inv.booking.customer.name}` : `Guest${inv.booking.agent ? ` · via ${inv.booking.agent.name}` : ''}`}
                        </p>
                        <p className="text-xs text-muted-foreground truncate">Sales: {inv.booking.salesperson ?? '—'}</p>
                      </div>
                    </div>
                  </div>

                  {/* Items — the preview shows them on wide screens */}
                  <div className={`${showDoc ? 'lg:hidden ' : ''}rounded-lg border divide-y`}>
                    {inv.items.map(i => (
                      <div key={i.id} className="px-3 py-2 flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-medium">{i.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {[`${i.quantity}${i.unit ? ` ${i.unit}` : ''} × ${money(i.unitPrice)}`, i.guestLabel, i.description].filter(Boolean).join(' · ')}
                          </p>
                        </div>
                        <p className="tabular-nums font-medium shrink-0">{money(i.quantity * i.unitPrice)}</p>
                      </div>
                    ))}
                  </div>

                  {/* Finance: where the guest/agent pays — saved with Generate */}
                  {payMode ? (
                    <div className="space-y-4 rounded-lg border border-primary/30 bg-primary/5 p-3">
                      <div>
                        <p className="text-xs font-semibold">{regenMode ? 'Change & regenerate' : 'Invoice settings'}</p>
                        <p className="text-[11px] text-muted-foreground">
                          {regenMode ? 'Change the Bill To or payment details, then Regenerate — same invoice number.' : 'Saved when you generate the invoice.'}
                        </p>
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs">Bill To</Label>
                        <NativeSelect value={billTo} onChange={e => setBillTo(e.target.value as 'AGENT' | 'CUSTOMER')} disabled={!!busy || !inv.booking.agent}>
                          {inv.booking.agent && <option value="AGENT">Agent — {inv.booking.agent.name}</option>}
                          <option value="CUSTOMER">Guest — {inv.booking.customer.name}</option>
                        </NativeSelect>
                        {!inv.booking.agent && <p className="text-[11px] text-muted-foreground">Direct booking — no agent to bill.</p>}
                        {billTo !== inv.billToType && <p className="text-[11px] text-warning">Sales set {inv.billToType === 'AGENT' ? 'the agent' : 'the guest'}.</p>}
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs flex items-center gap-1.5"><Building2 className="h-3.5 w-3.5" /> Bank Account</Label>
                        <NativeSelect value={bankId} onChange={e => setBankId(e.target.value)} disabled={!!busy || !banks}>
                          <option value="">{banks ? '— No bank details (link only) —' : 'Loading…'}</option>
                          {banks?.map(b => (
                            <option key={b.id} value={b.id}>{b.name}{b.beneficiaryName ? ` — ${b.beneficiaryName}` : ''}</option>
                          ))}
                        </NativeSelect>
                        {bank && (
                          <div className="rounded-md bg-background border px-3 py-2 text-[11px] space-y-0.5 text-muted-foreground">
                            {bank.swiftCode && <div><span className="font-medium text-foreground">Swift:</span> {bank.swiftCode}</div>}
                            {bank.idrAccount && <div><span className="font-medium text-foreground">IDR:</span> {bank.idrAccount}</div>}
                            {bank.usdAccount && <div><span className="font-medium text-foreground">USD:</span> {bank.usdAccount}</div>}
                          </div>
                        )}
                        {noAccountForCurrency && <p className="text-[11px] text-warning">This bank has no {inv.currency} account on file.</p>}
                        {!inv.bankId && inv.suggestedBankId && bankId === inv.suggestedBankId && (
                          <p className="text-[11px] text-muted-foreground">Suggested — the bank last used for {yacht}.</p>
                        )}
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center gap-2">
                          <Checkbox id={`srv-link-${inv.id}`} checked={useLink} onCheckedChange={v => setUseLink(!!v)} disabled={!!busy} />
                          <Label htmlFor={`srv-link-${inv.id}`} className="text-xs cursor-pointer flex items-center gap-1.5">
                            <Link2 className="h-3.5 w-3.5" /> Include a payment link (e.g. Flywire)
                          </Label>
                        </div>
                        {useLink && (
                          <div className="space-y-1.5">
                            <Input
                              type="url"
                              placeholder="https://…"
                              value={link}
                              onChange={e => setLink(e.target.value)}
                              onBlur={commitLink}
                              onKeyDown={e => { if (e.key === 'Enter') commitLink() }}
                              disabled={!!busy}
                              className="text-sm bg-background"
                            />
                            <p className={`text-[11px] ${linkInvalid ? 'text-destructive' : 'text-muted-foreground'}`}>
                              {linkInvalid ? 'This does not look like a web address.' : 'Printed as "Pay Online" so the guest can pay by card.'}
                            </p>
                            {effectiveLink && !linkInvalid && (
                              <a href={effectiveLink} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] text-primary-strong underline underline-offset-2">
                                Open link <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                          </div>
                        )}
                      </div>

                      {missingDest && <p className="text-[11px] text-destructive">Choose a bank account or add a payment link.</p>}
                    </div>
                  ) : (inv.bank || inv.paymentLink) && (
                    <div className="rounded-lg border px-3 py-2.5 space-y-1 text-xs">
                      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Payment details</p>
                      {inv.bank && <p className="flex items-center gap-1.5"><Building2 className="h-3.5 w-3.5 text-muted-foreground" /> {inv.bank.name}{inv.bank.beneficiaryName ? ` · ${inv.bank.beneficiaryName}` : ''}</p>}
                      {inv.paymentLink && (
                        <a href={inv.paymentLink} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 text-primary-strong underline underline-offset-2 min-w-0" title={inv.paymentLink}>
                          <Link2 className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">{inv.paymentLink}</span>
                        </a>
                      )}
                    </div>
                  )}

                  {inv.requests.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                      From yacht request: {inv.requests.map(r => `${r.serviceName} ×${r.quantity}${r.unit ? ` ${r.unit}` : ''} (${r.requestedByName ?? 'CD'})`).join(', ')}
                    </p>
                  )}

                  {allProofs.length > 0 && (
                    <div className="space-y-2">
                      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
                        Proof of transfer · {inv.paymentMethod ?? '—'} · {formatDate(inv.paymentDate, 'medium')}
                      </p>
                      <div className="grid grid-cols-2 gap-2">
                        {allProofs.map((src, i) => <FilePreview key={i} src={src} alt={`Proof ${i + 1}`} className="max-h-48 w-full rounded border object-contain bg-card" />)}
                      </div>
                    </div>
                  )}

                  {proofMode && (
                    <div className="rounded-lg border p-3 space-y-3">
                      <ProofFilesInput value={proofs} onChange={setProofs} />
                      <div className="grid gap-3 grid-cols-2">
                        <div className="space-y-1.5">
                          <Label className="text-xs">Payment method</Label>
                          <NativeSelect value={payMethod} onChange={e => setPayMethod(e.target.value)}>
                            {PAYMENT_METHODS.map(m => <option key={m}>{m}</option>)}
                          </NativeSelect>
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-xs">Payment date</Label>
                          <Input type="date" value={payDate} onChange={e => setPayDate(e.target.value)} />
                        </div>
                      </div>
                      <div className="flex justify-end gap-2">
                        <Button variant="outline" size="sm" onClick={() => setProofMode(false)}>Back</Button>
                        <Button size="sm" onClick={onSubmitProof} disabled={busy === 'submit_proof'}>
                          {busy === 'submit_proof' && <Loader2 className="h-4 w-4 animate-spin" />} Send to Finance
                        </Button>
                      </div>
                    </div>
                  )}

                  <p className="text-[11px] text-muted-foreground">
                    Created by {inv.createdByName ?? '—'} · {formatDate(inv.createdAt, 'datetime')}
                    {inv.revisedFromNumber && <> · revision of {inv.revisedFromNumber}</>}
                    {inv.confirmedByName && <> · confirmed by {inv.confirmedByName} {formatDate(inv.confirmedAt, 'datetime')}</>}
                  </p>
                </div>

                {/* ── Actions ── */}
                {!proofMode && (
                  <div className="border-t p-4 space-y-2">
                    {regenMode && (
                      <Button className="w-full" onClick={onGenerate} disabled={!!busy || !payDirty || missingDest || linkInvalid}>
                        {busy === 'regenerate' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                        {payDirty ? 'Regenerate Invoice' : 'Regenerate Invoice (no changes)'}
                      </Button>
                    )}
                    {payMode && !regenMode ? (
                      <>
                        <Button className="w-full" onClick={onGenerate} disabled={!!busy || missingDest || linkInvalid}>
                          {busy === 'generate' ? <Loader2 className="h-4 w-4 animate-spin" /> : <FilePlus className="h-4 w-4" />} Generate Invoice
                        </Button>
                        <div className="grid grid-cols-2 gap-2">
                          <Button variant="outline" size="sm" onClick={() => setEditOpen(true)} disabled={!!busy}><Pencil className="h-3.5 w-3.5" /> Edit Items</Button>
                          <Button variant="outline" size="sm" onClick={onReturn} disabled={!!busy}><Undo2 className="h-3.5 w-3.5" /> Return to Sales</Button>
                        </div>
                      </>
                    ) : (
                      <div className="flex flex-wrap justify-end gap-2">
                        {isSales && inv.status === 'draft' && (
                          <>
                            <Button variant="outline" size="sm" onClick={() => setEditOpen(true)} disabled={!!busy}><Pencil className="h-4 w-4" /> Edit</Button>
                            <Button size="sm" onClick={onRequest} disabled={!!busy}>{busy === 'request' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Request Invoice</Button>
                          </>
                        )}
                        {isSales && !isFinance && inv.status === 'requested' && (
                          <Button variant="outline" size="sm" onClick={onWithdraw} disabled={!!busy}><Undo2 className="h-4 w-4" /> Withdraw</Button>
                        )}
                        {(isSales || isFinance) && inv.status === 'issued' && (
                          <Button variant="outline" size="sm" onClick={onRevise} disabled={!!busy}><RotateCcw className="h-4 w-4" /> Revise</Button>
                        )}
                        {isSales && inv.status === 'issued' && (
                          <Button size="sm" onClick={() => setProofMode(true)} disabled={!!busy}><Upload className="h-4 w-4" /> {inv.rejectReason ? 'Resubmit Proof' : 'Submit Proof'}</Button>
                        )}
                        {isFinance && inv.status === 'pending_confirmation' && (
                          <>
                            <Button variant="outline" size="sm" className="text-destructive" onClick={onReject} disabled={!!busy}><XCircle className="h-4 w-4" /> Reject</Button>
                            <Button size="sm" onClick={onConfirm} disabled={!!busy}>{busy === 'confirm' ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} Confirm Paid</Button>
                          </>
                        )}
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2">
                      {canCancel ? (
                        <Button variant="ghost" size="sm" className="text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={onCancel} disabled={!!busy}>
                          <XCircle className="h-4 w-4" /> Cancel Invoice
                        </Button>
                      ) : <span />}
                      {showDoc ? (
                        <Button variant="ghost" size="sm" onClick={() => window.open(`/print/service-invoice/${inv.id}`, '_blank')}>
                          <FileDown className="h-4 w-4" /> {inv.status === 'draft' || inv.status === 'requested' ? 'Open PDF' : 'Download PDF'}
                        </Button>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">PDF available once Finance generates it</span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {editOpen && (
        <ServiceInvoiceEditor
          open
          onOpenChange={setEditOpen}
          invoiceId={inv?.id ?? null}
          onSaved={() => { load(true); onChanged?.() }}
        />
      )}
    </>
  )
}
