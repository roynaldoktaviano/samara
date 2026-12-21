import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { resolveTenantBySlugFull } from '@/lib/resolve-tenant'
import { logWebhookFailure } from '@/lib/webhook-log'
import { getFlywireConfig, verifyFlywireDigest, referenceFromCallback, syncFlywireRequest } from '@/lib/flywire'

// Flywire Payment Request callbacks. Register in Flywire Dashboard › Settings › Webhooks:
//   https://<app-domain>/api/webhooks/flywire?tenant=<slug>
// with payment_request.viewed / payment_guaranteed / fully_paid / installment_paid /
// installment_failed / expired. Signed with X-Flywire-Digest (see src/lib/flywire.ts).
//
// The payload has no request id, so we find our row by booking_reference (custom_fields) and
// then re-read the request from the API — the payload itself is only a "something changed".
// Always 2xx once the signature is valid: Flywire retries non-2xx up to 5 more times and a
// missed callback is recoverable anyway (Finance › Flywire Links › Sync statuses).
// /api/webhooks is already a public path in src/middleware.ts.
export async function POST(request: NextRequest) {
  const tenantSlug = request.nextUrl.searchParams.get('tenant')
  const resolved = await resolveTenantBySlugFull(tenantSlug)
  if (!resolved) {
    logWebhookFailure({ source: 'flywire', tenantSlug, reason: 'unknown_tenant' })
    return NextResponse.json({ error: 'Unknown or inactive tenant' }, { status: 400 })
  }
  const { db, tenant } = resolved
  const cfg = await getFlywireConfig(tenant.id)
  if (!cfg.sharedSecret) {
    logWebhookFailure({ source: 'flywire', tenantSlug: tenant.slug, reason: 'unauthorized', detail: 'FLYWIRE_SHARED_SECRET not configured' })
    return NextResponse.json({ error: 'Flywire shared secret not configured' }, { status: 500 })
  }

  const rawBody = await request.text()
  if (!verifyFlywireDigest(rawBody, request.headers.get('x-flywire-digest'), cfg.sharedSecret)) {
    logWebhookFailure({ source: 'flywire', tenantSlug: tenant.slug, reason: 'unauthorized', detail: 'Bad X-Flywire-Digest' })
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let payload: Record<string, unknown>
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ ok: true, ignored: 'not json' })
  }
  const type = typeof payload.type === 'string' ? payload.type
    : typeof payload.event_type === 'string' ? `payment.${payload.event_type}` : 'unknown'
  const reference = referenceFromCallback(payload)
  const row = reference ? await db.flywirePaymentRequest.findUnique({ where: { reference } }) : null

  await db.flywireWebhookEvent.create({
    data: { requestId: row?.id ?? null, type, reference, payload: payload as Prisma.InputJsonValue, matched: !!row },
  }).catch(e => console.error('[flywire webhook] event log failed', e))

  if (!row) {
    // Not one of ours (e.g. a link made by hand in the Flywire dashboard) — logged, nothing to update.
    return NextResponse.json({ ok: true, matched: false })
  }

  try {
    if (type === 'payment_request.expired' && row.status === 'ACTIVE') {
      await db.flywirePaymentRequest.update({ where: { id: row.id }, data: { status: 'EXPIRED' } })
      row.status = 'EXPIRED'
    }
    await syncFlywireRequest(db, cfg, row, { tenantId: tenant.id, eventType: type })
  } catch (e) {
    // Signature was valid and the event is stored — the next manual/auto sync picks it up.
    console.error('[flywire webhook] sync failed', row.reference, (e as Error).message)
    await db.flywirePaymentRequest.update({
      where: { id: row.id },
      data: { lastEventType: type, lastEventAt: new Date() },
    }).catch(() => {})
  }
  return NextResponse.json({ ok: true, matched: true })
}
