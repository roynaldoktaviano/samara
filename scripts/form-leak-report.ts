/**
 * Website form check (src/lib/form-leak-report.ts) — read-only, notifies nobody.
 * The server runs the same check daily at 09:00 WITA and notifies ADMIN / OWNER.
 *
 *   npx tsx scripts/form-leak-report.ts [days=1]   check the last N full WITA days
 *
 * 1. ERP browser captures (src/lib/form-capture.ts): server copy / rescued / superseded / skipped.
 * 2. Freshsales cross-check: its form contacts without an ERP form enquiry (needs a fresh archive).
 */
import { PrismaClient } from '@prisma/client'
import { findFormLeaks, previousWitaDay } from '../src/lib/form-leak-report'
import { captureDaySummary } from '../src/lib/form-capture'

const db = new PrismaClient()

async function main() {
  const days = Math.max(1, Number(process.argv[2] ?? 1) || 1)
  const { to } = previousWitaDay()
  const from = new Date(+to - days * 24 * 60 * 60 * 1000)
  console.log(`${from.toISOString()} → ${to.toISOString()}`)

  const cap = await captureDaySummary(db, from, to).catch(e => { console.log('capture summary failed:', (e as Error).message); return null })
  if (cap) {
    console.log(`browser captures: ${cap.total} (${cap.withContact} with contact) — server ${cap.server}, rescued ${cap.rescued.length}, superseded ${cap.superseded}, pending ${cap.pending}, skipped ${JSON.stringify(cap.skipped)}; CF7 without capture ${cap.serverWithoutCapture}`)
    for (const [site, n] of Object.entries(cap.bySite)) console.log(`  ${site}: ${n.total} captures, ${n.rescued} rescued`)
    for (const r of cap.rescued) console.log(`  rescued ${r.at.toISOString().slice(0, 16)}  ${r.name}  ${r.email ?? ''}  | ${r.website ?? ''} | ${r.clientStatus ?? 'no answer'}`)
  }

  const r = await findFormLeaks(db, from, to)
  if (!r.ok) { console.log('Freshsales cross-check could not run:', r.reason); return }
  console.log(`Freshsales: ${r.checked} website-form contacts, ${r.missed.length} without an ERP form inquiry`)
  for (const m of r.missed) console.log(`  ${m.createdAt.toISOString().slice(0, 16)}  ${m.name}  ${m.email ?? ''}  | ${m.tripType ?? ''} | ${m.inErp ? 'in ERP (via FS sync)' : 'NOT in ERP'}`)
}
main().catch(e => { console.error(e); process.exit(1) }).finally(() => db.$disconnect())
