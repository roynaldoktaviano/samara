// "Additional Services" box on the crew sheets (private charter + open trip): extras sold on a
// separate Additional Services invoice (massage, alcohol, diving…) so the crew can prepare them.
// No prices — crew only need what, how much and for whom.
import type { PrismaClient } from '@prisma/client'

const GOLD = '#bdac7e'
const DARK = '#1a252f'

export type CrewServiceInvoice = Awaited<ReturnType<typeof getCrewServiceInvoices>>[number]

/**
 * Service invoices for these bookings that the crew should know about: generated ones
 * (issued / proof submitted / paid) and ones Finance is still generating (requested — shown as
 * "awaiting invoice"). Sales drafts and cancelled ones are left out.
 * Its own query with .catch: a tenant whose DB doesn't have the table yet still prints its sheet.
 */
export async function getCrewServiceInvoices(db: PrismaClient, bookingIds: string[]) {
  if (!bookingIds.length) return []
  return db.serviceInvoice.findMany({
    where: { bookingId: { in: bookingIds }, status: { in: ['requested', 'issued', 'pending_confirmation', 'paid'] } },
    orderBy: { createdAt: 'asc' },
    select: {
      invoiceNumber: true, status: true, bookingId: true,
      booking: { select: { bookingCode: true, customer: { select: { name: true } } } },
      items: { orderBy: { sortOrder: 'asc' }, select: { name: true, description: true, guestLabel: true, quantity: true, unit: true } },
    },
  }).catch(() => [])
}

/** showBooking: open trips mix several bookings, so each line says whose it is. */
export function AdditionalServicesBox({ invoices, showBooking = false }: { invoices: CrewServiceInvoice[]; showBooking?: boolean }) {
  if (!invoices.length) return null
  return (
    <div style={{ marginTop: 12, padding: '8px 12px', border: `1px solid ${GOLD}`, borderRadius: 4, background: '#fbf8f0' }}>
      <p style={{ fontSize: 9, fontWeight: 700, letterSpacing: '1px', textTransform: 'uppercase', color: '#8a7a4e', marginBottom: 6 }}>
        Additional Services
      </p>
      {invoices.flatMap(inv => inv.items.map((it, i) => (
        <p key={`${inv.invoiceNumber}-${i}`} style={{ fontSize: 10, marginBottom: 3, color: DARK }}>
          <span style={{ fontWeight: 700 }}>{it.name} ×{it.quantity}{it.unit ? ` ${it.unit}` : ''}</span>
          <span style={{ color: '#555' }}>
            {' — '}{it.guestLabel || (showBooking ? inv.booking.customer.name : 'All guests')}
            {showBooking && <> ({inv.booking.bookingCode})</>}
          </span>
          {it.description && <span style={{ color: '#777' }}> · {it.description}</span>}
          <span style={{ color: inv.status === 'requested' ? '#b7791f' : '#999', fontSize: 9 }}>
            {' '}({inv.invoiceNumber}{inv.status === 'paid' ? ', paid' : inv.status === 'requested' ? ', awaiting invoice' : ''})
          </span>
        </p>
      )))}
    </div>
  )
}
