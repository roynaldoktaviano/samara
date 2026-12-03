import 'dotenv/config'
import { FreshsalesClient } from '../src/lib/freshsales-archive'
async function main(){
  const fs = new FreshsalesClient(process.env.FRESHSALES_DOMAIN!, process.env.FRESHSALES_API_KEY!)
  for (const [l,p] of [['products','/api/cpq/products?page=1&per_page=1'],['cpq docs','/api/cpq/cpq_documents?page=1&per_page=1'],['contact lists','/api/lists'],['sequences','/api/sales_sequences?page=1&per_page=1']] as const) {
    try { const d = await fs.get(p); console.log(l, JSON.stringify(d?.meta ?? Object.keys(d ?? {})).slice(0,200), Object.entries(d??{}).map(([k,v])=>k+':'+(Array.isArray(v)?v.length:'')).join(' ')) } catch(e:any){ console.log(l,'ERR',String(e.message).slice(0,100)) }
  }
}
main()
