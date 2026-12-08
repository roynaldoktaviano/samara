/**
 * Import Freshsales deal tasks into the ERP (src/lib/freshsales-tasks.ts). Dry run by default.
 * Needs the Todo task columns first: npx tsx scripts/migrate-deal-tasks.ts
 *
 * Run: npx tsx --env-file=.env scripts/freshsales-task-import.ts [--apply] [--all] [--days=30]
 *   default  open deals + deals won / lost in the last --days (what the hourly server job does)
 *   --all    every deal with a Freshsales id (backfill — ~16k requests, hours under the rate limit)
 */
import { PrismaClient } from '@prisma/client'
import { FreshsalesClient } from '../src/lib/freshsales-archive'
import { importFreshsalesTasks } from '../src/lib/freshsales-tasks'

const db = new PrismaClient()

async function main() {
  const args = process.argv.slice(2)
  const apply = args.includes('--apply')
  const days = Number(args.find(a => a.startsWith('--days='))?.split('=')[1]) || 30
  const domain = process.env.FRESHSALES_DOMAIN, key = process.env.FRESHSALES_API_KEY
  if (!domain || !key) throw new Error('FRESHSALES_DOMAIN / FRESHSALES_API_KEY missing from env')
  const fs = new FreshsalesClient(domain, key)
  const r = await importFreshsalesTasks(db, fs, { apply, scope: args.includes('--all') ? 'all' : 'open', recentDays: days })
  console.log(apply ? 'APPLIED' : 'DRY RUN (add --apply to write)', r)
}

main().catch(e => { console.error(e); process.exit(1) }).finally(() => db.$disconnect())
