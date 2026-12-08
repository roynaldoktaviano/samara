/**
 * Backfill Deal.guestName / Deal.agentId (agent deals named after the guest, src/lib/deal-name.ts).
 *  1. Booked deals: agentId from the booking; an agent booking (source AGENT or deal booking type
 *     AGENT) whose guest isn't the lead (the agent) → guestName = the booked guest.
 *  2. Agent deals mirrored from Freshsales: the guest sales typed in the Freshsales deal name,
 *     "S1-D: Hannah Jayne (3 pax) - 14 Mar 26/3N" → "Hannah Jayne" — only that shape is trusted.
 * Only fills empty fields; raw SQL so Deal.updatedAt (board order) doesn't move. Every active tenant.
 *
 * Dry run: npx tsx scripts/backfill-deal-guest-name.ts
 * Apply:   npx tsx scripts/backfill-deal-guest-name.ts --apply
 */
import { PrismaClient as CentralClient } from '@prisma/central-client'
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
import { sameGuestName } from '../src/lib/deal-maker'
import { guestFromFreshsalesName, guestNameWords } from '../src/lib/deal-guest-name'

dotenv.config({ path: '.env.local' })
dotenv.config({ path: '.env' })

const APPLY = process.argv.includes('--apply')

/** The parsed guest is really the contact (a shared real word: "Kusuma Made" / "Kusuma Made Maria"). */
const isContact = (guest: string, lead: string | null) => { const l = new Set(guestNameWords(lead)); return guestNameWords(guest).some(w => l.has(w)) }

type Row = { id: string; lead: string | null; guest: string | null; agentId: string | null; source: string }

async function run(slug: string, db: PrismaClient) {
  const booked = await db.$queryRawUnsafe<{ id: string; lead: string | null; customer: string; agentId: string | null; bsource: string; btype: string | null; dAgent: string | null; dGuest: string | null }[]>(`
    SELECT d.id, l.name AS lead, c.name AS customer, b."agentId", b.source::text AS bsource, d."bookingType"::text AS btype, d."agentId" AS "dAgent", d."guestName" AS "dGuest"
    FROM "Deal" d JOIN "Booking" b ON b.id = d."bookingId" JOIN "Customer" c ON c.id = b."customerId" LEFT JOIN "Lead" l ON l.id = d."leadId"
    WHERE d."deletedAt" IS NULL AND (d."guestName" IS NULL OR d."agentId" IS NULL)`)
  const fs = await db.$queryRawUnsafe<{ id: string; lead: string | null; fsname: string }[]>(`
    SELECT d.id, l.name AS lead, f.name AS fsname
    FROM "Deal" d JOIN "FreshsalesDeal" f ON f.id = d."freshsalesDealId" LEFT JOIN "Lead" l ON l.id = d."leadId"
    WHERE d."deletedAt" IS NULL AND d."guestName" IS NULL AND d."bookingId" IS NULL AND d."bookingType" = 'AGENT'`).catch(() => [])

  const rows: Row[] = []
  for (const b of booked) {
    const agentBooking = b.bsource === 'AGENT' || b.btype === 'AGENT'
    const guest = !b.dGuest && agentBooking && b.lead && !sameGuestName(b.lead, b.customer) ? b.customer : null
    const agentId = !b.dAgent && b.agentId ? b.agentId : null
    if (guest || agentId) rows.push({ id: b.id, lead: b.lead, guest, agentId, source: 'booking' })
  }
  for (const f of fs) {
    const guest = guestFromFreshsalesName(f.fsname)
    if (guest && !sameGuestName(guest, f.lead) && !isContact(guest, f.lead)) rows.push({ id: f.id, lead: f.lead, guest, agentId: null, source: `fs: ${f.fsname.trim()}` })
  }

  console.log(`\n── ${slug}: ${rows.length} deal(s) (${rows.filter(r => r.source === 'booking').length} from bookings, ${rows.filter(r => r.source !== 'booking').length} from Freshsales names)`)
  for (const r of rows) console.log(`  ${r.id}  lead="${r.lead ?? '—'}"  →  guest=${r.guest ? `"${r.guest}"` : '—'}${r.agentId ? `  agent=${r.agentId}` : ''}   [${r.source}]`)
  if (!APPLY) return
  let n = 0
  for (const r of rows) {
    n += await db.$executeRawUnsafe(
      `UPDATE "Deal" SET "guestName" = COALESCE("guestName", $2), "agentId" = COALESCE("agentId", $3) WHERE id = $1`,
      r.id, r.guest, r.agentId,
    )
  }
  console.log(`  ✓ updated ${n}`)
}

async function main() {
  const central = new CentralClient({ datasources: { db: { url: process.env.CENTRAL_DATABASE_URL } } })
  const tenants = await central.tenant.findMany({ where: { isActive: true }, select: { slug: true, databaseUrl: true } })
  await central.$disconnect()
  for (const t of tenants) {
    const db = new PrismaClient({ datasources: { db: { url: t.databaseUrl } } })
    try { await run(t.slug, db) } catch (e) { console.error(`✗ ${t.slug}:`, (e as Error).message) } finally { await db.$disconnect() }
  }
  if (!APPLY) console.log('\nDry run — nothing written. Re-run with --apply.')
}

main().catch(e => { console.error(e); process.exit(1) })
