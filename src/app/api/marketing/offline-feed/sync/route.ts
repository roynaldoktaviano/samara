import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { centralDb } from '@/lib/central-db'
import { getTenantDb } from '@/lib/tenant-db'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { rebuildOfflineFeedSheet } from '@/lib/google-sheets'
import { logSheetSyncRun, offlineFeedLogRows } from '@/lib/sheet-sync-log'

// Cron-only (instrumentation-node.ts, daily 05:45 + 06:15 WITA as in the handover): runs the go-live offline feed per tenant — ledger,
// Google Sheet (googleOfflineFeedSheetId), Meta CAPI when enabled. src/lib/ad-offline-feed.ts
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const tenants = await centralDb.tenant.findMany({ where: { isActive: true }, select: { id: true, slug: true, databaseUrl: true } })
  const results: Record<string, unknown>[] = []
  for (const t of tenants) {
    const sheetId = await getTenantSecret(t.id, 'googleOfflineFeedSheetId')
    // The ledger freezes rows from the first run — only tenants that set up the feed sheet take part.
    if (!sheetId) { results.push({ tenant: t.slug, ok: false, reason: 'no googleOfflineFeedSheetId' }); continue }
    const client = t.databaseUrl === process.env.DATABASE_URL ? db : getTenantDb(t.databaseUrl)
    const startedAt = new Date()
    try {
      const r = await rebuildOfflineFeedSheet(client, sheetId)
      results.push({ tenant: t.slug, ...r })
      // Rows = ledger rows first prepared in this run; the sheet itself is rewritten in full every run.
      const rows = await offlineFeedLogRows(client, startedAt).catch(() => [])
      await logSheetSyncRun(client, {
        job: 'OFFLINE_FEED', status: r.ok ? 'SUCCESS' : 'FAILED', startedAt,
        rowsWritten: r.added,
        message: r.ok
          ? `${r.rows} rows in the feed sheet · ${r.added} new · ${r.queued} change(s) queued for approval`
          : r.reason,
        detail: { sheetRows: r.ok ? r.rows : null, added: r.added, queued: r.queued, meta: r.meta },
        rows,
      })
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'failed'
      results.push({ tenant: t.slug, ok: false, reason })
      await logSheetSyncRun(client, { job: 'OFFLINE_FEED', status: 'FAILED', startedAt, message: reason })
    }
  }
  return NextResponse.json({ ok: true, results })
}
