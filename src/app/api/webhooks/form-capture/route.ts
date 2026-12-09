import { NextRequest, NextResponse } from 'next/server'
import { resolveTenantBySlugFull } from '@/lib/resolve-tenant'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { logWebhookFailure } from '@/lib/webhook-log'
import { providedWebhookSecret, webhookSecretMatches } from '@/lib/webhook-secret'
import { recordCapture } from '@/lib/form-capture'

// Browser copy of a website form submit, relayed by the WordPress site (Samara ERP Tracking plugin,
// /wp-json/samara/v1/form-capture) with the same secret as the CF7 webhook. Stores it only; the
// lead is made by the normal server copy (/api/webhooks/cf7), or — when that never comes — by the
// rescue job (src/lib/form-capture.ts).
const MAX_BODY = 64 * 1024

export async function POST(request: NextRequest) {
  const rawTenantSlug = request.nextUrl.searchParams.get('tenant')
  const text = await request.text().catch(() => '')
  if (text.length > MAX_BODY) return NextResponse.json({ error: 'Too large' }, { status: 413 })
  let body: Record<string, unknown> = {}
  try { body = JSON.parse(text) } catch { return NextResponse.json({ error: 'Bad JSON' }, { status: 400 }) }

  try {
    const resolved = await resolveTenantBySlugFull(rawTenantSlug)
    if (!resolved) return NextResponse.json({ error: 'Unknown or inactive tenant' }, { status: 400 })
    const { db, tenant } = resolved
    const expected = await getTenantSecret(tenant.id, 'cf7WebhookSecret')
    if (!webhookSecretMatches(providedWebhookSecret(request), expected)) {
      logWebhookFailure({ source: 'FORM_CAPTURE', tenantSlug: tenant.slug, reason: 'unauthorized', rawPayload: { kind: String(body.kind ?? '') } })
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const r = await recordCapture(db, body)
    return NextResponse.json(r, { status: r.ok ? 200 : 400 })
  } catch (error) {
    console.error('[form-capture webhook]', error)
    logWebhookFailure({ source: 'FORM_CAPTURE', tenantSlug: rawTenantSlug, reason: 'exception', detail: String(error), rawPayload: { kind: String(body.kind ?? '') } })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
