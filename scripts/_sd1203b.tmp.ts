import { PrismaClient } from '@prisma/client'
import * as fsys from 'fs'
const db = new PrismaClient()
async function main(){ const rows = JSON.parse(fsys.readFileSync(process.argv[2],'utf8'))
  const ds = await db.deal.findMany({ where: { freshsalesDealId: { in: rows.map((r: any) => r[0]) } }, select: { freshsalesDealId: true, deletedAt: true, isTest: true, leadId: true } })
  const m = new Map(ds.map(d => [d.freshsalesDealId, d])); const T: Record<string, number> = {}
  for (const r of rows) { const d = m.get(r[0]); const k = !d ? 'deal NOT in ERP' : d.deletedAt ? 'deal deleted in ERP' : d.isTest ? 'deal isTest' : 'deal live in ERP'; T[k+' / '+r[2]] = (T[k+' / '+r[2]]??0)+1; if (!d || d.deletedAt) console.log(' ', k, '|', r[2], '|', r[3], '|', String(r[1]).slice(0,70)) }
  console.log(T)
}
main().finally(()=>db.$disconnect())
