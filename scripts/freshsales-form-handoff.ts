/**
 * Forms that reached only Freshsales → the ERP's own form intake (src/lib/freshsales-form-handoff.ts):
 * lead / enquiry / deal, owner by ERP rules (round-robin), "New lead" notice. The server's 15-min
 * create-only sync runs the same for the last 24 h; this is for a dry look or a longer catch-up.
 *
 *   npx tsx scripts/freshsales-form-handoff.ts dry [hours=24]
 *   npx tsx scripts/freshsales-form-handoff.ts apply [hours=24]
 *   npx tsx scripts/freshsales-form-handoff.ts apply 192 ids=113003810629,113003809735   (only these contacts)
 */
import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import { PrismaClient as CentralClient } from '@prisma/central-client'
import { handOffFreshsalesForms } from '../src/lib/freshsales-form-handoff'

const db = new PrismaClient()

async function main() {
  const mode = process.argv[2]
  if (mode !== 'dry' && mode !== 'apply') { console.log('usage: dry|apply [hours]'); return }
  const hours = Math.max(1, Number(process.argv[3] ?? 24) || 24)
  const contactIds = process.argv.find(a => a.startsWith('ids='))?.slice(4).split(',').map(x => x.trim()).filter(Boolean)
  const central = new CentralClient({ datasources: { db: { url: process.env.CENTRAL_DATABASE_URL } } })
  const tenant = await central.tenant.findFirst({ where: { databaseUrl: process.env.DATABASE_URL }, select: { id: true, slug: true } })
  await central.$disconnect()
  if (!tenant) throw new Error('tenant for DATABASE_URL not found')
  const r = await handOffFreshsalesForms(db, tenant, { sinceMs: hours * 3600_000, apply: mode === 'apply', contactIds })
  console.log(mode, `${hours}h`, r)
}
main().catch(e => { console.error(e); process.exit(1) }).finally(() => db.$disconnect())
