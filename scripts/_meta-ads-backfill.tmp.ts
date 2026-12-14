import { db } from '@/lib/db'
import { centralDb } from '@/lib/central-db'
import { metaAdsConfig, syncAccount } from '@/lib/meta-ads-insights'
import { tenantBrands } from '@/lib/whatsapp-brands'
import { logSheetSyncRun } from '@/lib/sheet-sync-log'
async function main() {
  const t = await centralDb.tenant.findFirstOrThrow({ where: { slug: 'samara' }, select: { id: true, slug: true } })
  const cfg = await metaAdsConfig(t.id, tenantBrands(t.slug))
  const startedAt = new Date()
  for (const a of cfg.accounts) {
    try {
      const r = await syncAccount(db, cfg.token!, a.accountId, 90)
      console.log(a.accountId, r.rows, 'rows; video missing in', r.videoFailed.length, 'campaign(s); skipped days', r.failedDays.length, r.failedDays.slice(0, 5))
      await logSheetSyncRun(db, { job: 'META_ADS_STATS', startedAt, status: 'SUCCESS', rowsWritten: r.rows, message: `Backfill 90 days ${a.accountId}`, detail: r })
    } catch (e) {
      console.log(a.accountId, 'FAILED', (e as Error).message)
      await logSheetSyncRun(db, { job: 'META_ADS_STATS', startedAt, status: 'FAILED', message: (e as Error).message })
    }
  }
  const agg = await db.metaAdDailyStat.aggregate({ _sum: { videoPlays: true, thruplays: true, spend: true }, _min: { date: true }, _max: { date: true }, _count: true })
  console.log('stored:', agg._count, 'rows |', agg._min.date?.toISOString().slice(0, 10), '→', agg._max.date?.toISOString().slice(0, 10), '| plays', agg._sum.videoPlays, '| thruplays', agg._sum.thruplays, '| spend Rp', Math.round(agg._sum.spend ?? 0))
  console.log('campaigns with data:', (await db.metaAdDailyStat.groupBy({ by: ['campaignId'] })).length, '| ads:', await db.metaAd.count(), '| w/ video:', await db.metaAd.count({ where: { videoId: { not: null } } }), '| w/ thumb:', await db.metaAd.count({ where: { thumbnailUrl: { not: null } } }))
  process.exit(0)
}
main()
