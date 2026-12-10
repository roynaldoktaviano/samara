import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'
import { formAttribution, readFormAttribution } from '@/lib/form-attribution'

// Lead Magnet › Sent log: every auto email (sent / failed / skipped), newest first, with opened /
// downloaded and the request's attribution (detail panel). Sends from before tracking was kept
// (10 Dec 2026) fall back to the subscriber's sign-up payload — trackingFrom says which.
export async function GET(req: NextRequest) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const page = Math.max(1, parseInt(req.nextUrl.searchParams.get('page') ?? '1') || 1)
  const status = req.nextUrl.searchParams.get('status')
  const where = status === 'SENT' || status === 'FAILED' || status === 'SKIPPED' ? { status }
    : status === 'REPLIED' ? { repliedAt: { not: null } }
    : status === 'OPENED' ? { openedAt: { not: null } }
    : status === 'DOWNLOADED' ? { downloadedAt: { not: null } }
    : status === 'CLICKED' ? { clickedAt: { not: null } }
    : {}
  const [rows, total] = await Promise.all([
    db.leadMagnetSend.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * 50, take: 50 }),
    db.leadMagnetSend.count({ where }),
  ])
  const missing = [...new Set(rows.filter(r => !readFormAttribution(r.tracking) && r.subscriberId).map(r => r.subscriberId!))]
  const signups = missing.length
    ? new Map((await db.newsletterSubscriber.findMany({ where: { id: { in: missing } }, select: { id: true, rawPayload: true } })).map(s => [s.id, formAttribution(s.rawPayload)]))
    : new Map()
  return NextResponse.json({
    rows: rows.map(r => {
      const own = readFormAttribution(r.tracking)
      const signup = !own && r.subscriberId ? signups.get(r.subscriberId) ?? null : null
      return { ...r, tracking: own ?? signup, trackingFrom: own ? 'request' : signup ? 'signup' : null }
    }),
    total,
  })
}
