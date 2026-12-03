import 'dotenv/config'
import { FreshsalesClient } from '../src/lib/freshsales-archive'
async function main(){
  const fs = new FreshsalesClient(process.env.FRESHSALES_DOMAIN!, process.env.FRESHSALES_API_KEY!)
  const d = await fs.get('/api/lists'); for (const l of d.lists) { let n: any = '?'; try { const c = await fs.get(`/api/lists/${l.id}/contacts?page=1&per_page=1`); n = c?.meta?.total } catch {} console.log(String(l.id).padEnd(14), String(n).padStart(6), l.name) }
}
main()
