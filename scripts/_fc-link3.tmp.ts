import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import { looksLikeTest } from '../src/lib/deal-quality'
const db = new PrismaClient()
async function main() {
  const a = await db.$queryRawUnsafe<any[]>(`SELECT l.name, fd.name deal, s.name stage, fd."fsCreatedAt" FROM "Lead" l JOIN "FreshsalesDeal" fd ON fd.id=l."freshsalesDealId" LEFT JOIN "FreshsalesLookup" s ON s.kind='DEAL_STAGE' AND s."fsId"=fd."stageFsId" WHERE l."deletedAt" IS NULL AND NOT EXISTS (SELECT 1 FROM "Deal" d WHERE d."freshsalesDealId"=l."freshsalesDealId" AND d."deletedAt" IS NULL)`)
  const t = a.filter(x => looksLikeTest(x.deal, x.name))
  console.log('Lead.fsDealId w/o Deal:', a.length, 'test-like:', t.length, 'stages:', a.reduce((m: any, x) => (m[x.stage] = (m[x.stage] ?? 0) + 1, m), {}))
  console.log(a.filter(x => !looksLikeTest(x.deal, x.name)).slice(0, 8).map(x => `${x.name} | ${x.deal} | ${x.stage}`))
}
main().finally(() => db.$disconnect())
