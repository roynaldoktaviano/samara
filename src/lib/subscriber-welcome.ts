import type { PrismaClient, WhatsappBrand } from '@prisma/client'
import { htmlToText } from '@/lib/resend-mailer'
import { WHATSAPP_BRAND_LABELS } from '@/lib/whatsapp-brands'
import { brandSenderEmail, erpReplyAddress, sendBrandEmail } from '@/lib/lead-magnet'
import { renderLeadMagnetHtml, renderLeadMagnetSubject } from '@/lib/lead-magnet-template'
import { appBaseUrl } from '@/lib/lead-magnet-tracking'
import { unsubscribeFooterHtml } from '@/lib/subscriber-welcome-template'

// Subscriber welcome email (Roy, 14 Dec 2026): a NEW newsletter subscriber from a brand site gets the
// brand's welcome email right away — Marketing › Subscriber Template (one design + sender per brand,
// switched on per brand). Sent as the brand via Resend like the lead-magnet email
// (src/lib/lead-magnet.ts sendBrandEmail). Not sent to: someone already on the list (a repeat
// sign-up), lead-magnet sign-ups (they get the PDF email), enquiry forms that ticked the updates box
// (they're leads — sales write to them), junk addresses, or manual adds / imports.
// Each attempt is a SubscriberWelcomeSend row; its unsubscribeToken backs the email's unsubscribe
// link + List-Unsubscribe header (/unsubscribe page, /api/marketing/unsubscribe).

type TemplateRow = {
  subject: string; html: string; heroImageUrl: string | null; websiteUrl: string | null; instagramUrl: string | null; whatsappUrl: string | null; companyAddress: string | null
  senderName: string | null; senderTitle: string | null; senderEmail: string | null; senderPhone: string | null; replyTo: string | null
}

export function welcomeUnsubscribeUrls(token: string) {
  const base = appBaseUrl()
  // The page asks to confirm; mail clients' one-click button POSTs straight to the API route.
  return { page: `${base}/unsubscribe?token=${token}`, oneClick: `${base}/api/marketing/unsubscribe?token=${token}` }
}

/** Subject + HTML (+ text) for one subscriber — also the editor's "Send test". */
export function composeSubscriberWelcomeEmail(p: { brand: WhatsappBrand; template: TemplateRow; guest: { firstName: string | null; fullName: string | null }; unsubscribeUrl: string; replyEmail?: string | null }) {
  const { template } = p
  const brandName = WHATSAPP_BRAND_LABELS[p.brand]
  const phone = template.senderPhone?.trim() ?? ''
  const vars: Record<string, string> = {
    guest_name: p.guest.firstName?.trim() || p.guest.fullName?.trim() || 'there',
    guest_full_name: p.guest.fullName?.trim() || '',
    hero_image: template.heroImageUrl || '',
    sender_name: template.senderName?.trim() || `The ${brandName} Team`,
    sender_title: template.senderTitle?.trim() || '',
    sender_email: brandSenderEmail(p.brand, template.senderEmail) || template.replyTo?.trim() || '',
    // Where a mailto: link must point for a reply to land in Chat › Email → a subscriber lead
    reply_email: p.replyEmail || template.replyTo?.trim() || brandSenderEmail(p.brand, template.senderEmail) || '',
    sender_phone: phone,
    sender_whatsapp: phone.replace(/\D/g, ''),
    brand_name: brandName,
    brand_name_caps: brandName.toUpperCase(),
    brand_website: template.websiteUrl || '',
    brand_instagram: template.instagramUrl || '',
    brand_whatsapp: template.whatsappUrl || '',
    company_address: template.companyAddress || '',
    unsubscribe_url: p.unsubscribeUrl,
  }
  const subject = renderLeadMagnetSubject(template.subject, vars) || `Welcome to ${brandName}`
  let html = renderLeadMagnetHtml(template.html, vars)
  // A marketing email always carries a way out — a design without {{unsubscribe_url}} gets a footer.
  if (!/\{\{\s*unsubscribe_url\s*\}\}/i.test(template.html)) {
    const footer = unsubscribeFooterHtml(p.unsubscribeUrl)
    html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${footer}</body>`) : html + footer
  }
  const text = htmlToText(html.replace(/<head[\s\S]*?<\/head>/i, '').replace(/<!--[\s\S]*?-->/g, '')).split('\n').map(l => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return { subject, html, text, vars }
}

export interface SubscriberWelcomeRequest {
  tenantId: string
  subscriberId: string
  email: string
  firstName: string | null
  fullName: string | null
  brand: WhatsappBrand
}

/** Sends the welcome email to a brand-new subscriber. Never throws; logs every attempt. */
export async function processSubscriberWelcome(db: PrismaClient, req: SubscriberWelcomeRequest): Promise<void> {
  const log = (status: 'SENT' | 'FAILED' | 'SKIPPED', extra: { error?: string; resendId?: string; sentAt?: Date; unsubscribeToken?: string } = {}) =>
    db.subscriberWelcomeSend.create({
      data: { subscriberId: req.subscriberId, email: req.email, name: req.fullName || null, brand: req.brand, status, ...extra, error: extra.error?.slice(0, 1000) },
    }).catch(e => console.error('[subscriber welcome] log failed', e))
  let rowId: string | null = null
  try {
    const template = await db.subscriberWelcomeTemplate.findUnique({ where: { brand: req.brand } })
    // Not set up / switched off for this brand: nothing to do, and nothing worth a row.
    if (!template?.enabled) return
    const sub = await db.newsletterSubscriber.findUnique({ where: { id: req.subscriberId }, select: { isJunk: true, junkReason: true, consent: true, status: true } })
    if (!sub || !sub.consent || sub.status === 'UNSUBSCRIBED') return
    if (sub.isJunk) { await log('SKIPPED', { error: `Junk address (${sub.junkReason ?? 'flagged'})` }); return }

    // The row first: its token goes into the unsubscribe link.
    const row = await db.subscriberWelcomeSend.create({
      data: { subscriberId: req.subscriberId, email: req.email, name: req.fullName || null, brand: req.brand, status: 'PENDING' },
      select: { id: true, unsubscribeToken: true },
    })
    rowId = row.id
    const urls = welcomeUnsubscribeUrls(row.unsubscribeToken)
    const { subject, html, text, vars } = composeSubscriberWelcomeEmail({ brand: req.brand, template, guest: { firstName: req.firstName, fullName: req.fullName }, unsubscribeUrl: urls.page, replyEmail: await erpReplyAddress(req.tenantId, template.replyTo) })
    const result = await sendBrandEmail(req.tenantId, {
      to: req.email, subject, html, text, senderName: vars.sender_name, senderEmail: brandSenderEmail(req.brand, template.senderEmail),
      replyTo: template.replyTo, attachmentUrl: null,
      headers: { 'List-Unsubscribe': `<${urls.oneClick}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    })
    await db.subscriberWelcomeSend.update({
      where: { id: row.id },
      data: result.ok ? { status: 'SENT', resendId: result.id, sentAt: new Date() } : { status: 'FAILED', error: result.error.slice(0, 1000) },
    })
  } catch (e) {
    console.error('[subscriber welcome] failed', req.email, e)
    const error = (e instanceof Error ? e.message : String(e)).slice(0, 1000)
    if (rowId) await db.subscriberWelcomeSend.update({ where: { id: rowId }, data: { status: 'FAILED', error } }).catch(() => {})
    else await log('FAILED', { error })
  }
}
