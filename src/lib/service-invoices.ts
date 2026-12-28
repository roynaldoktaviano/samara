// Shared rules for Additional Services invoices (SRV-…) and Cruise Director service requests.
// Extras (massage, alcohol package, diving course…) are billed on their own invoice so they
// never change the charter's totalPrice / depositPaid / VAT / agent commission.
import type { PrismaClient, Prisma } from '@prisma/client'
import { nextVal } from '@/lib/counter'
import { sendPushToUsers } from '@/lib/push'
import type { AppRole } from '@/lib/auth-guard'
import { packageLabel, type TripSnapshot } from '@/lib/service-invoice-shared'
import { isOwnerAccount, roleMatches } from '@/lib/role-utils'

export { SERVICE_CURRENCIES, computeTotals, packageLabel, canActAsServiceSales, type TripSnapshot } from '@/lib/service-invoice-shared'

/** Roles that pass the route gate for the Sales side. ADMIN is here only so Owner accounts (session
 *  role ADMIN) get through — every route then checks canActAsServiceSales, which a plain ADMIN fails. */
export const SERVICE_INVOICE_SALES_ROLES: AppRole[] = ['SALES', 'ADMIN']
/** Confirm or reject a submitted payment. */
export const SERVICE_INVOICE_FINANCE_ROLES: AppRole[] = ['FINANCE', 'ADMIN']
/** Read access to invoices (list, detail, print). */
export const SERVICE_INVOICE_VIEW_ROLES: AppRole[] = ['SALES', 'FINANCE', 'ADMIN']
/** Raise a service request for a trip on their own yacht. */
export const SERVICE_REQUEST_CREATOR_ROLES: AppRole[] = ['CRUISE_DIRECTOR']

export type ServiceItemInput = {
  name: string
  description?: string | null
  guestLabel?: string | null
  quantity: number
  unit?: string | null
  unitPrice: number
}

const str = (v: unknown, max = 500): string | null => {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t ? t.slice(0, max) : null
}
const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v) : NaN
  return Number.isFinite(n) ? n : NaN
}

/** Cleans the items a client sent. Returns an error message instead when one is invalid. */
export function parseItems(raw: unknown): { items: ServiceItemInput[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: 'Items are required' }
  const items: ServiceItemInput[] = []
  for (const [i, r] of raw.entries()) {
    const o = (r ?? {}) as Record<string, unknown>
    const name = str(o.name, 200)
    const quantity = num(o.quantity)
    const unitPrice = num(o.unitPrice)
    if (!name) return { error: `Item ${i + 1}: name is required` }
    if (!(quantity > 0)) return { error: `Item ${i + 1}: quantity must be more than 0` }
    if (!(unitPrice >= 0)) return { error: `Item ${i + 1}: price is invalid` }
    items.push({
      name,
      description: str(o.description),
      guestLabel: str(o.guestLabel, 200),
      quantity,
      unit: str(o.unit, 40),
      unitPrice,
    })
  }
  return { items }
}

type SnapshotBooking = {
  tripType: string
  startDate: Date
  endDate: Date
  destination: string | null
  salesperson: string | null
  yacht: { name: string } | null
  openTrip: { destination: string; yacht: { name: string } | null } | null
}

export const SNAPSHOT_BOOKING_SELECT = {
  tripType: true, startDate: true, endDate: true, destination: true, salesperson: true,
  yacht: { select: { name: true } },
  openTrip: { select: { destination: true, yacht: { select: { name: true } } } },
} satisfies Prisma.BookingSelect

export function buildTripSnapshot(b: SnapshotBooking): TripSnapshot {
  return {
    yachtName: (b.tripType === 'OPEN_TRIP' ? b.openTrip?.yacht?.name : null) ?? b.yacht?.name ?? null,
    packageLabel: packageLabel(b),
    destination: b.destination ?? b.openTrip?.destination ?? null,
    startDate: b.startDate.toISOString(),
    endDate: b.endDate.toISOString(),
    salesperson: b.salesperson,
  }
}

export async function nextServiceInvoiceNumber(db: PrismaClient, bookingCode: string) {
  const n = await nextVal(`service_invoice:${bookingCode}`, db)
  return `SRV-${bookingCode}-${String(n).padStart(2, '0')}`
}

/**
 * Bank to pre-select on a new invoice: the one the last service invoice for the same yacht
 * used (e.g. Mischief → PT. Samara Wisata Bahari), so each yacht keeps its own company account.
 */
export async function defaultBankIdForYacht(db: PrismaClient, yachtId: string | null): Promise<string | null> {
  if (!yachtId) return null
  const last = await db.serviceInvoice.findFirst({
    where: { bankId: { not: null }, booking: { OR: [{ yachtId }, { openTrip: { yachtId } }] } },
    orderBy: { createdAt: 'desc' },
    select: { bankId: true },
  })
  return last?.bankId ?? null
}

/**
 * In-app + push notification. Notification has @@unique([userId, type, bookingId]), so an
 * older notice of the same kind for the same booking is replaced (it comes back unread)
 * instead of the new one being silently skipped.
 */
export async function notifyUsers(
  db: PrismaClient,
  userIds: (string | null | undefined)[],
  n: { type: string; title: string; body: string; bookingId: string },
) {
  const ids = [...new Set(userIds.filter((x): x is string => !!x))]
  if (!ids.length) return
  await db.notification.deleteMany({ where: { userId: { in: ids }, type: n.type, bookingId: n.bookingId } })
  await db.notification.createMany({
    data: ids.map(userId => ({ userId, type: n.type, title: n.title, body: n.body, bookingId: n.bookingId })),
    skipDuplicates: true,
  })
  await sendPushToUsers(db, ids, { title: n.title, body: n.body, tag: `${n.type}:${n.bookingId}` }).catch(() => {})
}

/** Finance + Admin + Owner accounts (who confirm payments). */
export async function financeUserIds(db: PrismaClient) {
  const users = await db.user.findMany({ where: { role: { in: ['FINANCE', 'FINANCE_DIRECTOR', 'ADMIN', 'OWNER'] } }, select: { id: true } })
  return users.map(u => u.id)
}

/** The booking's salesperson, or every Sales account when the booking has none. */
export async function salesUserIdsForBooking(db: PrismaClient, salespersonId: string | null) {
  if (salespersonId) return [salespersonId]
  const users = await db.user.findMany({ where: { role: { in: ['SALES', 'SALES_MARKETING'] } }, select: { id: true } })
  return users.map(u => u.id)
}

type ScopeSession = { user?: { id?: string; role?: string; accountRole?: string } } | null

/**
 * SALES accounts only see and work on Additional Services for their OWN bookings
 * (Booking.salespersonId — the same rule as charter invoices in /api/payments). Owner, Admin
 * and Finance see everything. Returns the booking filter, or null when there's no limit.
 */
export function salesOwnBookingFilter(session: ScopeSession): Prisma.BookingWhereInput | null {
  const user = session?.user
  if (!user || !roleMatches(user.role ?? '', ['SALES']) || isOwnerAccount(user)) return null
  return { salespersonId: user.id ?? '__none__' }
}

/** Same rule for one booking already loaded (its salespersonId). */
export function canSeeBooking(session: ScopeSession, salespersonId: string | null | undefined) {
  const f = salesOwnBookingFilter(session)
  return !f || (!!salespersonId && salespersonId === session?.user?.id)
}

export function sessionActor(session: { user?: { id?: string; name?: string | null; email?: string | null; role?: string } } | null) {
  return {
    id: session?.user?.id ?? '',
    name: session?.user?.name ?? session?.user?.email ?? 'Unknown',
    role: session?.user?.role ?? '',
  }
}
