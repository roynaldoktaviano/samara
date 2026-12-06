/**
 * Re-applies the ERP's Meta DM webhook fields (incl. `standby`) to every connected brand Page and
 * Instagram Login account — connecting from Settings does the same, this is for accounts already
 * connected before a field was added (Roy, 5 Dec 2026: chats Freshchat held never reached the ERP).
 *
 *   npx tsx scripts/meta-dm-subscribe.ts           show what each account is subscribed to now
 *   npx tsx scripts/meta-dm-subscribe.ts --apply   subscribe them to PAGE_FIELDS / SUBSCRIBED_FIELDS
 *
 * The Meta App itself must also have `standby` ticked under Webhooks for the Page and Instagram
 * objects (App Dashboard → Webhooks), or Meta sends nothing for it.
 */
import 'dotenv/config'
import { centralDb } from '../src/lib/central-db'
import { getTenantSecret } from '../src/lib/tenant-secrets'
import { WHATSAPP_BRANDS, WHATSAPP_GRAPH_VERSION } from '../src/lib/whatsapp-brands'
import { META_DM_BRAND_SECRET_KEYS } from '../src/lib/meta-dm'
import { pageFieldsToSubscribe } from '../src/lib/facebook-login'
import { IG_GRAPH, IG_LOGIN_BRAND_KEYS, SUBSCRIBED_FIELDS } from '../src/lib/instagram-login'

const GRAPH = `https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION}`
const apply = process.argv.includes('--apply')

async function call(method: 'GET' | 'POST', url: string, token: string) {
  const res = await fetch(url, { method, headers: { Authorization: `Bearer ${token}` } })
  return res.json() as Promise<{ success?: boolean; data?: { name?: string; subscribed_fields?: string[] }[]; error?: { message?: string } }>
}

async function main() {
  const tenant = await centralDb.tenant.findFirst({ where: { databaseUrl: process.env.DATABASE_URL }, select: { id: true, slug: true } })
  if (!tenant) throw new Error('No tenant matches DATABASE_URL')
  console.log(`tenant ${tenant.slug}${apply ? '' : ' (dry run — add --apply to subscribe)'}`)
  for (const brand of WHATSAPP_BRANDS) {
    const k = META_DM_BRAND_SECRET_KEYS[brand]
    const [pageId, pageToken] = await Promise.all([getTenantSecret(tenant.id, k.pageId), getTenantSecret(tenant.id, k.pageToken)])
    if (pageId && pageToken) {
      if (apply) {
        // Keeps the fields this app already has (e.g. `leadgen` for Meta lead forms) — the POST
        // replaces the whole list, see pageFieldsToSubscribe.
        try {
          const fields = await pageFieldsToSubscribe(pageId, pageToken, await getTenantSecret(tenant.id, 'metaDmAppId'))
          const r = await call('POST', `${GRAPH}/${pageId}/subscribed_apps?${new URLSearchParams({ subscribed_fields: fields.join(',') })}`, pageToken)
          console.log(`${brand} Page: ${r.success ? `subscribed (${fields.join(',')})` : `FAILED ${r.error?.message ?? JSON.stringify(r)}`}`)
        } catch (e) {
          console.log(`${brand} Page: NOT CHANGED — ${(e as Error).message}`)
        }
      }
      const now = await call('GET', `${GRAPH}/${pageId}/subscribed_apps`, pageToken)
      console.log(`${brand} Page now:`, now.error?.message ?? (now.data ?? []).map(a => `${a.name}: ${(a.subscribed_fields ?? []).join(',')}`).join(' | '))
    }
    const igKeys = IG_LOGIN_BRAND_KEYS[brand]
    const igToken = await getTenantSecret(tenant.id, igKeys.token)
    if (igToken) {
      if (apply) {
        const r = await call('POST', `${IG_GRAPH}/me/subscribed_apps?${new URLSearchParams({ subscribed_fields: SUBSCRIBED_FIELDS.join(',') })}`, igToken)
        console.log(`${brand} Instagram Login: ${r.success ? 'subscribed' : `FAILED ${r.error?.message ?? JSON.stringify(r)}`}`)
      }
      const now = await call('GET', `${IG_GRAPH}/me/subscribed_apps`, igToken)
      console.log(`${brand} Instagram Login now:`, now.error?.message ?? (now.data ?? []).map(a => (a.subscribed_fields ?? []).join(',')).join(' | '))
    }
  }
}
main().catch(e => { console.error(e); process.exit(1) }).finally(() => process.exit(0))
