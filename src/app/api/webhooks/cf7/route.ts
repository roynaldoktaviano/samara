import { NextRequest, NextResponse } from 'next/server'
import { resolveTenantBySlugFull } from '@/lib/resolve-tenant'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { logWebhookFailure } from '@/lib/webhook-log'
import { getClientIp } from '@/lib/geo-country'
import { providedWebhookSecret, webhookSecretMatches } from '@/lib/webhook-secret'
import { formPayloadToJsonSafe, ingestWebsiteForm, pickField } from '@/lib/website-form-intake'
import { markServerCopy, serverCopyAlreadyRescued } from '@/lib/form-capture'

// Called server-to-server only, by the WordPress site (the Samara ERP Tracking plugin: Contact Form 7
// on wpcf7_before_send_mail, Elementor Pro forms on elementor_pro/forms/new_record) with the secret in
// the X-Webhook-Secret header, so the secret never reaches the browser. No CORS and no ?secret= — a
// browser can't call this, and the secret never lands in a URL or access log.
// The lead / enquiry / deal logic lives in src/lib/website-form-intake.ts (shared with the
// form-capture rescue, src/lib/form-capture.ts).
function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status })
}

export async function POST(request: NextRequest) {
  // Raw ?tenant= as given, before it's known to resolve to anything — kept
  // around so a failure log can still be written even when the tenant lookup
  // below fails.
  const rawTenantSlug = request.nextUrl.searchParams.get('tenant')

  // ── Parse body (JSON or form-encoded) ──────────────────────────────────────
  // Done up front, before any validation, so every rejection path below —
  // including "unknown tenant" and "bad secret" — can still log what was
  // actually submitted. A parse failure here just leaves `data` empty rather
  // than aborting the request; the "insufficient contact data" check further
  // down will catch that case and still log it.
  const contentType = request.headers.get('content-type') ?? ''
  let data: Record<string, unknown> = {}
  try {
    if (contentType.includes('application/json')) {
      data = await request.json()
    } else if (
      contentType.includes('application/x-www-form-urlencoded') ||
      contentType.includes('multipart/form-data')
    ) {
      const form = await request.formData()
      for (const [k, v] of form.entries()) data[k] = v
    } else {
      const text = await request.text()
      try {
        data = JSON.parse(text)
      } catch {
        for (const [k, v] of new URLSearchParams(text).entries()) data[k] = v
      }
    }
  } catch { /* leave data empty — still worth logging on rejection below */ }

  try {
    // ── Resolve which tenant this lead belongs to ────────────────────────────
    // Each tenant's WordPress site should post to `?tenant=<slug>`.
    // Falls back to 'samara' when omitted, so existing form configs keep working.
    // Resolved before the secret check below, since the secret itself is per-tenant.
    const resolved = await resolveTenantBySlugFull(rawTenantSlug)
    if (!resolved) {
      logWebhookFailure({ source: 'CF7', tenantSlug: rawTenantSlug, reason: 'unknown_tenant', rawPayload: formPayloadToJsonSafe(data) })
      return json({ error: 'Unknown or inactive tenant' }, 400)
    }
    const { db, tenant } = resolved

    // ── Verify secret token ──────────────────────────────────────────────────
    const expected = await getTenantSecret(tenant.id, 'cf7WebhookSecret')
    if (!webhookSecretMatches(providedWebhookSecret(request), expected)) {
      logWebhookFailure({ source: 'CF7', tenantSlug: tenant.slug, reason: 'unauthorized', rawPayload: formPayloadToJsonSafe(data) })
      return json({ error: 'Unauthorized' }, 401)
    }

    // Same submit as a browser capture the ERP already turned into the lead (the plugin's WP-Cron
    // retry arriving late) → nothing more to store.
    const captureId = pickField(data, 'samara_capture_id')
    if (captureId && await serverCopyAlreadyRescued(db, captureId)) {
      await markServerCopy(db, captureId)
      return json({ ok: true, duplicate: true, rescued: true })
    }

    const result = await ingestWebsiteForm(db, tenant, data, { requestIp: getClientIp(request) })
    if (!result.ok) {
      logWebhookFailure({ source: 'CF7', tenantSlug: tenant.slug, reason: result.reason, rawPayload: formPayloadToJsonSafe(data) })
      if (captureId) await markServerCopy(db, captureId)
      return json({ error: 'Insufficient contact data' }, 400)
    }
    if ('skipped' in result) {
      if (captureId) await markServerCopy(db, captureId)
      return json({ ok: true, skipped: result.skipped, formId: result.formId })
    }
    if (captureId) await markServerCopy(db, captureId, result.ownerType === 'customer' ? { customerId: result.ownerId } : { leadId: result.ownerId })
    return json({ ok: true, ownerType: result.ownerType, ownerId: result.ownerId, ...(result.duplicate ? { duplicate: true } : {}) })
  } catch (error) {
    logWebhookFailure({ source: 'CF7', tenantSlug: rawTenantSlug, reason: 'exception', detail: String(error), rawPayload: formPayloadToJsonSafe(data) })
    console.error('[CF7 webhook]', error)
    return json({ error: 'Internal server error' }, 500)
  }
}
