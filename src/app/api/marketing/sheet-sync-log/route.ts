import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import type { Prisma } from '@prisma/client'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { SHEET_SYNC_JOBS } from '@/lib/sheet-sync-log'

const ROLES = ['ADMIN', 'SUPER_ADMIN', 'MARKETING', 'MARKETING_DIRECTOR']
const WITA = '+08:00'
const MAX_RUNS = 2000

// Marketing › Sheet Sync Log: runs of the scheduled attribution → Google Sheet jobs (src/lib/sheet-sync-log.ts).
//   ?from=YYYY-MM-DD&to=YYYY-MM-DD  WITA dates, inclusive
//   &job=OFFLINE_SHEETS|OFFLINE_FEED|GOOGLE_ADS_CONVERSIONS  &status=SUCCESS|FAILED|SKIPPED
//   &rows=1  also returns every logged row of those runs (for the xlsx download)
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !ROLES.includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const sp = req.nextUrl.searchParams
  const isDate = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v)

  const where: Prisma.SheetSyncRunWhereInput = {}
  const from = sp.get('from'), to = sp.get('to')
  if (isDate(from) || isDate(to)) {
    where.startedAt = {
      ...(isDate(from) ? { gte: new Date(`${from}T00:00:00${WITA}`) } : {}),
      ...(isDate(to) ? { lte: new Date(`${to}T23:59:59.999${WITA}`) } : {}),
    }
  }
  const job = sp.get('job'); if (job && job in SHEET_SYNC_JOBS) where.job = job
  const status = sp.get('status'); if (status && ['SUCCESS', 'FAILED', 'SKIPPED'].includes(status)) where.status = status

  try {
    const runs = await db.sheetSyncRun.findMany({
      where, orderBy: { startedAt: 'desc' }, take: MAX_RUNS,
      include: { _count: { select: { rows: true } } },
    })
    const rows = sp.get('rows') === '1' && runs.length
      ? await db.sheetSyncRow.findMany({ where: { runId: { in: runs.map(r => r.id) } }, orderBy: [{ runId: 'asc' }, { tab: 'asc' }, { conversionTime: 'asc' }] })
      : undefined
    return NextResponse.json({ jobs: SHEET_SYNC_JOBS, runs, truncated: runs.length === MAX_RUNS, ...(rows ? { rows } : {}) })
  } catch (err) {
    console.error('[sheet-sync-log]', err)
    // Most likely the SheetSyncRun / SheetSyncRow tables are not pushed to this tenant's DB yet.
    return NextResponse.json({ error: 'Sheet sync log is not available on this database yet' }, { status: 500 })
  }
}
