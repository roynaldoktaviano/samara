// Client-safe bits of the Additional Services invoice rules (no Prisma / server imports), shared by
// the API (src/lib/service-invoices.ts), the print page and the ERP screens.

export type ServiceInvoiceStatusValue = 'draft' | 'requested' | 'issued' | 'pending_confirmation' | 'paid' | 'cancelled'
export type ServiceRequestStatusValue = 'pending' | 'converted' | 'rejected' | 'cancelled'

import { isOwnerAccount, roleMatches } from '@/lib/role-utils'

export const SERVICE_CURRENCIES = ['IDR', 'USD', 'EUR', 'SGD', 'AUD'] as const

/**
 * Who may create / edit drafts / request / submit proof (the Sales side): Sales (incl.
 * SALES_MARKETING) and Owner accounts (also a super admin inside the ERP). Plain ADMIN may not.
 * An Owner's session role is ADMIN, so check the account, not only the role.
 */
export function canActAsServiceSales(user: { role?: string | null; accountRole?: string | null } | null | undefined): boolean {
  return roleMatches(user?.role ?? '', ['SALES']) || isOwnerAccount(user)
}

/** Trip details frozen on the invoice when it is issued. */
export type TripSnapshot = {
  yachtName: string | null
  packageLabel: string
  destination: string | null
  startDate: string
  endDate: string
  salesperson: string | null
}

/** Same wording as the charter invoice (src/app/print/invoice/[id]/page.tsx packageLabel). */
export function packageLabel(b: { tripType: string; startDate: Date | string; endDate: Date | string }) {
  const nights = Math.max(1, Math.round((new Date(b.endDate).getTime() - new Date(b.startDate).getTime()) / 86400000))
  return `${b.tripType === 'OPEN_TRIP' ? 'Shared Trip' : 'Private Charter'} Tour Package – ${nights + 1} Days / ${nights} Nights`
}

export function computeTotals(items: { quantity: number; unitPrice: number }[], vatPercent: number) {
  const subtotal = items.reduce((s, i) => s + i.quantity * i.unitPrice, 0)
  const vat = vatPercent > 0 ? subtotal * vatPercent / 100 : 0
  return { subtotal, vat, total: subtotal + vat }
}

/** Label + StatusBadge tone per invoice status — worded like the charter invoices in Payments. */
export const SERVICE_INVOICE_STATUS: Record<ServiceInvoiceStatusValue, { label: string; tone: 'neutral' | 'info' | 'primary' | 'warning' | 'success' | 'destructive' }> = {
  draft:                { label: 'Draft',           tone: 'neutral' },
  requested:            { label: 'Needs Invoice',   tone: 'info' },
  issued:               { label: 'Invoice Ready',   tone: 'primary' },
  pending_confirmation: { label: 'Proof Submitted', tone: 'warning' },
  paid:                 { label: 'Paid',            tone: 'success' },
  cancelled:            { label: 'Cancelled',       tone: 'neutral' },
}

export const SERVICE_REQUEST_STATUS: Record<ServiceRequestStatusValue, { label: string; tone: 'neutral' | 'warning' | 'success' | 'destructive' }> = {
  pending:   { label: 'Waiting for Sales', tone: 'warning' },
  converted: { label: 'Invoiced',          tone: 'success' },
  rejected:  { label: 'Rejected',          tone: 'destructive' },
  cancelled: { label: 'Cancelled',         tone: 'neutral' },
}
