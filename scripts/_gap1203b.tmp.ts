/** READ-ONLY: for FS contacts w/o live ERP record, is the PERSON in ERP by email/phone/name? */
import { PrismaClient } from '@prisma/client'
import * as fsys from 'fs'
const db = new PrismaClient()
const ph = (s: any) => { const d = String(s ?? '').replace(/\D/g, ''); return d.length >= 8 ? d.slice(-10) : '' }
const nm = (s: any) => String(s ?? '').toLowerCase().replace(/[^a-z]/g, '')
async function main(){
  const dir = process.argv[2]
  const rows = fsys.readFileSync(dir + '/contacts_not_live_in_erp.csv','utf8').split('\n').slice(1).map(l => { const m = [...l.matchAll(/"((?:[^"]|"")*)"/g)].map(x => x[1].replace(/""/g,'"')); return { id: m[0], name: m[1], email: m[2], phone: m[3], owner: m[4], created: m[5], bucket: m[6] } })
  const L = JSON.parse(fsys.readFileSync(dir + '/live.json','utf8')); const live = new Map<string, any>(L.contacts.map((c: any) => [c.id, c]))
  const [leads, custs, wa, ig] = await Promise.all([
    db.lead.findMany({ where: { deletedAt: null }, select: { id: true, email: true, phone: true, name: true } as any }),
    db.customer.findMany({ where: { deletedAt: null }, select: { id: true, email: true, phone: true, name: true } as any }),
    db.$queryRawUnsafe<any[]>(`SELECT 1`), db.$queryRawUnsafe<any[]>(`SELECT 1`),
  ])
  const E = new Set<string>(), P = new Set<string>(), N = new Set<string>()
  for (const r of [...leads, ...custs] as any[]) { if (r.email) E.add(r.email.toLowerCase().trim()); const p = ph(r.phone); if (p) P.add(p); if (r.name) N.add(nm(r.name)) }
  const T: Record<string, number> = {}; const out = ['id,name,email,phone,created,bucket,match']
  for (const r of rows) { const c = live.get(r.id); const emails = [c?.email, ...(c?.emails ?? [])].filter(Boolean).map((e: string) => e.toLowerCase().trim())
    const m = emails.some(e => E.has(e)) ? 'same email in ERP' : (ph(r.phone) && P.has(ph(r.phone))) ? 'same phone in ERP' : (nm(r.name).length > 4 && N.has(nm(r.name))) ? 'same name only' : 'NOT in ERP'
    const k = `${r.bucket.split(' | ')[0]} → ${m}`; T[k] = (T[k] ?? 0) + 1; out.push([r.id, r.name, r.email, r.phone, r.created, r.bucket, m].map(v => `"${String(v ?? '').replace(/"/g,'""')}"`).join(',')) }
  for (const [k, v] of Object.entries(T).sort()) console.log(String(v).padStart(6), k)
  fsys.writeFileSync(dir + '/contacts_person_match.csv', out.join('\n'))
  const nf = out.filter(l => l.endsWith('"NOT in ERP"')); console.log('sample NOT in ERP:'); nf.slice(0, 15).forEach(l => console.log(' ', l.slice(0, 160)))
}
main().finally(()=>db.$disconnect())
