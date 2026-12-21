import { NextRequest, NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth-guard'
import { getDb } from '@/lib/get-db'
import { getFlywireConfig, syncFlywireRequest, pingFlywire, FlywireError } from '@/lib/flywire'

// POST /api/finance/flywire/sync
//   { mode: 'test' }   → checks the API key / environment (see pingFlywire)
//   { mode: 'active' } → re-reads every open link from Flywire (safety net if a callback was missed)
export async function POST(request: NextRequest) {
  const auth = await requireRole(['ADMIN', 'SUPER_ADMIN', 'FINANCE'])
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const cfg = await getFlywireConfig(auth.session.user.tenantId ?? '')
  if (!cfg.configured) return NextResponse.json({ error: `Missing ${cfg.missing.join(', ')}` }, { status: 400 })
  const body = await request.json().catch(() => ({}))

  if (body.mode === 'test') {
    try {
      await pingFlywire(cfg)
      return NextResponse.json({ ok: true, environment: cfg.environment })
    } catch (e) {
      const err = e as FlywireError
      return NextResponse.json({ ok: false, error: err.message }, { status: 200 })
    }
  }

  const rows = await db.flywirePaymentRequest.findMany({
    where: { status: { in: ['ACTIVE', 'EXPIRED'] } },
    orderBy: { createdAt: 'desc' },
    take: 100,
  })
  let changed = 0
  const errors: string[] = []
  for (const row of rows) {
    try {
      const u = await syncFlywireRequest(db, cfg, row, { tenantId: auth.session.user.tenantId })
      if (u.status !== row.status || u.amountPaidCents !== row.amountPaidCents || (!row.viewedAt && u.viewedAt)) changed++
    } catch (e) {
      errors.push(`${row.reference}: ${(e as Error).message}`)
    }
  }
  return NextResponse.json({ ok: true, checked: rows.length, changed, errors: errors.slice(0, 5) })
}
