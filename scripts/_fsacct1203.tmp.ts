/** READ-ONLY: FS sales accounts (companies) vs ERP Agent / AgentLead by name */
import 'dotenv/config'
import * as fsys from 'fs'
import { PrismaClient } from '@prisma/client'
import { FreshsalesClient } from '../src/lib/freshsales-archive'
const db = new PrismaClient()
const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
async function main(){
  const fs = new FreshsalesClient(process.env.FRESHSALES_DOMAIN!, process.env.FRESHSALES_API_KEY!)
  const accts: any[] = []
  for (let page = 1; page <= 100; page++) { const d = await fs.get(`/api/sales_accounts/view/13000726059?page=${page}&per_page=100&sort=created_at&sort_type=asc`); const l = d?.sales_accounts ?? []; accts.push(...l); if (!l.length) break }
  fsys.writeFileSync(process.argv[2] + '/accounts.json', JSON.stringify(accts))
  const [agents, al, alc] = await Promise.all([db.agent.findMany({ select: { name: true, email: true } }), db.agentLead.findMany({ select: { name: true } }), db.agentLeadContact.findMany({ select: { name: true } })])
  const names = new Set<string>(); for (const a of agents as any[]) { names.add(norm(a.name)); if (a.companyName) names.add(norm(a.companyName)) } for (const a of al) names.add(norm(a.name)); for (const a of alc) names.add(norm(a.name))
  const missing = accts.filter(a => !names.has(norm(a.name)))
  console.log('FS accounts', accts.length, '| matched by name in ERP Agent/AgentLead', accts.length - missing.length, '| not found', missing.length)
  const keys = new Set<string>(); for (const a of accts) Object.keys(a).forEach(k => keys.add(k)); console.log('fields', [...keys].join(','))
  fsys.writeFileSync(process.argv[2] + '/accounts_missing.csv', 'id,name,website,phone,created\n' + missing.map(a => [a.id, a.name, a.website, a.phone, a.created_at].map(v => `"${String(v ?? '').replace(/"/g,'""')}"`).join(',')).join('\n'))
}
main().finally(()=>db.$disconnect())
