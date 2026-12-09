// Points Samara's stored logo at the new Samara Yachting wordmark (public/brand):
//   - central Tenant(slug=samara).logoUrl  → login tenant lookup, transition overlay, Super Admin
//   - samara SystemSetting 'company_info'.logoUrl → every print document (invoice, PO, payslip…)
// Run AFTER the deploy that ships public/brand/*.png — the DB is shared with prod, so applying
// it earlier would show a broken image on prod until the files exist there.
//
//   npx tsx scripts/set-samara-logo.ts           # dry run
//   npx tsx scripts/set-samara-logo.ts --apply   # write
import 'dotenv/config'
import { PrismaClient as Central } from '@prisma/central-client'
import { PrismaClient } from '@prisma/client'
import { SAMARA_LOGO } from '../src/lib/brand'

const APPLY = process.argv.includes('--apply')

async function main() {
  const central = new Central({ datasources: { db: { url: process.env.CENTRAL_DATABASE_URL } } })
  const tenant = await central.tenant.findUnique({ where: { slug: 'samara' }, select: { id: true, logoUrl: true, databaseUrl: true } })
  if (!tenant) throw new Error('samara tenant not found')

  console.log(`Tenant.logoUrl:        ${tenant.logoUrl}  →  ${SAMARA_LOGO}`)
  const db = new PrismaClient({ datasources: { db: { url: tenant.databaseUrl } } })
  const row = await db.systemSetting.findUnique({ where: { key: 'company_info' } })
  const info = row?.textValue ? JSON.parse(row.textValue) : null
  console.log(`company_info.logoUrl:  ${info?.logoUrl ?? '(no company_info row)'}  →  ${SAMARA_LOGO}`)

  if (!APPLY) {
    console.log('\nDry run — pass --apply to write.')
  } else {
    await central.tenant.update({ where: { id: tenant.id }, data: { logoUrl: SAMARA_LOGO } })
    if (row && info) {
      await db.systemSetting.update({ where: { key: 'company_info' }, data: { textValue: JSON.stringify({ ...info, logoUrl: SAMARA_LOGO }) } })
    }
    console.log('\nApplied. Users must log out/in once to pick up the new Tenant.logoUrl in their session.')
  }
  await db.$disconnect()
  await central.$disconnect()
}

main().catch(e => { console.error(e); process.exit(1) })
