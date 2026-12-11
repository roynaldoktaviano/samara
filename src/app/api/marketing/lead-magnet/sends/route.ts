import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'
import { formAttribution, readFormAttribution } from '@/lib/form-attribution'
import { leadMagnetScope } from '@/lib/lead-magnet'

// Lead Magnet › Sent log: every auto email (sent / failed / skipped), newest first, with opened /
// downloaded and the request's attribution (detail panel). Sends from before tracking was kept
// (10 Dec 2026) fall back to the subscriber's sign-up payload — trackingFrom says which.
// Grouped by email (Roy, 11 Dec 2026): one row per guest, newest request on top; the group carries
// every request (which page, which destination, Destination vs General) for the expand.
const PAGE = 50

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

  // Emails in order of their newest matching request, then one page of them.
  const keys = await db.leadMagnetSend.findMany({ where, orderBy: { createdAt: 'desc' }, select: { email: true } })
  const order: string[] = []
  const seen = new Set<string>()
  for (const k of keys) {
    const e = k.email.trim().toLowerCase()
    if (!seen.has(e)) { seen.add(e); order.push(e) }
  }
  const pageEmails = order.slice((page - 1) * PAGE, page * PAGE)
  if (!pageEmails.length) return NextResponse.json({ groups: [], total: order.length, requests: keys.length })

  const [rows, rules] = await Promise.all([
    db.leadMagnetSend.findMany({
      where: { AND: [where, { OR: pageEmails.map(e => ({ email: { equals: e, mode: 'insensitive' as const } })) }] },
      orderBy: { createdAt: 'desc' },
    }),
    db.leadMagnetDestination.findMany({ select: { id: true, urlMatch: true } }),
  ])
  const ruleById = new Map(rules.map(r => [r.id, r]))
  const missing = [...new Set(rows.filter(r => !readFormAttribution(r.tracking) && r.subscriberId).map(r => r.subscriberId!))]
  const signups = missing.length
    ? new Map((await db.newsletterSubscriber.findMany({ where: { id: { in: missing } }, select: { id: true, rawPayload: true } })).map(s => [s.id, formAttribution(s.rawPayload)]))
    : new Map()

  const byEmail = new Map<string, unknown[]>()
  for (const r of rows) {
    const own = readFormAttribution(r.tracking)
    const signup = !own && r.subscriberId ? signups.get(r.subscriberId) ?? null : null
    const row = {
      ...r,
      tracking: own ?? signup,
      trackingFrom: own ? 'request' : signup ? 'signup' : null,
      scope: leadMagnetScope(r.destinationRuleId ? ruleById.get(r.destinationRuleId) : null, r.pageUrl),
    }
    const e = r.email.trim().toLowerCase()
    byEmail.set(e, [...(byEmail.get(e) ?? []), row])
  }
  return NextResponse.json({
    groups: pageEmails.filter(e => byEmail.has(e)).map(e => ({ email: e, sends: byEmail.get(e)! })),
    total: order.length,
    requests: keys.length,
  })
}
