import type { Prisma, PrismaClient } from '@prisma/client'

// A SALES rep only sees their own Guests (Customer rows) — same rule as Leads (src/lib/lead-access.ts).
// "Their own" = guests they own (Customer.ownerId), guests whose lead / deal they work (one person =
// one Contact), plus anyone on a booking they handle (as the booker or as a companion), so
// companions typed into their booking — usually unowned — stay reachable from the booking. Every other role that can open Guests keeps the full list.
export function isOwnGuestsOnly(role: string | null | undefined): boolean {
  return role === 'SALES'
}

/** Extra Customer `where` for the current user — `{}` when they may see every guest. */
export function customerAccessScope(role: string | null | undefined, userId: string): Prisma.CustomerWhereInput {
  if (!isOwnGuestsOnly(role)) return {}
  const myBooking: Prisma.BookingWhereInput = { OR: [{ salespersonId: userId }, { createdById: userId }] }
  return {
    OR: [
      { ownerId: userId },
      { bookings: { some: myBooking } },
      { guestOf: { some: { booking: myBooking } } },
      // One person = one Contact (src/lib/contact-person.ts): the rep working this person's lead or
      // deal sees the whole contact — a returning guest's new enquiry is stored on the Guest
      // (src/lib/website-form-intake.ts) and must not vanish from the rep who now owns the lead.
      { leads: { some: { ownerId: userId, deletedAt: null } } },
      { deals: { some: { ownerId: userId, deletedAt: null } } },
    ],
  }
}

/** False when the guest doesn't exist or the user isn't allowed to see it (respond 404 either way). */
export async function canAccessCustomer(
  db: PrismaClient, role: string | null | undefined, userId: string, customerId: string,
): Promise<boolean> {
  return !!(await db.customer.findFirst({ where: { id: customerId, ...customerAccessScope(role, userId) }, select: { id: true } }))
}
