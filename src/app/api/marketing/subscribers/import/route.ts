import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'
import { parseSubscriberBrand, upsertSubscriber } from '@/lib/subscribers'

// Import an existing list: JSON { rows: [{ email, name?, brand?, subscribe_date?, consent? }], brand? }
// (the page parses the CSV). Existing addresses keep their date / source; unsubscribed ones stay
// unsubscribed — an import is not a fresh opt-in.
export async function POST(req: NextRequest) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const body = await req.json().catch(() => ({}))
  const rows: Record<string, unknown>[] = Array.isArray(body.rows) ? body.rows.slice(0, 50000) : []
  const defaultBrand = parseSubscriberBrand(body.brand)
  let created = 0, updated = 0, skippedUnsubscribed = 0
  const invalid: string[] = []
  const unsub = new Set((await db.emailUnsubscribe.findMany({ select: { email: true } })).map(u => u.email.toLowerCase()))

  for (const row of rows) {
    const email = String(row.email ?? '').trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { if (email) invalid.push(email); continue }
    const existing = await db.newsletterSubscriber.findUnique({ where: { email: email.toLowerCase() }, select: { status: true } })
    if (existing?.status === 'UNSUBSCRIBED' || unsub.has(email.toLowerCase())) {
      // Recorded (so the list is complete) but never re-subscribed by an import
      if (!existing) {
        await db.newsletterSubscriber.create({ data: { email: email.toLowerCase(), name: (row.name as string) || null, brand: parseSubscriberBrand(row.brand as string) ?? defaultBrand, source: 'IMPORT', status: 'UNSUBSCRIBED', unsubscribedAt: new Date() } }).catch(() => {})
      }
      skippedUnsubscribed++
      continue
    }
    const d = row.subscribe_date ? new Date(String(row.subscribe_date)) : null
    const res = await upsertSubscriber(db, {
      email,
      name: typeof row.name === 'string' ? row.name : null,
      brand: parseSubscriberBrand(row.brand as string) ?? defaultBrand,
      source: 'IMPORT',
      subscribedAt: d && !isNaN(d.getTime()) && d <= new Date() ? d : null,
      consentText: typeof row.consent === 'string' && row.consent.trim() ? row.consent : 'Imported list',
    })
    if (res?.created) created++
    else if (res) updated++
  }
  return NextResponse.json({ created, updated, skippedUnsubscribed, invalid: invalid.slice(0, 50), invalidCount: invalid.length })
}
