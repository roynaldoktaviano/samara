/** READ-ONLY: Freshsales contacts created since <cutoff> that have no matching person in the ERP.
 *  Match = FS contact id, any email, or phone (last 9 digits) against Lead / Customer / AgentLeadContact / NewsletterSubscriber.
 *  Usage: tsx scripts/_fs-missing-recent.tmp.ts 2026-11-01 <outCsv> */
import 'dotenv/config'
import * as fsys from 'fs'
import { PrismaClient } from '@prisma/client'
import { FreshsalesClient } from '../src/lib/freshsales-archive'
const db = new PrismaClient()
const digits = (p?: string | null) => (p ?? '').replace(/\D/g, '')
const tail = (p?: string | null) => { const d = digits(p); return d.length >= 8 ? d.slice(-9) : null }
const low = (e?: string | null) => (e ?? '').trim().toLowerCase() || null

async function main() {
  const cutoff = new Date(process.argv[2] ?? '2026-11-01')
  const out = process.argv[3]
  const fs = new FreshsalesClient(process.env.FRESHSALES_DOMAIN!, process.env.FRESHSALES_API_KEY!, () => {})
  const owners = await fs.get('/api/selector/owners')
  const ownerName = new Map<string, string>((owners?.users ?? []).map((u: any) => [String(u.id), u.display_name ?? u.name]))
  const sources = await fs.get('/api/selector/lead_sources').catch(() => null)
  const sourceName = new Map<string, string>((sources?.lead_sources ?? []).map((s: any) => [String(s.id), s.name]))

  const contacts: any[] = []
  outer: for (let page = 1; page <= 100; page++) {
    const d = await fs.get(`/api/contacts/view/13000726037?page=${page}&per_page=100&sort=created_at&sort_type=desc&include=owner`)
    const l = d?.contacts ?? []
    if (!l.length) break
    for (const c of l) { if (new Date(c.created_at) < cutoff) break outer; contacts.push(c) }
  }
  const dealsByContact = new Map<string, any[]>()
  const [leads, custs, agents, subs, igs, was] = await Promise.all([
    db.lead.findMany({ select: { id: true, name: true, email: true, phone: true, instagram: true, freshsalesContactId: true, deletedAt: true, createdAt: true, owner: { select: { name: true } } } }),
    db.customer.findMany({ select: { id: true, name: true, email: true, phone: true, freshsalesContactId: true, deletedAt: true } }),
    db.agentLeadContact.findMany({ select: { freshsalesContactId: true, email: true, whatsapp: true } }),
    db.newsletterSubscriber.findMany({ select: { email: true } }),
    db.instagramConversation.findMany({ select: { igUsername: true, displayName: true, leadId: true, assignedTo: { select: { name: true } } } }),
    db.whatsappConversation.findMany({ select: { phone: true, contactName: true } }),
  ])
  const byFs = new Map<string, string>(), byEmail = new Map<string, string>(), byPhone = new Map<string, string>(), byIg = new Map<string, string>()
  const ig = (h?: string | null) => (h ?? '').trim().toLowerCase().replace(/^@/, '') || null
  const put = (m: Map<string, string>, k: string | null, v: string) => { if (k && !m.has(k)) m.set(k, v) }
  for (const l of leads) { const tag = `Lead${l.deletedAt ? ' (deleted)' : ''}: ${l.name}${l.owner ? ' / ' + l.owner.name : ''}`; if (l.freshsalesContactId) put(byFs, l.freshsalesContactId, tag); put(byEmail, low(l.email), tag); put(byPhone, tail(l.phone), tag); put(byIg, ig(l.instagram), tag) }
  for (const c of custs) { const tag = `Guest${c.deletedAt ? ' (deleted)' : ''}: ${c.name}`; if (c.freshsalesContactId) put(byFs, c.freshsalesContactId, tag); put(byEmail, low(c.email), tag); put(byPhone, tail(c.phone), tag) }
  for (const a of agents) { put(byFs, a.freshsalesContactId, 'Agent Lead'); put(byEmail, low(a.email), 'Agent Lead'); put(byPhone, tail(a.whatsapp), 'Agent Lead') }
  for (const g of igs) put(byIg, ig(g.igUsername), `IG chat${g.leadId ? ' (lead)' : ' (no lead)'}${g.assignedTo ? ' / ' + g.assignedTo.name : ''}`)
  for (const w of was) put(byPhone, tail(w.phone), `WA chat: ${w.contactName ?? ''}`)
  for (const s of subs) put(byEmail, low(s.email), 'Newsletter subscriber only')

  const rows = ['fsId,created,name,email,phone,fsOwner,leadSource,formSource,fsDeals,matchedBy,erpRecord']
  const tally: Record<string, number> = {}
  const missing: any[] = []
  for (const c of contacts) {
    const id = String(c.id)
    const emails = [c.email, ...(c.emails ?? []).map((e: any) => e.value)].map(low).filter(Boolean) as string[]
    const phones = [c.mobile_number, c.work_number, c.custom_field?.cf_whatsapp_number, c.custom_field?.cf_mobile_number_backup, ...(c.phone_numbers ?? []).map((p: any) => p.value)].map(tail).filter(Boolean) as string[]
    let how = '', rec = ''
    if (byFs.has(id)) { how = 'fsId'; rec = byFs.get(id)! }
    else { const e = emails.find(e => byEmail.has(e)); if (e) { how = 'email'; rec = byEmail.get(e)! } else { const p = phones.find(p => byPhone.has(p)); if (p) { how = 'phone'; rec = byPhone.get(p)! } else { const h = ig(c.display_name); if (h && !h.includes(' ') && byIg.has(h)) { how = 'ig handle'; rec = byIg.get(h)! } } } }
    if (rec === 'Newsletter subscriber only') how = 'email (subscriber only)'
    const key = !how ? 'NOT IN ERP' : rec.includes('(deleted)') ? `only deleted record (${how})` : `in ERP via ${how}`
    tally[key] = (tally[key] ?? 0) + 1
    const deals = (dealsByContact.get(id) ?? []).map((d: any) => d.name).join(' | ')
    const r = { id, created: c.created_at, name: c.display_name ?? [c.first_name, c.last_name].filter(Boolean).join(' '), email: emails[0] ?? '', phone: c.mobile_number ?? c.work_number ?? '', owner: ownerName.get(String(c.owner_id)) ?? (c.owner_id ? String(c.owner_id) : ''), src: sourceName.get(String(c.lead_source_id)) ?? '', form: [c.custom_field?.cf_form_source, c.custom_field?.cf_utm_source, c.custom_field?.cf_trip_type].filter(Boolean).join('/'), deals, how, rec }
    rows.push(Object.values(r).map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
    if (!how || rec.includes('(deleted)') || how.startsWith('email (subscriber')) missing.push(r)
  }
  for (const m of missing) { const one = await fs.get(`/api/contacts/${m.id}?include=deals`); m.deals = (one?.deals ?? []).map((d: any) => `${d.name}`).join(' | '); m.waChat = one?.contact?.custom_field?.cf_whatsapp_number ?? '' }
  if (out) fsys.writeFileSync(out, rows.join('\n'))
  console.log(`FS contacts created since ${cutoff.toISOString().slice(0, 10)}: ${contacts.length} (FS requests ${fs.requests})`)
  console.log(tally)
  const byDay: Record<string, { all: number; miss: number }> = {}
  for (const c of contacts) { const d = c.created_at.slice(0, 10); byDay[d] ??= { all: 0, miss: 0 }; byDay[d].all++ }
  for (const m of missing) byDay[m.created.slice(0, 10)].miss++
  console.log('\nper day (all / not in ERP):'); for (const [d, v] of Object.entries(byDay).sort()) console.log(' ', d, String(v.all).padStart(3), String(v.miss).padStart(3))
  console.log('\nNOT IN ERP (or only deleted / subscriber):')
  for (const m of missing.sort((a, b) => a.created.localeCompare(b.created))) console.log(` ${m.created.slice(0, 16)} | ${m.name} | ${m.email} | ${m.phone} | owner ${m.owner} | src ${m.src} ${m.form} | deals: ${m.deals || '-'} | ${m.how || '-'} ${m.rec}`)
}
main().catch(e => { console.error(e); process.exit(1) }).finally(() => db.$disconnect())
