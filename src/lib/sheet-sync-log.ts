import type { Prisma, PrismaClient } from '@prisma/client'
import { BOOKING_HEADER, STAGES_HEADER, type SheetRow } from '@/lib/ad-offline-sheets'
import type { FeedRow } from '@/lib/ad-offline-feed'

// Run log of the scheduled attribution → Google Sheet jobs (models SheetSyncRun / SheetSyncRow),
// read by Marketing › Sheet Sync Log. Logging never breaks a sync: a failed write (e.g. the tables
// are not pushed to this tenant's DB yet) is only console-logged.

export type SheetSyncJob = 'OFFLINE_SHEETS' | 'OFFLINE_FEED' | 'GOOGLE_ADS_CONVERSIONS' | 'META_CAPI' | 'META_ADS_STATS' | 'GOOGLE_ADS_STATS'
export type SheetSyncStatus = 'SUCCESS' | 'FAILED' | 'SKIPPED'

export const SHEET_SYNC_JOBS: Record<SheetSyncJob, { label: string; schedule: string }> = {
  OFFLINE_SHEETS: { label: 'Offline Conversion Sheets (Stages + Booking)', schedule: 'Daily 00:00 WITA' },
  OFFLINE_FEED: { label: 'Offline Feed (ledger + feed sheet)', schedule: 'Daily 05:45 + 06:15 WITA' },
  GOOGLE_ADS_CONVERSIONS: { label: 'Google Ads Conversions', schedule: 'Every 3 hours' },
  // Not a sheet: direct to Meta (src/lib/meta-capi.ts) — one row per event, see Marketing › Meta CAPI Log
  META_CAPI: { label: 'Meta Conversions API (AC / Invoice / Purchase)', schedule: 'Live (every minute) + daily 00:00 WITA' },
  // Not a sheet: Meta Ads Insights → MetaAdDailyStat (src/lib/meta-ads-insights.ts)
  META_ADS_STATS: { label: 'Meta Ads stats (plays / watch time / spend)', schedule: 'Daily 03:30 + 14:30 WITA' },
  // Not a sheet: Google Ads API → GoogleAdsDailyStat (src/lib/google-ads-insights.ts)
  GOOGLE_ADS_STATS: { label: 'Google Ads stats (clicks / conversions / cost)', schedule: 'Daily 04:00 + 15:00 WITA' },
}

export interface SheetSyncRowInput {
  tab: string
  orderId: string
  conversionName?: string | null
  stage?: string | null
  conversionTime?: string | null
  value?: number | null
  currency?: string | null
  row: Record<string, unknown>
}

export interface SheetSyncRunInput {
  job: SheetSyncJob
  brand?: string | null
  status: SheetSyncStatus
  dryRun?: boolean
  startedAt: Date
  rowsWritten?: number
  rowsAlreadyThere?: number
  rowsSkipped?: number
  message?: string | null
  detail?: unknown
  rows?: SheetSyncRowInput[]
}

export async function logSheetSyncRun(db: PrismaClient, run: SheetSyncRunInput) {
  try {
    const created = await db.sheetSyncRun.create({
      data: {
        job: run.job, brand: run.brand ?? null, status: run.status, dryRun: !!run.dryRun,
        startedAt: run.startedAt, finishedAt: new Date(),
        rowsWritten: run.rowsWritten ?? 0, rowsAlreadyThere: run.rowsAlreadyThere ?? 0, rowsSkipped: run.rowsSkipped ?? 0,
        message: run.message ?? null,
        detail: run.detail === undefined ? undefined : (JSON.parse(JSON.stringify(run.detail)) as Prisma.InputJsonValue),
      },
      select: { id: true },
    })
    const rows = run.rows ?? []
    for (let i = 0; i < rows.length; i += 500) {
      await db.sheetSyncRow.createMany({
        data: rows.slice(i, i + 500).map(r => ({
          runId: created.id, tab: r.tab, orderId: r.orderId, conversionName: r.conversionName ?? null, stage: r.stage ?? null,
          conversionTime: r.conversionTime ?? null, value: r.value ?? null, currency: r.currency ?? null,
          row: r.row as Prisma.InputJsonValue,
        })),
      })
    }
  } catch (err) {
    console.error('[sheet-sync-log] could not log run', run.job, run.brand ?? '', err)
  }
}

const num = (v: unknown) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v))

/** Offline-conversion sheet rows (12 / 13 columns, src/lib/ad-offline-sheets.ts) → log rows. */
export function offlineSheetLogRows(appended: { stages: SheetRow[]; booking: SheetRow[] }): SheetSyncRowInput[] {
  const map = (tab: string, header: readonly string[], r: SheetRow): SheetSyncRowInput => {
    const row = Object.fromEntries(header.map((h, i) => [h, r[i] ?? '']))
    return {
      tab, orderId: String(row['Order ID']), conversionName: String(row['Conversion Name'] ?? '') || null,
      stage: tab === 'Booking' ? 'BOOKING' : String(row.Stage ?? '') || null,
      conversionTime: String(row['Conversion Time'] ?? '') || null,
      value: num(row['Conversion Value']), currency: String(row['Conversion Currency'] ?? '') || null, row,
    }
  }
  return [
    ...appended.stages.map(r => map('Stages', STAGES_HEADER, r)),
    ...appended.booking.map(r => map('Booking', BOOKING_HEADER, r)),
  ]
}

const BRAND_TAB: Record<string, string> = { SAMARA: 'Samara', OTIUM: 'Otium', MISCHIEF: 'Mischief' }

/** Ledger rows prepared by one offline-feed run (AdUploadLedger.preparedAt ≥ run start) → log rows. */
export async function offlineFeedLogRows(db: PrismaClient, since: Date): Promise<SheetSyncRowInput[]> {
  const ledger = await db.adUploadLedger.findMany({
    where: { platform: 'GOOGLE', preparedAt: { gte: since } },
    orderBy: { conversionTime: 'asc' },
  })
  return ledger.map(l => {
    const row = l.row as FeedRow
    return {
      tab: BRAND_TAB[l.brand] ?? l.brand, orderId: l.orderId, stage: l.action, conversionName: null,
      conversionTime: String(row.Conversion_Time ?? '') || null,
      value: num(row.Conversion_Value), currency: String(row.Conversion_Currency ?? '') || null,
      row: row as Record<string, unknown>,
    }
  })
}
