import { PrismaClient } from '@prisma/client'
import * as fsys from 'fs'
const db = new PrismaClient()
async function main(){ const ids = fsys.readFileSync(process.argv[2],'utf8').split('\n')
  const r = await db.lead.findMany({ where: { freshsalesContactId: { in: ids } }, select: { name: true, email: true, source: true, stage: true, deletedAt: true, createdAt: true } as any, take: 2000 })
  const T: Record<string, number> = {}; for (const x of r as any[]) { const k = `${x.deletedAt?.toISOString().slice(0,10)} src=${x.source} stage=${x.stage}`; T[k] = (T[k]??0)+1 }
  for (const [k,v] of Object.entries(T).sort((a,b)=>b[1]-a[1]).slice(0,15)) console.log(v, k)
  console.log((r as any[]).slice(0,8).map(x=>`${x.name} <${x.email}> ${x.source}`).join('\n'))
}
main().finally(()=>db.$disconnect())
