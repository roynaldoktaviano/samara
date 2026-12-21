// Booking VAT — one rule for every screen, the server re-pricing and the printed documents:
//
//   total = (base − discount) + services + VAT
//   VAT   = PERCENT: vatValue% of the taxable amount
//           FIXED:   vatValue as a flat USD amount
//
// Taxable amount depends on Booking.vatOnServices:
//   true  (bookings created from 21 Dec 2026): (base − discount) + additional services
//   false (older bookings, kept as they were):  (base − discount) only — services not taxed
//
// Only totalPrice is stored, so read-only views split it back with splitBookingTotal — which
// must be given the same vatOnServices flag the total was built with.

export type BookingVatType = 'FIXED' | 'PERCENT'

const isPercent = (vatType?: string | null) => vatType === 'PERCENT'

/** VAT amount for an already-computed taxable amount (see vatOnServices above for what that includes). */
export function bookingVatAmount(taxableAmount: number, vatType: string | null | undefined, vatValue: number | null | undefined): number {
  const v = vatValue ?? 0
  return isPercent(vatType) ? Math.max(0, taxableAmount) * v / 100 : v
}

/** total = (base − discount, never below 0) + services + VAT. */
export function bookingTotal(basePrice: number, servicesTotal: number, discount: number, vatType: string | null | undefined, vatValue: number | null | undefined, vatOnServices: boolean | null | undefined): number {
  const baseAfterDiscount = Math.max(0, basePrice - discount)
  const taxable = baseAfterDiscount + (vatOnServices ? servicesTotal : 0)
  return baseAfterDiscount + servicesTotal + bookingVatAmount(taxable, vatType, vatValue)
}

/** Inverse of bookingTotal: splits a saved totalPrice into its base (after discount), services and VAT parts. */
export function splitBookingTotal(totalPrice: number, servicesTotal: number, vatType: string | null | undefined, vatValue: number | null | undefined, vatOnServices: boolean | null | undefined) {
  const v = vatValue ?? 0
  let baseAfterDiscount: number
  let vatAmt: number
  if (isPercent(vatType) && v) {
    if (vatOnServices) {
      const subtotal = totalPrice / (1 + v / 100)
      baseAfterDiscount = subtotal - servicesTotal
      vatAmt = subtotal * v / 100
    } else {
      baseAfterDiscount = (totalPrice - servicesTotal) / (1 + v / 100)
      vatAmt = baseAfterDiscount * v / 100
    }
  } else {
    baseAfterDiscount = totalPrice - servicesTotal - (isPercent(vatType) ? 0 : v)
    vatAmt = isPercent(vatType) ? 0 : v
  }
  return { baseAfterDiscount, vatAmt, subtotalBeforeVat: totalPrice - vatAmt }
}
