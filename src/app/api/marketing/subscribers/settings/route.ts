import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'
import { DEFAULT_NEWSLETTER_FORM_IDS, LEAD_MAGNET_FORM_IDS_KEY, NEWSLETTER_FORM_IDS_KEY, parseFormIdList } from '@/lib/lead-tags'

// Form ids that are newsletter / lead-magnet forms when the form itself can't say so with a hidden
// lead_type field (src/lib/lead-tags.ts). "<id>" or "<site>:<id>", comma / space separated.
export async function GET() {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const rows = await db.systemSetting.findMany({ where: { key: { in: [NEWSLETTER_FORM_IDS_KEY, LEAD_MAGNET_FORM_IDS_KEY] } } })
  const get = (k: string) => rows.find(r => r.key === k)?.textValue
  return NextResponse.json({
    newsletterFormIds: get(NEWSLETTER_FORM_IDS_KEY) ?? DEFAULT_NEWSLETTER_FORM_IDS,
    leadMagnetFormIds: get(LEAD_MAGNET_FORM_IDS_KEY) ?? '',
  })
}

export async function PUT(req: NextRequest) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const body = await req.json().catch(() => ({}))
  const by = session.user.name ?? session.user.email ?? null
  for (const [field, key] of [['newsletterFormIds', NEWSLETTER_FORM_IDS_KEY], ['leadMagnetFormIds', LEAD_MAGNET_FORM_IDS_KEY]] as const) {
    if (typeof body[field] !== 'string') continue
    const value = parseFormIdList(body[field]).join(', ')
    await db.systemSetting.upsert({ where: { key }, update: { textValue: value, updatedBy: by }, create: { key, textValue: value, updatedBy: by } })
  }
  return NextResponse.json({ ok: true })
}
