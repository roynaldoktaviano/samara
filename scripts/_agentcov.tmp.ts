import { PrismaClient } from '@prisma/client'
import * as fsys from 'fs'
const db = new PrismaClient()
async function main() {
  const L = JSON.parse(fsys.readFileSync(process.argv[2], 'utf8'))
  const sp = new Map<string, string>(); for (const p of L.pipes.deal_pipelines) for (const s of p.deal_stages) sp.set(String(s.id), p.name)
  const cs = [...new Set<string>(L.deals.filter((d: any) => sp.get(d.stage) === 'Agent Outreach Pipeline').flatMap((d: any) => d.contacts))]
  const [leads, custs, ag, agents] = await Promise.all([
    db.lead.findMany({ where: { freshsalesContactId: { in: cs } }, select: { freshsalesContactId: true, deletedAt: true } }),
    db.customer.findMany({ where: { freshsalesContactId: { in: cs } }, select: { freshsalesContactId: true } }),
    db.agentLeadContact.findMany({ where: { freshsalesContactId: { in: cs } }, select: { freshsalesContactId: true } }),
    db.agent.findMany({ select: { email: true } }),
  ])
  const lead = new Set(leads.filter(l => !l.deletedAt).map(l => l.freshsalesContactId)), cu = new Set(custs.map(c => c.freshsalesContactId)), a = new Set(ag.map(x => x.freshsalesContactId))
  const agentMail = new Set(agents.map(x => x.email?.toLowerCase()).filter(Boolean))
  const em = new Map<string, string>(L.contacts.map((c: any) => [c.id, (c.email ?? c.emails?.[0] ?? '').toLowerCase()]))
  const T: Record<string, number> = {}
  for (const c of cs) { const k = a.has(c) ? 'Agent Lead' : agentMail.has(em.get(c) ?? '~') ? 'Agent (master, by email)' : lead.has(c) ? 'Lead' : cu.has(c) ? 'Guest' : 'archive only'; T[k] = (T[k] ?? 0) + 1 }
  console.log('Agent Outreach contacts', cs.length, T)
}
main().finally(() => db.$disconnect())
