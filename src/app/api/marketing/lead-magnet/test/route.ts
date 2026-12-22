import { NextRequest, NextResponse } from 'next/server'
import type { WhatsappBrand } from '@prisma/client'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'
import { brandSenderEmail, composeLeadMagnetEmail, erpReplyAddress, sendBrandEmail } from '@/lib/lead-magnet'
import { tenantBrands } from '@/lib/whatsapp-brands'

// "Send test": the brand's design + sender (as currently typed, unsaved is fine) for one destination,
// sent to the person clicking — nothing is logged or filed in Chat › Email.
export async function POST(req: NextRequest) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const tenantId = (session.user as { tenantId?: string }).tenantId
  if (!tenantId) return NextResponse.json({ error: 'No tenant on session' }, { status: 400 })
  const b = await req.json().catch(() => ({}))
  const brand = b.brand as WhatsappBrand
  if (!tenantBrands((session.user as { tenantSlug?: string }).tenantSlug).includes(brand)) return NextResponse.json({ error: 'Unknown brand' }, { status: 400 })
  const rule = typeof b.destinationId === 'string' ? await db.leadMagnetDestination.findUnique({ where: { id: b.destinationId } }) : null
  const me = await db.user.findUnique({ where: { id: session.user.id }, select: { name: true, email: true } })
  if (!me) return NextResponse.json({ error: 'User not found' }, { status: 404 })
  const template = {
    subject: String(b.subject ?? ''), html: String(b.html ?? ''), heroImageUrl: b.heroImageUrl || null, websiteUrl: b.websiteUrl || null,
    instagramUrl: b.instagramUrl || null, whatsappUrl: b.whatsappUrl || null, companyAddress: b.companyAddress || null,
    senderName: b.senderName || null, senderTitle: b.senderTitle || null, senderEmail: b.senderEmail || null, senderPhone: b.senderPhone || null, replyTo: b.replyTo || null,
  }
  const sample = rule ?? { name: 'Sample Destination', pdfUrl: null, pdfTitle: 'Sample Charter Proposal', pdfSizeBytes: 2_500_000, pdfPages: 12, heroImageUrl: null, subject: null, html: null }
  const mail = composeLeadMagnetEmail({ brand, template, rule: sample, guest: { firstName: me.name?.split(' ')[0] ?? null, fullName: me.name ?? me.email }, replyEmail: await erpReplyAddress(tenantId, template.replyTo) })
  const result = await sendBrandEmail(tenantId, {
    to: me.email, subject: `[TEST] ${mail.subject}`, html: mail.html, text: mail.text,
    senderName: mail.vars.sender_name, senderEmail: brandSenderEmail(brand, template.senderEmail), replyTo: template.replyTo, attachmentUrl: sample.pdfUrl,
  })
  if (!result.ok) return NextResponse.json({ error: result.error ?? 'Send failed' }, { status: 502 })
  return NextResponse.json({ ok: true, to: me.email })
}
