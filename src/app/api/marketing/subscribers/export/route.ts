import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'
import { readSubscriberFilter, subscriberCategory, subscriberWhere, unsubscribedEmailList, SUBSCRIBER_BRAND_LABEL, type SubscriberBrand } from '@/lib/subscribers'

const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v)
  // Leading = + - @ would run as a formula in Excel / Sheets
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

// CSV of the current Subscribers filter — by default subscribed, non-junk only (email sequences,
// Google Customer Match, Meta custom audiences). ?format=match → just email,name (upload-ready).
export async function GET(req: NextRequest) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const sp = req.nextUrl.searchParams
  const filter = readSubscriberFilter(sp)
  const now = new Date()
  const unsub = await unsubscribedEmailList(db)
  const unsubSet = new Set(unsub.map(e => e.toLowerCase()))
  const rows = await db.newsletterSubscriber.findMany({ where: subscriberWhere(filter, unsub, now), orderBy: { subscribedAt: 'desc' } })

  const matchOnly = sp.get('format') === 'match'
  const header = matchOnly
    ? ['email', 'first_name', 'last_name']
    : ['email', 'name', 'brand', 'subscribe_date', 'source', 'page', 'category', 'consent', 'unsubscribed']
  const lines = [header.join(',')]
  for (const r of rows) {
    const unsubscribed = r.status === 'UNSUBSCRIBED' || unsubSet.has(r.email.toLowerCase())
    if (matchOnly) {
      const [first, ...rest] = (r.name ?? '').trim().split(/\s+/)
      lines.push([r.email, first ?? '', rest.join(' ')].map(csvCell).join(','))
    } else {
      lines.push([
        r.email, r.name, r.brand ? SUBSCRIBER_BRAND_LABEL[r.brand as SubscriberBrand] ?? r.brand : '', r.subscribedAt.toISOString().slice(0, 10),
        r.source.toLowerCase(), r.pageUrl ?? r.website ?? '', subscriberCategory(r.subscribedAt, now).toLowerCase(),
        r.consent ? (r.consentText || 'yes') : 'no', unsubscribed ? 'yes' : 'no',
      ].map(csvCell).join(','))
    }
  }
  const parts = ['subscribers', filter.brand?.toLowerCase(), filter.category?.toLowerCase(), matchOnly ? 'match' : null, now.toISOString().slice(0, 10)].filter(Boolean)
  return new NextResponse(lines.join('\n') + '\n', {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${parts.join('-')}.csv"` },
  })
}
