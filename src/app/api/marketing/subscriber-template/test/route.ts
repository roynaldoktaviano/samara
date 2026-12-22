import { NextRequest, NextResponse } from 'next/server'
import type { WhatsappBrand } from '@prisma/client'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'
import { tenantBrands } from '@/lib/whatsapp-brands'
import { brandSenderEmail, erpReplyAddress, sendBrandEmail } from '@/lib/lead-magnet'
import { composeSubscriberWelcomeEmail } from '@/lib/subscriber-welcome'
import { appBaseUrl } from '@/lib/lead-magnet-tracking'

// "Send test": the brand's welcome design + sender (as currently typed, unsaved is fine) to the person
// clicking — nothing is logged, and its unsubscribe link is a dummy that unsubscribes no one.
export async function POST(req: NextRequest) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const tenantId = (session.user as { tenantId?: string }).tenantId
  if (!tenantId) return NextResponse.json({ error: 'No tenant on session' }, { status: 400 })
  const b = await req.json().catch(() => ({}))
  const brand = b.brand as WhatsappBrand
  if (!tenantBrands((session.user as { tenantSlug?: string }).tenantSlug).includes(brand)) return NextResponse.json({ error: 'Unknown brand' }, { status: 400 })
  const me = await db.user.findUnique({ where: { id: session.user.id }, select: { name: true, email: true } })
  if (!me) return NextResponse.json({ error: 'User not found' }, { status: 404 })
  const template = {
    subject: String(b.subject ?? ''), html: String(b.html ?? ''), heroImageUrl: b.heroImageUrl || null, websiteUrl: b.websiteUrl || null,
    instagramUrl: b.instagramUrl || null, whatsappUrl: b.whatsappUrl || null, companyAddress: b.companyAddress || null,
    senderName: b.senderName || null, senderTitle: b.senderTitle || null, senderEmail: b.senderEmail || null, senderPhone: b.senderPhone || null, replyTo: b.replyTo || null,
  }
  const mail = composeSubscriberWelcomeEmail({
    brand, template, guest: { firstName: me.name?.split(' ')[0] ?? null, fullName: me.name ?? null },
    unsubscribeUrl: `${appBaseUrl()}/unsubscribe?token=test`,
    replyEmail: await erpReplyAddress(tenantId, template.replyTo),
  })
  const result = await sendBrandEmail(tenantId, {
    to: me.email, subject: `[TEST] ${mail.subject}`, html: mail.html, text: mail.text,
    senderName: mail.vars.sender_name, senderEmail: brandSenderEmail(brand, template.senderEmail), replyTo: template.replyTo, attachmentUrl: null,
  })
  if (!result.ok) return NextResponse.json({ error: result.error ?? 'Send failed' }, { status: 502 })
  return NextResponse.json({ ok: true, to: me.email })
}
