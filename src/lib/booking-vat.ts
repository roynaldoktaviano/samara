// Booking VAT — one rule for every screen, the server re-pricing and the printed documents:
//
//   total = (base − discount) + services + VAT
//   VAT   = PERCENT: vatValue% of (base − discount) — additional services are NOT taxed
//           FIXED:   vatValue as a flat USD amount
//
// Only totalPrice is stored, so read-only views split it back with splitBookingTotal.

export type BookingVatType = 'FIXED' | 'PERCENT'

const isPercent = (vatType?: string | null) => vatType === 'PERCENT'

/** VAT amount for a base price that already has its discount taken off. */
export function bookingVatAmount(baseAfterDiscount: number, vatType: string | null | undefined, vatValue: number | null | undefined): number {
  const v = vatValue ?? 0
  return isPercent(vatType) ? Math.max(0, baseAfterDiscount) * v / 100 : v
}

/** total = (base − discount, never below 0) + services + VAT on that base. */
export function bookingTotal(basePrice: number, servicesTotal: number, discount: number, vatType: string | null | undefined, vatValue: number | null | undefined): number {
  const baseAfterDiscount = Math.max(0, basePrice - discount)
  return baseAfterDiscount + servicesTotal + bookingVatAmount(baseAfterDiscount, vatType, vatValue)
}

/** Inverse of bookingTotal: splits a saved totalPrice into its base (after discount), services and VAT parts. */
export function splitBookingTotal(totalPrice: number, servicesTotal: number, vatType: string | null | undefined, vatValue: number | null | undefined) {
  const v = vatValue ?? 0
  const baseAfterDiscount = isPercent(vatType) && v
    ? (totalPrice - servicesTotal) / (1 + v / 100)
    : totalPrice - servicesTotal - v
  const vatAmt = isPercent(vatType) ? baseAfterDiscount * v / 100 : v
  return { baseAfterDiscount, vatAmt, subtotalBeforeVat: totalPrice - vatAmt }
}
