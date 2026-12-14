import { NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'
import { tenantBrands } from '@/lib/whatsapp-brands'
import { erpReplyAddress } from '@/lib/lead-magnet'
import { DEFAULT_LEAD_MAGNET_HTML, DEFAULT_LEAD_MAGNET_SENDER, DEFAULT_LEAD_MAGNET_SUBJECT } from '@/lib/lead-magnet-template'

// Marketing › Lead Magnet: one email design per brand + its destinations (page → PDF).
// A brand without a saved design gets the default one (not enabled until saved + switched on).
export async function GET() {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const brands = tenantBrands((session.user as { tenantSlug?: string }).tenantSlug)
  const tenantId = (session.user as { tenantId?: string }).tenantId
  // {{reply_email}} in the preview: where replies land in Chat › Email (src/lib/lead-magnet.ts)
  const replyAddress = tenantId ? await erpReplyAddress(tenantId, null) : null
  const [templates, destinations, sent, stats] = await Promise.all([
    db.leadMagnetTemplate.findMany(),
    db.leadMagnetDestination.findMany({ orderBy: [{ brand: 'asc' }, { name: 'asc' }] }),
    db.leadMagnetSend.count({ where: { status: 'SENT' } }),
    db.leadMagnetSend.groupBy({ by: ['status'], _count: { _all: true } }),
  ])
  const [replied, opened, downloaded, clicked] = await Promise.all([
    db.leadMagnetSend.count({ where: { repliedAt: { not: null } } }),
    db.leadMagnetSend.count({ where: { openedAt: { not: null } } }),
    db.leadMagnetSend.count({ where: { downloadedAt: { not: null } } }),
    db.leadMagnetSend.count({ where: { clickedAt: { not: null } } }),
  ])
  return NextResponse.json({
    brands,
    replyAddress,
    templates: brands.map(brand => {
      const t = templates.find(x => x.brand === brand)
      return t ?? {
        id: null, brand, enabled: false, subject: DEFAULT_LEAD_MAGNET_SUBJECT, html: DEFAULT_LEAD_MAGNET_HTML,
        senderName: null, senderTitle: null, senderEmail: DEFAULT_LEAD_MAGNET_SENDER[brand] ?? null, senderPhone: null, replyTo: null, heroImageUrl: null, websiteUrl: null, instagramUrl: null, whatsappUrl: null, companyAddress: null,
      }
    }),
    destinations,
    defaultHtml: DEFAULT_LEAD_MAGNET_HTML,
    stats: { sent, replied, opened, downloaded, clicked, byStatus: Object.fromEntries(stats.map(s => [s.status, s._count._all])) },
  })
}
