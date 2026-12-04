/**
 * Website forms the CF7 → ERP webhook missed (src/lib/form-leak-report.ts) — read-only, notifies nobody.
 * The server runs the same check daily at 09:00 WITA and notifies ADMIN / OWNER.
 *
 *   npx tsx scripts/form-leak-report.ts [days=1]   check the last N full WITA days
 */
import { PrismaClient } from '@prisma/client'
import { findFormLeaks, previousWitaDay } from '../src/lib/form-leak-report'

const db = new PrismaClient()

async function main() {
  const days = Math.max(1, Number(process.argv[2] ?? 1) || 1)
  const { to } = previousWitaDay()
  const from = new Date(+to - days * 24 * 60 * 60 * 1000)
  const r = await findFormLeaks(db, from, to)
  if (!r.ok) { console.log('check could not run:', r.reason); return }
  console.log(`${from.toISOString()} → ${to.toISOString()}: ${r.checked} website-form contacts in Freshsales, ${r.missed.length} without an ERP form inquiry`)
  for (const m of r.missed) console.log(`  ${m.createdAt.toISOString().slice(0, 16)}  ${m.name}  ${m.email ?? ''}  | ${m.tripType ?? ''} | ${m.inErp ? 'in ERP (via FS sync)' : 'NOT in ERP'}`)
}
main().catch(e => { console.error(e); process.exit(1) }).finally(() => db.$disconnect())
