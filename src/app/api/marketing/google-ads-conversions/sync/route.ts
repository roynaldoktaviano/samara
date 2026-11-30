import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { centralDb } from '@/lib/central-db'
import { getTenantDb } from '@/lib/tenant-db'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { rebuildGoogleAdsConversionsSheet } from '@/lib/google-sheets'
import { logSheetSyncRun } from '@/lib/sheet-sync-log'

// Cron-only endpoint — rebuilds each tenant's Google Ads offline-conversion sheet (see
// src/lib/google-sheets.ts) so Google Ads' own "Google Sheets" conversion import source
// picks up fresh data on its own schedule. Triggered by the self-hosted instrumentation-node.ts
// interval; harmless to call more often than Google actually reads the sheet.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  const auth = req.headers.get('authorization')
  if (!secret || auth !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const tenants = await centralDb.tenant.findMany({ where: { isActive: true }, select: { id: true, slug: true, databaseUrl: true } })
  const results: { tenant: string; ok: boolean; rows?: number; reason?: string }[] = []

  for (const t of tenants) {
    const client = t.databaseUrl === process.env.DATABASE_URL ? db : getTenantDb(t.databaseUrl)
    const sheetId = await getTenantSecret(t.id, 'googleAdsConversionsSheetId')
    const startedAt = new Date()
    try {
      const result = await rebuildGoogleAdsConversionsSheet(client, sheetId ?? null)
      results.push(result.ok ? { tenant: t.slug, ok: true, rows: result.rows } : { tenant: t.slug, ok: false, reason: result.reason })
      // Not configured (no sheet ID / service account) is the normal state for most tenants — not logged,
      // or every 3 h would add a row. Full rewrite of the same 90-day window → run only, no row snapshot.
      if (result.ok) {
        await logSheetSyncRun(client, { job: 'GOOGLE_ADS_CONVERSIONS', status: 'SUCCESS', startedAt, rowsWritten: result.rows, message: `Sheet rewritten with ${result.rows} conversions (last 90 days)` })
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Sync failed'
      results.push({ tenant: t.slug, ok: false, reason })
      await logSheetSyncRun(client, { job: 'GOOGLE_ADS_CONVERSIONS', status: 'FAILED', startedAt, message: reason })
    }
  }

  return NextResponse.json({ ok: true, results })
}
