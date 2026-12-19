/**
 * One-off (Roy, 19 Dec 2026): every real booking gets a Sales Pipeline deal (src/lib/deal-booking.ts
 * ensureBookingDeal). Bookings made before that rule — straight from the Guests list, walk-ins, agent
 * bookings with no enquiry — have none. For each booking without a deal (not cancelled / on hold /
 * complimentary):
 *   1. a deal of the same guest / agent + trip (one strong match) is linked to it — an open one, or a
 *      Won one (a Freshsales sale never tied to its booking: linking it, not a new deal, avoids
 *      counting the sale twice), else
 *   2. a new deal is made (owner = the booking's salesperson, channel BOOKING, never uploaded to
 *      Google / Meta), dated when the booking was made,
 * then moved Booking Confirmation → Invoice → Won with the booking's real invoice / payment dates.
 * A booking whose deal was deleted on purpose (soft-deleted deal on it) is left alone.
 *
 * Dry run: npx tsx scripts/_backfill-booking-deals.tmp.ts            (every active tenant)
 * Apply:   npx tsx scripts/_backfill-booking-deals.tmp.ts --apply
 * One tenant: add --tenant=<slug>
 */
import { PrismaClient as CentralClient } from '@prisma/central-client'
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'

dotenv.config({ path: '.env.local' })
dotenv.config({ path: '.env' })

const APPLY = process.argv.includes('--apply')
const ONLY = process.argv.find(a => a.startsWith('--tenant='))?.slice('--tenant='.length) ?? null

async function run(slug: string, db: PrismaClient) {
  // Imported here so the lib's own Prisma imports load after dotenv
  const { dealCandidatesForBooking, pickAutoLinkDeal, ensureBookingDeal } = await import('../src/lib/deal-booking')

  const bookings = await db.booking.findMany({
    where: { status: { notIn: ['cancelled', 'on_hold'] }, isComplimentary: false, deals: { none: {} } },
    select: {
      id: true, bookingCode: true, status: true, source: true, tripType: true, startDate: true, guestCount: true, createdAt: true,
      agentId: true, customerId: true, salespersonId: true, totalPrice: true,
      customer: { select: { name: true } }, guests: { select: { customerId: true } },
      payments: { select: { status: true, invoiceGeneratedAt: true } },
    },
    orderBy: { createdAt: 'asc' },
  })
  console.log(`\n=== ${slug}: ${bookings.length} booking(s) without a deal`)
  if (!bookings.length) return

  const byYear = new Map<number, number>()
  let link = 0, linkWon = 0, create = 0, won = 0, invoice = 0, noOwner = 0, unsure = 0
  // ⚠ bookings are left for a manual check (Roy, 19 Dec 2026): a new deal there may count a sale twice
  const skip = new Set<string>()
  for (const b of bookings) {
    byYear.set(b.createdAt.getFullYear(), (byYear.get(b.createdAt.getFullYear()) ?? 0) + 1)
    const candidates = await dealCandidatesForBooking(db, {
      agentId: b.agentId, customerIds: [b.customerId, ...b.guests.map(g => g.customerId).filter((x): x is string => !!x)],
      tripType: b.tripType, startDate: b.startDate, guestCount: b.guestCount, salespersonId: b.salespersonId,
      includeWon: true,
    })
    const pick = pickAutoLinkDeal(candidates, b.salespersonId)
    // Same person already has an unbooked Won deal that didn't match this trip clearly — may be this sale
    const wonElsewhere = !pick && candidates.some(c => c.stage === 'CLOSED_WON')
    if (wonElsewhere) { unsure++; skip.add(b.id) }
    const paid = ['partially_paid', 'fully_paid', 'completed'].includes(b.status) || b.payments.some(p => p.status === 'confirmed')
    const invoiced = b.payments.some(p => p.invoiceGeneratedAt && !['cancelled', 'rejected'].includes(p.status))
    if (pick?.stage === 'CLOSED_WON') linkWon++; else if (pick) link++; else create++
    if (paid) won++; else if (invoiced) invoice++
    if (!pick && !b.salespersonId) noOwner++
    console.log(`  ${b.bookingCode.padEnd(16)} ${b.createdAt.toISOString().slice(0, 10)}  ${b.status.padEnd(15)} ${b.source.padEnd(6)} ${b.customer.name.slice(0, 28).padEnd(28)}  → ${pick ? `link ${pick.stage === 'CLOSED_WON' ? 'WON' : 'open'} deal ${pick.id} (${pick.name})` : wonElsewhere ? 'new deal ⚠ person has an unmatched Won deal' : 'new deal'}${paid ? ' · Won' : invoiced ? ' · Invoice' : ' · Booking Confirmation'}`)
  }
  console.log(`  by year: ${[...byYear].map(([y, n]) => `${y}: ${n}`).join(', ')}`)
  console.log(`  → link ${linkWon} Won deal(s) + ${link} open deal(s), create ${create} new deal(s) (${unsure} of them ⚠, ${noOwner} without a salesperson = no owner)`)
  console.log(`  → end stage: ${won} Won, ${invoice} Invoice, ${bookings.length - won - invoice} Booking Confirmation`)

  if (!APPLY) return
  let done = 0, failed = 0
  for (const b of bookings) {
    if (skip.has(b.id)) continue
    try {
      const r = await ensureBookingDeal(db, b.id, null, { backfill: true })
      if (r) done++
    } catch (e) {
      failed++
      console.error(`  ✗ ${b.bookingCode}:`, (e as Error).message)
    }
  }
  console.log(`  ✓ ${done} booking(s) now have a deal${failed ? `, ${failed} failed` : ''} · ${skip.size} ⚠ left for a manual check`)
}

async function main() {
  const central = new CentralClient({ datasources: { db: { url: process.env.CENTRAL_DATABASE_URL } } })
  const tenants = await central.tenant.findMany({ where: { isActive: true, ...(ONLY && { slug: ONLY }) }, select: { slug: true, databaseUrl: true } })
  await central.$disconnect()
  for (const t of tenants) {
    const db = new PrismaClient({ datasources: { db: { url: t.databaseUrl } } })
    try { await run(t.slug, db) } catch (e) { console.error(`✗ ${t.slug}:`, (e as Error).message) } finally { await db.$disconnect() }
  }
  if (!APPLY) console.log('\nDry run — nothing written. Re-run with --apply.')
}

main().catch(e => { console.error(e); process.exit(1) })
