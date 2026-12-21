// Types + display helpers shared by the Flywire Links list and its detail page.

import { AlertTriangle, CheckCircle2, Clock, Hourglass, XCircle } from 'lucide-react'
import type { StatusTone } from '@/components/ui/status-badge'
import { formatMoney } from '@/lib/format'
import { partLabel } from './CreateFlywireLinkDialog'

export type Installment = {
  id: string
  seq: number
  kind: string
  amountCents: number
  amountPaidCents: number
  dueDate: string | null
  status: string
  paidAt: string | null
  payment: { id: string; invoiceNumber: string; status: string } | null
}

export type Row = {
  id: string
  reference: string
  publicLink: string
  environment: string
  currency: string
  amountCents: number
  amountPaidCents: number
  status: string
  description: string | null
  payerFirstName: string | null
  payerLastName: string | null
  payerEmail: string | null
  payerPhone: string | null
  expiresAt: string | null
  viewedAt: string | null
  paidAt: string | null
  cancelledAt: string | null
  lastEventType: string | null
  lastEventAt: string | null
  lastSyncedAt: string | null
  createdByName: string | null
  createdAt: string
  booking: { id: string; bookingCode: string; customer: { name: string } } | null
  payment: { id: string; invoiceNumber: string; status: string; paymentType: string } | null
  events?: { id: string; type: string; receivedAt: string }[]
  mode: string
  autoCharge: boolean
  installments: Installment[]
}

export const STATUS: Record<string, { label: string; tone: StatusTone; icon: React.ElementType }> = {
  ACTIVE:    { label: 'Waiting for payment', tone: 'warning',     icon: Clock },
  PAID:      { label: 'Paid',                tone: 'success',     icon: CheckCircle2 },
  CANCELLED: { label: 'Cancelled',           tone: 'neutral',     icon: XCircle },
  EXPIRED:   { label: 'Expired',             tone: 'neutral',     icon: Hourglass },
  FAILED:    { label: 'Failed',              tone: 'destructive', icon: AlertTriangle },
}

export const EVENT_LABEL: Record<string, string> = {
  'payment_request.viewed': 'Guest opened the link',
  'payment_request.payment_guaranteed': 'Payment guaranteed',
  'payment_request.fully_paid': 'Fully paid',
  'payment_request.installment_paid': 'Payment received',
  'payment_request.installment_failed': 'Payment failed',
  'payment_request.expired': 'Link expired',
  'payment_request.cancelled_by_payer': 'Cancelled by guest',
}

export const money = (cents: number, currency: string) => formatMoney(cents / 100, { currency })
export const kindLabel = (k: string, seq = 0) => partLabel(k, seq)

/** Status pill for a link — an open plan with some payments in shows how far along it is. */
export function rowStatus(r: Row) {
  const paid = r.installments?.filter(i => i.status === 'PAID').length ?? 0
  if (r.status === 'ACTIVE' && paid > 0) {
    const label = r.installments.length > 2 ? `${paid} of ${r.installments.length} paid` : 'Deposit paid'
    return { label, tone: 'info' as StatusTone, icon: CheckCircle2 }
  }
  return STATUS[r.status] ?? { label: r.status, tone: 'neutral' as StatusTone, icon: Clock }
}

export const INSTALLMENT_STATUS: Record<string, { label: string; className: string; tone: StatusTone; bar: string }> = {
  PAID:          { label: 'Paid',           className: 'text-success',          tone: 'success',     bar: 'bg-success' },
  VERIFICATION:  { label: 'Being verified', className: 'text-info',             tone: 'info',        bar: 'bg-info' },
  FAILED:        { label: 'Failed',         className: 'text-destructive',      tone: 'destructive', bar: 'bg-destructive' },
  CANCELLED:     { label: 'Cancelled',      className: 'text-muted-foreground', tone: 'neutral',     bar: 'bg-muted-foreground/30' },
  NOT_INITIATED: { label: 'Unpaid',         className: 'text-warning',          tone: 'warning',     bar: 'bg-warning/40' },
}
export const instStatus = (s: string) => INSTALLMENT_STATUS[s] ?? INSTALLMENT_STATUS.NOT_INITIATED

export const payerName = (r: Row) => [r.payerFirstName, r.payerLastName].filter(Boolean).join(' ') || r.booking?.customer.name || '—'
