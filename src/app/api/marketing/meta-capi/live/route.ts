import { NextResponse, type NextRequest } from 'next/server'
import { db, withRetry } from '@/lib/db'
import { centralDb } from '@/lib/central-db'
import { getTenantDb } from '@/lib/tenant-db'
import { logMetaCapiRun, recentlyChangedDealIds, sendMetaCapi } from '@/lib/meta-capi'
import { logSheetSyncRun } from '@/lib/sheet-sync-log'
import { tenantBrands } from '@/lib/whatsapp-brands'

/** Look back further than the 1-minute tick, so a slow / missed tick or a restart loses nothing (the ledger dedups). */
const WINDOW_MS = 15 * 60_000

// Cron-only, every minute (instrumentation-node.ts): sends the Meta Conversions API events of the deals
// whose stage changed in the last 15 minutes — "live" AC / Invoice / Purchase, within ~1 minute of the
// stage change, whichever path moved it (pipeline, chat auto-move, Freshsales sync). Each event goes once
// (ledger); the daily 00:00 offline-sheets sync still sends anything missed (e.g. an invoice amount set
// after the stage change). Off unless META_CAPI_ENABLED=1. src/lib/meta-capi.ts
// Logged (Marketing › Meta CAPI Log) only when a tick attempted something or failed — not every quiet minute.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (process.env.META_CAPI_ENABLED !== '1') return NextResponse.json({ ok: true, skipped: 'META_CAPI_ENABLED is not 1' })
  // No token: the daily run logs that once a day — no failed log row every minute.
  if (!process.env.META_CAPI_TOKEN) return NextResponse.json({ ok: true, skipped: 'META_CAPI_TOKEN is not set' })

  const tenants = await centralDb.tenant.findMany({ where: { isActive: true }, select: { slug: true, databaseUrl: true } })
  const results: Record<string, unknown>[] = []
  for (const t of tenants) {
    const client = t.databaseUrl === process.env.DATABASE_URL ? db : getTenantDb(t.databaseUrl)
    const startedAt = new Date()
    try {
      // Retry a transient "Can't reach database server" (Neon compute waking/restarting) instead of logging a failed run.
      const dealIds = await withRetry(client, () => recentlyChangedDealIds(client, WINDOW_MS))
      if (!dealIds.length) continue
      // Same retry; safe to rerun whole: its throwing DB reads all happen before anything is posted to Meta.
      const r = await withRetry(client, () => sendMetaCapi(client, tenantBrands(t.slug), { dealIds }))
      if (r.ok && !r.results.length) continue // nothing new for these deals
      await logMetaCapiRun(client, { trigger: 'LIVE', startedAt, result: r })
      results.push(r.ok
        ? { tenant: t.slug, deals: dealIds.length, sent: r.results.filter(x => x.status !== 'FAILED').length, failed: r.results.filter(x => x.status === 'FAILED').length }
        : { tenant: t.slug, ok: false, reason: r.reason })
    } catch (err) {
      console.error('[meta-capi live]', t.slug, err)
      const reason = err instanceof Error ? err.message : 'failed'
      results.push({ tenant: t.slug, ok: false, reason })
      await logSheetSyncRun(client, { job: 'META_CAPI', status: 'FAILED', startedAt, message: `Live: ${reason}` })
    }
  }
  return NextResponse.json({ ok: true, results })
}
