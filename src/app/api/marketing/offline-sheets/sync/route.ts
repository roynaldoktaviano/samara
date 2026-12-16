import { NextRequest, NextResponse } from 'next/server'
import { db, withRetry } from '@/lib/db'
import { centralDb } from '@/lib/central-db'
import { getTenantDb } from '@/lib/tenant-db'
import { getTenantSecret, getTenantSecretStatus } from '@/lib/tenant-secrets'
import { syncOfflineConversionSheets, SHEET_BRANDS, type SheetBrand } from '@/lib/ad-offline-sheets'
import type { TenantSecretKey } from '@/lib/tenant-secrets-definitions'
import { logSheetSyncRun, offlineSheetLogRows } from '@/lib/sheet-sync-log'
import { tenantBrands } from '@/lib/whatsapp-brands'
import { logMetaCapiRun, sendMetaCapi } from '@/lib/meta-capi'

const SHEET_KEYS: Record<SheetBrand, [TenantSecretKey, TenantSecretKey]> = {
  SAMARA: ['googleOfflineStagesSheetId', 'googleOfflineBookingSheetId'],
  MISCHIEF: ['googleOfflineMischiefStagesSheetId', 'googleOfflineMischiefBookingSheetId'],
  OTIUM: ['googleOfflineOtiumStagesSheetId', 'googleOfflineOtiumBookingSheetId'],
  SILOINA: ['googleOfflineSiloinaStagesSheetId', 'googleOfflineSiloinaBookingSheetId'],
}

// Cron-only (instrumentation-node.ts, daily 00:00 WITA): appends new offline-conversion rows to the
// company-Drive Stages + Booking sheets (one pair per brand: Samara, Mischief, Otium) that Data Manager pulls 01:00–03:00. src/lib/ad-offline-sheets.ts
// Off unless OFFLINE_SHEETS_ENABLED=1. ?dryRun=1 reports what would be appended without writing.
// Also the daily catch-up of the Meta Conversions API (src/lib/meta-capi.ts — no sheet), when META_CAPI_ENABLED=1:
// anything the live per-minute send missed (e.g. an invoice amount filled in after the stage change).
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const dryRun = req.nextUrl.searchParams.get('dryRun') === '1'
  const sheetsOn = dryRun || process.env.OFFLINE_SHEETS_ENABLED === '1'
  const capiOn = dryRun || process.env.META_CAPI_ENABLED === '1'
  if (!sheetsOn) await logSheetSyncRun(db, { job: 'OFFLINE_SHEETS', status: 'SKIPPED', startedAt: new Date(), message: 'OFFLINE_SHEETS_ENABLED is not 1' })
  if (!sheetsOn && !capiOn) return NextResponse.json({ ok: true, skipped: 'OFFLINE_SHEETS_ENABLED / META_CAPI_ENABLED are not 1' })

  const tenants = await centralDb.tenant.findMany({ where: { isActive: true }, select: { id: true, slug: true, databaseUrl: true } })
  const results: Record<string, unknown>[] = []
  for (const t of tenants) {
    const isMain = t.databaseUrl === process.env.DATABASE_URL
    const status = await getTenantSecretStatus(t.id)
    const client = isMain ? db : getTenantDb(t.databaseUrl)
    // One pair of sheets per brand; each brand's deals go to its own pair only. Only the brands this
    // tenant sells (Samara tenant: Samara / Mischief / Otium; Siloina tenant: Siloina).
    const brands = SHEET_BRANDS.filter(b => tenantBrands(t.slug).includes(b))
    if (capiOn) {
      const startedAt = new Date()
      try {
        // Retry a transient "Can't reach database server" (Neon compute waking/restarting). Safe to rerun whole:
        // its throwing DB reads all happen before anything is posted to Meta (ledger writes swallow their errors).
        const r = await withRetry(client, () => sendMetaCapi(client, brands, { dryRun }))
        await logMetaCapiRun(client, { trigger: 'DAILY', startedAt, result: r })
        results.push(r.ok
          ? { job: 'META_CAPI', tenant: t.slug, dryRun, sent: dryRun ? r.pending.length : r.results.filter(x => x.status !== 'FAILED').length, failed: r.results.filter(x => x.status === 'FAILED').length, alreadySent: r.alreadySent, skipped: r.skipped.length }
          : { job: 'META_CAPI', tenant: t.slug, ok: false, reason: r.reason })
      } catch (err) {
        console.error('[meta-capi daily]', t.slug, err)
        const reason = err instanceof Error ? err.message : 'failed'
        results.push({ job: 'META_CAPI', tenant: t.slug, ok: false, reason })
        await logSheetSyncRun(client, { job: 'META_CAPI', status: 'FAILED', dryRun, startedAt, message: `Daily: ${reason}` })
      }
    }
    if (!sheetsOn) continue
    for (const brand of brands) {
      const [stagesKey, bookingKey] = SHEET_KEYS[brand]
      // Env fallback (GOOGLE_OFFLINE_*_SHEET_ID) counts only for the main tenant — another tenant's deals
      // must never land in Samara's sheets; other tenants need their own stored sheet IDs.
      if (!isMain && !(status[stagesKey] && status[bookingKey])) continue
      const startedAt = new Date()
      const [stagesSheetId, bookingSheetId] = await Promise.all([getTenantSecret(t.id, stagesKey), getTenantSecret(t.id, bookingKey)])
      if (!stagesSheetId || !bookingSheetId) {
        results.push({ tenant: t.slug, brand, ok: false, reason: 'sheet IDs not set' })
        await logSheetSyncRun(client, { job: 'OFFLINE_SHEETS', brand, status: 'SKIPPED', dryRun, startedAt, message: 'Sheet IDs not set' })
        continue
      }
      try {
        const r = await syncOfflineConversionSheets(client, { stagesSheetId, bookingSheetId }, { dryRun, brand })
        if (r.ok) {
          const { appendedRows, ...summary } = r
          results.push({ tenant: t.slug, brand, dryRun, ...summary })
          await logSheetSyncRun(client, {
            job: 'OFFLINE_SHEETS', brand, status: 'SUCCESS', dryRun, startedAt,
            rowsWritten: r.stagesAppended + r.bookingAppended, rowsAlreadyThere: r.alreadyThere, rowsSkipped: r.skipped.length,
            message: `${r.stagesAppended} Stages + ${r.bookingAppended} Booking ${dryRun ? 'would be appended' : 'appended'}`,
            detail: { stagesAppended: r.stagesAppended, bookingAppended: r.bookingAppended, skipped: r.skipped },
            rows: offlineSheetLogRows(appendedRows),
          })
        } else {
          results.push({ tenant: t.slug, brand, dryRun, ...r })
          await logSheetSyncRun(client, { job: 'OFFLINE_SHEETS', brand, status: 'FAILED', dryRun, startedAt, message: r.reason, rowsSkipped: r.skipped })
        }
      } catch (err) {
        console.error('[offline-sheets]', t.slug, brand, err)
        const reason = err instanceof Error ? err.message : 'failed'
        results.push({ tenant: t.slug, brand, ok: false, reason })
        await logSheetSyncRun(client, { job: 'OFFLINE_SHEETS', brand, status: 'FAILED', dryRun, startedAt, message: reason })
      }
    }
  }
  return NextResponse.json({ ok: true, results })
}
