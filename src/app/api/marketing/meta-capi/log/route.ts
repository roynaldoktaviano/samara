import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import type { Prisma } from '@prisma/client'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

const ROLES = ['ADMIN', 'SUPER_ADMIN', 'MARKETING', 'MARKETING_DIRECTOR']
const WITA = '+08:00'
const MAX_ROWS = 5000

// Marketing › Meta CAPI Log: every event the ERP tried to send to the Meta Conversions API, one row per
// event with its outcome and Meta's answer (logged by logMetaCapiRun, src/lib/meta-capi.ts, into
// SheetSyncRun / SheetSyncRow job META_CAPI). Dry runs are left out.
//   ?from=YYYY-MM-DD&to=YYYY-MM-DD  WITA dates of the send, inclusive
//   &brand=SAMARA|OTIUM|MISCHIEF  &event=AC|Invoice|Purchase  &status=SENT|TEST|FAILED  &q=event ID / deal ID / guest
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !ROLES.includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const sp = req.nextUrl.searchParams
  const isDate = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v)

  const runWhere: Prisma.SheetSyncRunWhereInput = { job: 'META_CAPI', dryRun: false }
  const from = sp.get('from'), to = sp.get('to')
  if (isDate(from) || isDate(to)) {
    runWhere.startedAt = {
      ...(isDate(from) ? { gte: new Date(`${from}T00:00:00${WITA}`) } : {}),
      ...(isDate(to) ? { lte: new Date(`${to}T23:59:59.999${WITA}`) } : {}),
    }
  }
  const where: Prisma.SheetSyncRowWhereInput = { run: runWhere }
  const brand = sp.get('brand'); if (brand && /^[A-Z]+$/.test(brand)) where.tab = brand
  const event = sp.get('event'); if (event) where.conversionName = event
  const status = sp.get('status'); if (status && ['SENT', 'TEST', 'FAILED'].includes(status)) where.row = { path: ['status'], equals: status }

  try {
    const [rows, runErrors] = await Promise.all([
      db.sheetSyncRow.findMany({
        where, take: MAX_ROWS,
        orderBy: [{ run: { startedAt: 'desc' } }, { conversionTime: 'desc' }],
        include: { run: { select: { startedAt: true } } },
      }),
      // Runs that failed before sending anything (no token, crash) — they have no event rows
      db.sheetSyncRun.findMany({
        where: { ...runWhere, status: 'FAILED', rows: { none: {} } },
        orderBy: { startedAt: 'desc' }, take: 50, select: { id: true, startedAt: true, message: true },
      }),
    ])

    // Guest name per deal, for the table
    const dealIds = [...new Set(rows.map(r => (r.row as { dealId?: string }).dealId).filter((x): x is string => !!x))]
    const deals = dealIds.length ? await db.deal.findMany({
      where: { id: { in: dealIds } },
      select: { id: true, freshsalesDealId: true, lead: { select: { name: true } }, customer: { select: { name: true } } },
    }) : []
    const dealById = new Map(deals.map(d => [d.id, d]))

    const q = sp.get('q')?.trim().toLowerCase()
    const out = rows.map(r => {
      const x = r.row as Record<string, unknown>
      const d = dealById.get(String(x.dealId ?? ''))
      return {
        id: r.id, sentAt: r.run.startedAt, brand: r.tab, eventName: r.conversionName, eventId: r.orderId, stage: r.stage,
        eventTime: r.conversionTime, value: r.value, currency: r.currency,
        status: String(x.status ?? ''), trigger: String(x.trigger ?? ''), dataset: x.dataset ?? null, product: x.product ?? null,
        dealId: x.dealId ?? null, freshsalesDealId: d?.freshsalesDealId ?? null, guest: d?.lead?.name ?? d?.customer?.name ?? null,
        keys: (x.keys ?? {}) as Record<string, boolean>,
        eventsReceived: x.eventsReceived ?? null, fbtraceId: x.fbtraceId ?? null, error: x.error ?? null,
      }
    }).filter(r => !q || [r.eventId, r.dealId, r.freshsalesDealId, r.guest].some(v => v && String(v).toLowerCase().includes(q)))

    return NextResponse.json({ rows: out, runErrors, truncated: rows.length === MAX_ROWS })
  } catch (err) {
    console.error('[meta-capi log]', err)
    return NextResponse.json({ error: 'Meta CAPI log is not available on this database yet' }, { status: 500 })
  }
}
