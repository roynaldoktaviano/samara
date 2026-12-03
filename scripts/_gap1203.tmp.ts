/** READ-ONLY: classify live FS contacts that have no live ERP Lead/Guest/AgentLead */
import { PrismaClient } from '@prisma/client'
import * as fsys from 'fs'
const db = new PrismaClient()
async function main(){
  const dir = process.argv[2]; const L = JSON.parse(fsys.readFileSync(dir + '/live.json','utf8'))
  const [leads, custs, ag, fcConv, arch] = await Promise.all([
    db.lead.findMany({ where: { freshsalesContactId: { not: null } }, select: { freshsalesContactId: true, deletedAt: true, mergedIntoId: true } as any }).catch(()=>db.lead.findMany({ where: { freshsalesContactId: { not: null } }, select: { freshsalesContactId: true, deletedAt: true } })),
    db.customer.findMany({ where: { freshsalesContactId: { not: null } }, select: { freshsalesContactId: true, deletedAt: true } }),
    db.agentLeadContact.findMany({ select: { freshsalesContactId: true } }),
    db.$queryRawUnsafe<any[]>(`SELECT DISTINCT "contactFsId" id FROM "FreshchatConversation" WHERE "contactFsId" IS NOT NULL`),
    db.$queryRawUnsafe<any[]>(`WITH e AS (SELECT unnest("contactFsIds") id, count(*) n FROM "FreshsalesConversation" GROUP BY 1), t AS (SELECT "contactFsId" id, count(*) n FROM "FreshsalesTimelineEvent" GROUP BY 1) SELECT c.id, coalesce(e.n,0)::int emails, coalesce(t.n,0)::int tl FROM "FreshsalesContact" c LEFT JOIN e ON e.id=c.id LEFT JOIN t ON t.id=c.id`),
  ])
  const live = new Map<string, any>(); for (const l of leads as any[]) if (!l.deletedAt) live.set(l.freshsalesContactId, 'Lead'); for (const c of custs) if (!c.deletedAt && !live.has(c.freshsalesContactId!)) live.set(c.freshsalesContactId!, 'Guest'); for (const a of ag) if (!live.has(a.freshsalesContactId)) live.set(a.freshsalesContactId, 'Agent')
  const del = new Map<string, any>(); for (const l of leads as any[]) if (l.deletedAt) del.set(l.freshsalesContactId, l)
  const fc = new Set(fcConv.map(r => r.id)); const A = new Map(arch.map(r => [r.id, r]))
  const T: Record<string, number> = {}; const t = (k: string) => T[k] = (T[k] ?? 0) + 1
  const out: string[] = ['id,name,email,phone,owner,created,bucket']
  for (const c of L.contacts) {
    if (live.has(c.id)) continue
    const a = A.get(c.id); const hasPhone = !!c.phone; const hasEmail = !!(c.email || c.emails?.length)
    const b = `${del.has(c.id) ? 'ERP lead soft-deleted' : 'not in ERP'} | ${hasEmail ? 'email' : hasPhone ? 'phone only' : 'no email/phone'} | ${fc.has(c.id) ? 'has Freshchat' : 'no chat'} | ${(a?.emails ?? 0) + (a?.tl ?? 0) > 0 ? 'has history' : 'no history'}`
    t(b); out.push([c.id, c.name, c.email, c.phone, c.owner, c.created, b].map(v => `"${String(v ?? '').replace(/"/g,'""')}"`).join(','))
  }
  for (const [k, v] of Object.entries(T).sort((a,b)=>b[1]-a[1])) console.log(String(v).padStart(6), k)
  fsys.writeFileSync(dir + '/contacts_not_live_in_erp.csv', out.join('\n'))
  const why = await db.$queryRawUnsafe<any[]>(`SELECT date_trunc('day',"deletedAt")::date d, count(*)::int n FROM "Lead" WHERE "freshsalesContactId" IS NOT NULL AND "deletedAt" IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 12`)
  console.log('soft-deleted FS leads by day', why)
}
main().finally(()=>db.$disconnect())
