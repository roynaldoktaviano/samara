import { NextRequest, NextResponse } from 'next/server'
import { Webhook } from 'svix'
import { resolveTenantBySlugFull } from '@/lib/resolve-tenant'
import { getTenantSecret } from '@/lib/tenant-secrets'

// Resend delivers events (email.opened, email.delivered, email.bounced, ...) via
// a Svix-signed webhook. Configure this URL in the Resend dashboard as
// `https://<app-domain>/api/webhooks/resend?tenant=<slug>` (defaults to 'samara'
// when omitted, matching the CF7 webhook convention) and subscribe to at least
// `email.opened`, `email.clicked`, `email.bounced` and `email.complained`.
//
// Bounces and spam complaints auto-unsubscribe the address (EmailUnsubscribe, which the
// campaign/automation audience resolver skips) so we never mail a dead or annoyed inbox
// again — repeat sends to those are what drag the domain into spam for guest follow-ups.
// Transient (soft) bounces — mailbox full, greylisting — are only logged, not suppressed.
const TRACKED_EVENTS = new Set(['email.opened', 'email.clicked', 'email.bounced', 'email.complained'])

type ResendEvent = {
  type?: string
  data?: {
    email_id?: string
    to?: string[] | string
    bounce?: { message?: string; type?: string; subType?: string }
    click?: { link?: string; ipAddress?: string; userAgent?: string }
    open?: { ipAddress?: string; userAgent?: string }
  }
}

export async function POST(request: NextRequest) {
  // Resolved before signature verification below, since the signing secret itself is per-tenant.
  const tenantSlug = request.nextUrl.searchParams.get('tenant')
  const resolved = await resolveTenantBySlugFull(tenantSlug)
  if (!resolved) return NextResponse.json({ error: 'Unknown or inactive tenant' }, { status: 400 })
  const { db, tenant } = resolved

  const secret = await getTenantSecret(tenant.id, 'resendWebhookSecret')
  if (!secret) return NextResponse.json({ error: 'RESEND_WEBHOOK_SECRET not configured' }, { status: 500 })

  const rawBody = await request.text()
  const svixHeaders = {
    'svix-id': request.headers.get('svix-id') ?? '',
    'svix-timestamp': request.headers.get('svix-timestamp') ?? '',
    'svix-signature': request.headers.get('svix-signature') ?? '',
  }

  let event: ResendEvent
  try {
    event = new Webhook(secret).verify(rawBody, svixHeaders) as ResendEvent
  } catch {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  const emailId = event.data?.email_id
  if (!event.type || !TRACKED_EVENTS.has(event.type) || !emailId) {
    return NextResponse.json({ ok: true, ignored: true })
  }

  const isComplaint = event.type === 'email.complained'
  const isSoftBounce = event.type === 'email.bounced' && /transient/i.test(event.data?.bounce?.type ?? '')
  const suppress = isComplaint || (event.type === 'email.bounced' && !isSoftBounce)
  const suppressReason = isComplaint ? 'complained' : 'bounced'
  const bounceMessage = isComplaint
    ? 'Marked as spam by recipient'
    : [event.data?.bounce?.type, event.data?.bounce?.subType, event.data?.bounce?.message].filter(Boolean).join(' · ') || 'Bounced'
  const toAddresses = (Array.isArray(event.data?.to) ? event.data.to : event.data?.to ? [event.data.to] : [])
    .map(a => a.match(/<([^>]+)>/)?.[1] ?? a).map(a => a.trim()).filter(Boolean)

  // Upsert keeps the first reason/campaign; the address is stored exactly as it was mailed
  // because the audience resolver matches on the raw string.
  const suppressAddresses = async (emails: string[], campaignId?: string) => {
    for (const email of new Set(emails)) {
      await db.emailUnsubscribe.upsert({ where: { email }, update: {}, create: { email, campaignId, reason: suppressReason } })
    }
  }

  const buildUpdate = (prevOpenedAt: Date | null, prevClickedAt: Date | null) => {
    if (event.type === 'email.opened') {
      return { openedAt: prevOpenedAt ?? new Date(), openCount: { increment: 1 } }
    }
    if (event.type === 'email.clicked') {
      return {
        clickedAt: prevClickedAt ?? new Date(),
        clickCount: { increment: 1 },
        lastClickUrl: event.data?.click?.link,
      }
    }
    if (suppress) return { status: 'SKIPPED_UNSUBSCRIBED' as const, unsubscribedAt: new Date(), errorMessage: bounceMessage }
    return { status: 'BOUNCED' as const, errorMessage: bounceMessage }
  }

  const clickedUrl = event.data?.click?.link
  const clickMeta = { ipAddress: event.data?.click?.ipAddress, userAgent: event.data?.click?.userAgent }
  const openMeta = { ipAddress: event.data?.open?.ipAddress, userAgent: event.data?.open?.userAgent }

  const campaignRecipient = await db.campaignRecipient.findFirst({ where: { resendId: emailId } })
  if (campaignRecipient) {
    await db.campaignRecipient.update({
      where: { id: campaignRecipient.id },
      data: buildUpdate(campaignRecipient.openedAt, campaignRecipient.clickedAt),
    })
    if (event.type === 'email.opened') {
      await db.campaignOpenEvent.create({ data: { recipientId: campaignRecipient.id, ...openMeta } })
    }
    if (event.type === 'email.clicked' && clickedUrl) {
      await db.campaignClickEvent.create({ data: { recipientId: campaignRecipient.id, url: clickedUrl, ...clickMeta } })
    }
    if (suppress) await suppressAddresses([campaignRecipient.email, ...toAddresses], campaignRecipient.campaignId)
    return NextResponse.json({ ok: true })
  }

  const newsletterRecipient = await db.newsletterRecipient.findFirst({ where: { resendId: emailId } })
  if (newsletterRecipient) {
    const update = buildUpdate(newsletterRecipient.openedAt, newsletterRecipient.clickedAt)
    await db.newsletterRecipient.update({
      where: { id: newsletterRecipient.id },
      // Newsletter status is a plain string (PENDING | SENT | FAILED | BOUNCED) — keep it BOUNCED there.
      data: 'status' in update ? { status: 'BOUNCED', errorMessage: update.errorMessage } : update,
    })
    if (event.type === 'email.opened') {
      await db.newsletterOpenEvent.create({ data: { recipientId: newsletterRecipient.id, ...openMeta } })
    }
    if (event.type === 'email.clicked' && clickedUrl) {
      await db.newsletterClickEvent.create({ data: { recipientId: newsletterRecipient.id, url: clickedUrl, ...clickMeta } })
    }
  }

  // Lead-magnet PDF email (Marketing › Lead Magnet › Sent log). Only opens are counted here: a
  // "View Document" click is counted by its own tracked redirect (/api/public/lead-magnet/pdf),
  // which also sees clicks when Resend click tracking is off — counting both would double it.
  if (!newsletterRecipient && event.type === 'email.opened') {
    const lmSend = await db.leadMagnetSend.findFirst({ where: { resendId: emailId }, select: { id: true } })
    if (lmSend) {
      const now = new Date()
      await db.leadMagnetSend.update({ where: { id: lmSend.id }, data: { openCount: { increment: 1 } } })
      await db.leadMagnetSend.updateMany({ where: { id: lmSend.id, openedAt: null }, data: { openedAt: now } })
    }
  }

  // Any other ERP email (Chat › Email follow-up, task/onboarding mail, receipts): a hard
  // bounce or spam complaint still takes that address off future marketing sends.
  if (suppress) await suppressAddresses(newsletterRecipient ? [newsletterRecipient.email, ...toAddresses] : toAddresses)

  return NextResponse.json({ ok: true })
}
