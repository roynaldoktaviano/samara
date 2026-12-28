/**
 * Manual run of the Instagram comments sync (syncInstagramComments, src/lib/social-comments.ts) —
 * the same job the server runs every 10 min (instrumentation-node.ts, IG_COMMENTS_SYNC).
 * Dry run by default: reads Graph, compares with the DB, prints counts, writes nothing.
 *
 *   npx tsx scripts/ig-comments-sync.ts                  # dry run, newest 50 posts per brand
 *   npx tsx scripts/ig-comments-sync.ts --full           # dry run, every post (~3 min)
 *   npx tsx scripts/ig-comments-sync.ts --full --apply   # write
 *   --tenant=<slug>  (default: samara)
 */
import { PrismaClient } from '@prisma/client'
import { centralDb } from '@/lib/central-db'
import { syncInstagramComments } from '@/lib/social-comments'

const args = process.argv.slice(2)
const apply = args.includes('--apply')
const full = args.includes('--full')
const slug = args.find(a => a.startsWith('--tenant='))?.split('=')[1] ?? 'samara'

async function main() {
  const tenant = await centralDb.tenant.findFirst({ where: { slug }, select: { id: true, databaseUrl: true } })
  if (!tenant) throw new Error(`No tenant "${slug}"`)
  const db = new PrismaClient({ datasources: { db: { url: tenant.databaseUrl } } })
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} · ${full ? 'all posts' : 'newest 50 posts'} · tenant ${slug}`)
  try {
    const results = await syncInstagramComments(db, tenant.id, { apply, full, log: console.log })
    if (!results.length) console.log('No brand has an Instagram account id + Page token')
    if (!apply) console.log('\nNothing written. Add --apply to write.')
  } finally {
    await db.$disconnect()
  }
}
main().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => process.exit())
