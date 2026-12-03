/** READ-ONLY: pull a live snapshot of ALL Freshsales contacts + deals (no DB writes). Usage: tsx _fs-live-snapshot.tmp.ts <outDir> */
import 'dotenv/config'
import * as fsys from 'fs'
import { FreshsalesClient } from '../src/lib/freshsales-archive'
async function main() {
  const out = process.argv[2]; const fs = new FreshsalesClient(process.env.FRESHSALES_DOMAIN!, process.env.FRESHSALES_API_KEY!)
  const owners = await fs.get('/api/selector/owners')
  const pipes = await fs.get('/api/selector/deal_pipelines?include=deal_stages')
  const csTotal = (await fs.post('/api/filtered_search/contact?page=1&per_page=1', { filter_rule: [] }))?.meta?.total
  const deals: any[] = []; let dTotal: number | null = null
  for (let page = 1; page <= 500; page++) {
    const d = await fs.post(`/api/filtered_search/deal?page=${page}&per_page=100&sort=created_at&sort_type=asc&include=owner,contacts,deal_stage`, { filter_rule: [] })
    const l = d?.deals ?? []; dTotal = d?.meta?.total ?? dTotal
    for (const x of l) deals.push({ id: String(x.id), name: x.name, amount: x.amount, stage: String(x.deal_stage_id ?? ''), owner: x.owner_id ? String(x.owner_id) : null, contacts: (x.contact_ids ?? []).map(String), stageRaw: x.deal_stage_id, created: x.created_at, updated: x.updated_at })
    if (!l.length) break
  }
  console.log('deals', deals.length, 'meta total', dTotal, 'req', fs.requests)
  const contacts: any[] = []; let cTotal: number | null = null
  for (let page = 1; page <= 600; page++) {
    const d = await fs.get(`/api/contacts/view/13000726037?page=${page}&per_page=100&sort=created_at&sort_type=asc&include=owner`)
    const l = d?.contacts ?? []; cTotal = d?.meta?.total ?? cTotal
    for (const c of l) contacts.push({ id: String(c.id), name: c.display_name, email: c.email ?? null, emails: (c.emails ?? []).map((e: any) => e.value), phone: c.mobile_number ?? c.work_number ?? null, owner: c.owner_id ? String(c.owner_id) : null, created: c.created_at, updated: c.updated_at })
    if (!l.length) break
  }
  console.log('contacts', contacts.length, 'view total', cTotal, 'filtered_search total', csTotal, 'req', fs.requests)
  fsys.writeFileSync(out + '/live.json', JSON.stringify({ at: new Date().toISOString(), owners, pipes, csTotal, dTotal, cTotal, deals, contacts }))
}
main().catch(e => { console.error(e); process.exit(1) })
