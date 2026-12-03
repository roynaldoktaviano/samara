/** READ-ONLY probe of Freshsales totals per entity */
import 'dotenv/config'
import { FreshsalesClient } from '../src/lib/freshsales-archive'
async function main(){
  const fs = new FreshsalesClient(process.env.FRESHSALES_DOMAIN!, process.env.FRESHSALES_API_KEY!)
  const tryGet = async (label: string, p: string, key: string) => { try { const d = await fs.get(p); console.log(label.padEnd(26), 'total', d?.meta?.total ?? d?.meta?.total_count ?? '?', 'page len', (d?.[key]??[]).length) } catch(e:any){ console.log(label, 'ERR', String(e.message).slice(0,120)) } }
  await tryGet('tasks open', '/api/tasks?filter=open&page=1&per_page=1', 'tasks')
  await tryGet('tasks completed', '/api/tasks?filter=completed&page=1&per_page=1', 'tasks')
  await tryGet('tasks overdue', '/api/tasks?filter=overdue&page=1&per_page=1', 'tasks')
  await tryGet('appointments past', '/api/appointments?filter=past&page=1&per_page=1', 'appointments')
  await tryGet('appointments upcoming', '/api/appointments?filter=upcoming&page=1&per_page=1', 'appointments')
  await tryGet('sales_activities', '/api/sales_activities?page=1&per_page=1', 'sales_activities')
  try { const v = await fs.get('/api/sales_accounts/filters'); const all = (v?.filters??[]).find((f:any)=>/all/i.test(f.name)); console.log('account views', (v?.filters??[]).map((f:any)=>f.name+':'+f.id).join(' | ')); if (all) await tryGet('sales_accounts (all view)', `/api/sales_accounts/view/${all.id}?page=1&per_page=1`, 'sales_accounts') } catch(e:any){ console.log('accounts ERR', e.message) }
  try { const d = await fs.post('/api/filtered_search/sales_account?page=1&per_page=1', { filter_rule: [] }); console.log('sales_accounts search total', d?.meta?.total) } catch(e:any){ console.log('acct search ERR', String(e.message).slice(0,100)) }
}
main()
