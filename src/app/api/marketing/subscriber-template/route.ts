import { NextRequest, NextResponse } from 'next/server'
import type { WhatsappBrand } from '@prisma/client'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'
import { tenantBrands } from '@/lib/whatsapp-brands'
import { erpReplyAddress } from '@/lib/lead-magnet'
import { DEFAULT_LEAD_MAGNET_SENDER } from '@/lib/lead-magnet-template'
import { DEFAULT_SUBSCRIBER_WELCOME_HTML, DEFAULT_SUBSCRIBER_WELCOME_SUBJECT } from '@/lib/subscriber-welcome-template'

// Marketing › Subscriber Template: the welcome email per brand (src/lib/subscriber-welcome.ts) + the
// latest sends. A brand without a saved design gets the default one (off until saved + switched on).
export async function GET() {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const brands = tenantBrands((session.user as { tenantSlug?: string }).tenantSlug)
  const tenantId = (session.user as { tenantId?: string }).tenantId
  // {{reply_email}} in the preview: where replies land in Chat › Email (src/lib/lead-magnet.ts)
  const replyAddress = tenantId ? await erpReplyAddress(tenantId, null) : null
  const [templates, sends, byStatus] = await Promise.all([
    db.subscriberWelcomeTemplate.findMany(),
    db.subscriberWelcomeSend.findMany({
      orderBy: { createdAt: 'desc' }, take: 100,
      select: { id: true, email: true, name: true, brand: true, status: true, error: true, sentAt: true, createdAt: true },
    }),
    db.subscriberWelcomeSend.groupBy({ by: ['status'], _count: { _all: true } }),
  ])
  return NextResponse.json({
    brands,
    replyAddress,
    templates: brands.map(brand => templates.find(x => x.brand === brand) ?? {
      id: null, brand, enabled: false, subject: DEFAULT_SUBSCRIBER_WELCOME_SUBJECT, html: DEFAULT_SUBSCRIBER_WELCOME_HTML,
      senderName: null, senderTitle: null, senderEmail: DEFAULT_LEAD_MAGNET_SENDER[brand] ?? null, senderPhone: null, replyTo: null,
      heroImageUrl: null, websiteUrl: null, instagramUrl: null, whatsappUrl: null, companyAddress: null,
    }),
    defaultHtml: DEFAULT_SUBSCRIBER_WELCOME_HTML,
    sends,
    stats: Object.fromEntries(byStatus.map(s => [s.status, s._count._all])),
  })
}

const str = (v: unknown, max = 2000) => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null

// Save one brand's welcome design (+ sender / footer links / hero image) and switch it on / off.
export async function PUT(req: NextRequest) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const b = await req.json().catch(() => ({}))
  const brand = b.brand as WhatsappBrand
  if (!tenantBrands((session.user as { tenantSlug?: string }).tenantSlug).includes(brand)) return NextResponse.json({ error: 'Unknown brand' }, { status: 400 })
  const subject = str(b.subject, 300)
  const html = typeof b.html === 'string' ? b.html.slice(0, 500_000) : ''
  if (!subject) return NextResponse.json({ error: 'Subject is required' }, { status: 400 })
  if (!html.trim()) return NextResponse.json({ error: 'Email HTML is required' }, { status: 400 })
  for (const k of ['senderEmail', 'replyTo'] as const) {
    if (str(b[k]) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str(b[k])!)) return NextResponse.json({ error: `${k === 'senderEmail' ? 'Sender' : 'Reply-To'} email is not valid` }, { status: 400 })
  }
  const data = {
    enabled: !!b.enabled, subject, html,
    senderName: str(b.senderName, 200), senderTitle: str(b.senderTitle, 200), senderPhone: str(b.senderPhone, 100),
    senderEmail: str(b.senderEmail, 200)?.toLowerCase() ?? null, replyTo: str(b.replyTo, 200)?.toLowerCase() ?? null,
    heroImageUrl: str(b.heroImageUrl), websiteUrl: str(b.websiteUrl), instagramUrl: str(b.instagramUrl),
    whatsappUrl: str(b.whatsappUrl), companyAddress: str(b.companyAddress, 500), updatedById: session.user.id,
  }
  const saved = await db.subscriberWelcomeTemplate.upsert({ where: { brand }, update: data, create: { brand, ...data } })
  return NextResponse.json(saved)
}
