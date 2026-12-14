import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { db } from '@/lib/db'
import { centralDb } from '@/lib/central-db'
import { getTenantDb } from '@/lib/tenant-db'
import { getDb } from '@/lib/get-db'
import { roleMatches } from '@/lib/role-utils'
import { tenantBrands } from '@/lib/whatsapp-brands'
import { logSheetSyncRun } from '@/lib/sheet-sync-log'
import { metaAdsConfig, refreshLinkedSpend, syncAccount, syncCampaign, syncMetaAdsTenant } from '@/lib/meta-ads-insights'

const ALLOWED = ['ADMIN', 'MARKETING', 'SUPER_ADMIN']

// Cron (instrumentation-node.ts, twice a day): every tenant's Meta ad accounts, last 7 days, then the
// linked campaign channels' spend. Logged in Marketing › Sheet Sync Log (job META_ADS_STATS).
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const tenants = await centralDb.tenant.findMany({ where: { isActive: true }, select: { id: true, slug: true, databaseUrl: true } })
  const results: Record<string, unknown>[] = []
  for (const t of tenants) {
    const client = t.databaseUrl === process.env.DATABASE_URL ? db : getTenantDb(t.databaseUrl)
    const startedAt = new Date()
    try {
      const cfg = await metaAdsConfig(t.id, tenantBrands(t.slug))
      if (!cfg.token || !cfg.accounts.length) { results.push({ tenant: t.slug, skipped: 'not configured' }); continue }
      const r = await syncMetaAdsTenant(client, cfg)
      const failed = r.ok ? r.perAccount.filter(a => a.error) : []
      await logSheetSyncRun(client, {
        job: 'META_ADS_STATS', startedAt,
        status: !r.ok || failed.length ? 'FAILED' : 'SUCCESS',
        rowsWritten: r.ok ? r.perAccount.reduce((s, a) => s + (a.rows ?? 0), 0) : 0,
        message: !r.ok ? r.reason : failed.length ? failed.map(a => `${a.accountId}: ${a.error}`).join(' · ') : `${r.spendUpdated} linked channel(s) spend updated`,
        detail: r,
      })
      results.push({ tenant: t.slug, ...r })
    } catch (err) {
      console.error('[meta-ads sync]', t.slug, err)
      const reason = err instanceof Error ? err.message : 'failed'
      results.push({ tenant: t.slug, ok: false, reason })
      await logSheetSyncRun(client, { job: 'META_ADS_STATS', status: 'FAILED', startedAt, message: reason })
    }
  }
  return NextResponse.json({ ok: true, results })
}

// Marketing, by hand: body { externalCampaignId } re-pulls that campaign's whole life (+ its channel's
// spend); body { days } re-pulls every configured account of this tenant for that many days (max 180).
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const user = session.user as { tenantId?: string; tenantSlug?: string }
  const client = await getDb(session)
  const cfg = await metaAdsConfig(user.tenantId ?? '', tenantBrands(user.tenantSlug))
  if (!cfg.token) return NextResponse.json({ error: 'Meta Ads is not connected — set the Meta Ads Access Token in Super Admin › Secrets' }, { status: 400 })

  const body = (await req.json().catch(() => ({}))) as { externalCampaignId?: string; days?: number }
  try {
    if (body.externalCampaignId) {
      const id = String(body.externalCampaignId).replace(/\D/g, '')
      if (!id) return NextResponse.json({ error: 'Bad campaign id' }, { status: 400 })
      const rows = await syncCampaign(client, cfg.token, id)
      const channels = await client.campaignChannel.findMany({ where: { type: 'META_ADS', externalCampaignId: id }, select: { id: true } })
      const spendUpdated = channels.length ? await refreshLinkedSpend(client, cfg.token, channels.map(c => c.id)) : 0
      return NextResponse.json({ ok: true, rows, spendUpdated })
    }
    const days = Math.min(180, Math.max(1, Math.round(Number(body.days) || 7)))
    if (!cfg.accounts.length) return NextResponse.json({ error: 'No Meta ad account IDs set in Super Admin › Secrets' }, { status: 400 })
    let rows = 0
    for (const a of cfg.accounts) rows += (await syncAccount(client, cfg.token, a.accountId, days)).rows
    const spendUpdated = await refreshLinkedSpend(client, cfg.token)
    return NextResponse.json({ ok: true, rows, spendUpdated })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Sync failed' }, { status: 502 })
  }
}
