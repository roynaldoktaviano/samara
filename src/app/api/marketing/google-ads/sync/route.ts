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
import { googleAdsConfig, syncCampaign, syncGoogleAdsTenant } from '@/lib/google-ads-insights'

const ALLOWED = ['ADMIN', 'MARKETING', 'SUPER_ADMIN']

// Cron (instrumentation-node.ts, twice a day): every tenant's Google Ads accounts, last 14 days.
// Logged in Marketing › Sheet Sync Log (job GOOGLE_ADS_STATS). Tenants without credentials are skipped.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const tenants = await centralDb.tenant.findMany({ where: { isActive: true }, select: { id: true, slug: true, databaseUrl: true } })
  const results: Record<string, unknown>[] = []
  for (const t of tenants) {
    const client = t.databaseUrl === process.env.DATABASE_URL ? db : getTenantDb(t.databaseUrl)
    const startedAt = new Date()
    try {
      const cfg = await googleAdsConfig(t.id, tenantBrands(t.slug))
      if (!cfg.creds || !cfg.accounts.length) { results.push({ tenant: t.slug, skipped: 'not configured' }); continue }
      const r = await syncGoogleAdsTenant(client, cfg)
      const failed = r.ok ? r.perAccount.filter(a => a.error) : []
      const warnings = r.ok ? r.perAccount.flatMap(a => a.warnings ?? []) : []
      await logSheetSyncRun(client, {
        job: 'GOOGLE_ADS_STATS', startedAt,
        status: !r.ok || failed.length ? 'FAILED' : 'SUCCESS',
        rowsWritten: r.ok ? r.perAccount.reduce((s, a) => s + (a.rows ?? 0), 0) : 0,
        message: !r.ok ? r.reason : failed.length ? failed.map(a => `${a.customerId}: ${a.error}`).join(' · ')
          : `${r.perAccount.reduce((s, a) => s + (a.campaigns ?? 0), 0)} campaign(s)${warnings.length ? ` · ${warnings.length} warning(s)` : ''}`,
        detail: r,
      })
      results.push({ tenant: t.slug, ...r })
    } catch (err) {
      console.error('[google-ads sync]', t.slug, err)
      const reason = err instanceof Error ? err.message : 'failed'
      results.push({ tenant: t.slug, ok: false, reason })
      await logSheetSyncRun(client, { job: 'GOOGLE_ADS_STATS', status: 'FAILED', startedAt, message: reason })
    }
  }
  return NextResponse.json({ ok: true, results })
}

// Marketing, by hand: body { campaignId } re-pulls that campaign's last ~3 years + tree; body { days }
// re-pulls every configured account of this tenant for that many days (max 365).
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const user = session.user as { tenantId?: string; tenantSlug?: string }
  const client = await getDb(session)
  const cfg = await googleAdsConfig(user.tenantId ?? '', tenantBrands(user.tenantSlug))
  if (!cfg.creds) return NextResponse.json({ error: `Google Ads is not connected — set ${cfg.missing.join(', ')} in Super Admin › Secrets › Google Ads` }, { status: 400 })

  const body = (await req.json().catch(() => ({}))) as { campaignId?: string; days?: number }
  const startedAt = new Date()
  try {
    if (body.campaignId) {
      const id = String(body.campaignId).replace(/\D/g, '')
      if (!id) return NextResponse.json({ error: 'Bad campaign id' }, { status: 400 })
      return NextResponse.json({ ok: true, ...(await syncCampaign(client, cfg.creds, id)) })
    }
    if (!cfg.accounts.length) return NextResponse.json({ error: 'No Google Ads customer IDs set in Super Admin › Secrets › Google Ads' }, { status: 400 })
    const days = Math.min(365, Math.max(1, Math.round(Number(body.days) || 14)))
    const r = await syncGoogleAdsTenant(client, cfg, days)
    if (!r.ok) return NextResponse.json({ error: r.reason }, { status: 400 })
    const failed = r.perAccount.filter(a => a.error)
    const rows = r.perAccount.reduce((s, a) => s + (a.rows ?? 0), 0)
    await logSheetSyncRun(client, {
      job: 'GOOGLE_ADS_STATS', startedAt, status: failed.length ? 'FAILED' : 'SUCCESS', rowsWritten: rows,
      message: `Manual sync, ${days} day(s)${failed.length ? ` · ${failed.map(a => `${a.customerId}: ${a.error}`).join(' · ')}` : ''}`, detail: r,
    })
    if (failed.length === r.perAccount.length) return NextResponse.json({ error: failed.map(a => `${a.customerId}: ${a.error}`).join(' · ') }, { status: 502 })
    return NextResponse.json({ ok: true, rows, perAccount: r.perAccount })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Sync failed' }, { status: 502 })
  }
}
