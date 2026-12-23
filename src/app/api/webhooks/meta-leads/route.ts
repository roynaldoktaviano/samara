import crypto from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { notifyNewLead } from '@/lib/lead-notify'
import { resolveTenantBySlugFull } from '@/lib/resolve-tenant'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { logActivity } from '@/lib/activity'
import { brandForInquiry } from '@/lib/whatsapp-lead'
import { isDealMakerOn } from '@/lib/deal-maker-switch'
import { contactLockKeys, enquirySummary, flushDealPushes, lockContact, runDealMaker, tripTypeFromText, type PushNotice } from '@/lib/deal-maker'
import { inferDealYacht } from '@/lib/deal-product-interest'
import { logWebhookFailure } from '@/lib/webhook-log'
import { WHATSAPP_GRAPH_VERSION, clampTenantBrand, tenantDefaultBrand } from '@/lib/whatsapp-brands'
import { handleMetaMessagingEvents, hasMetaMessagingEvents, type MetaMessagingBody } from '@/lib/meta-dm'
import { fillEmptyOnly, findContactByIdentity, normalizeEmail, toE164 } from '@/lib/contact-identity'
import { finalizeInquiry } from '@/lib/contact-attribution'
import { handleMetaFeedChanges, hasFeedComments } from '@/lib/social-comments'

// Meta (Facebook/Instagram) Lead Ads instant-form leads → Lead + Inquiry, same
// owner resolution as the website CF7 webhook (existing Customer → existing Lead → new Lead).
// Accepts two kinds of delivery on the same URL:
//
// 1. Native Meta leadgen webhook — Meta only sends a leadgen_id, the actual answers
//    are fetched back from the Graph API with the Page token.
//      Meta App → Webhooks → Page → subscribe to `leadgen`
//      Callback URL:  https://<app-domain>/api/webhooks/meta-leads?tenant=<slug>
//      Verify token:  "Meta Lead Ads Webhook Secret" in Super Admin
//    The page must also have the app installed (POST /{page-id}/subscribed_apps
//    with subscribed_fields=leadgen).
//
// 2. Flat payload (Zapier / Make / manual re-post of a Meta CSV export row) —
//    POST https://<app-domain>/api/webhooks/meta-leads?tenant=<slug>
//    with the secret in a header (X-Webhook-Secret: <secret>, or Authorization: Bearer <secret>,
//    or an HMAC-SHA256 of the body) — never in the URL or body.
//    JSON keyed by the same column names as the Meta lead CSV export:
//    id, created_time, ad_id, ad_name, adset_id, adset_name, campaign_id, campaign_name,
//    form_id, form_name, is_organic, platform, full_name, email, phone_number, plus
//    each custom question as its own key (or a Graph-style `field_data` array).

const SOURCE = 'META_LEAD_AD'

const GRAPH_LEAD_FIELDS = [
  'id', 'created_time', 'ad_id', 'ad_name', 'adset_id', 'adset_name',
  'campaign_id', 'campaign_name', 'form_id', 'is_organic', 'platform', 'field_data',
].join(',')

// Keys of the CSV export / Graph lead object that describe the ad, not the person's answers.
const META_KEYS = new Set([
  'id', 'leadgen_id', 'created_time', 'ad_id', 'ad_name', 'adset_id', 'adset_name',
  'campaign_id', 'campaign_name', 'form_id', 'form_name', 'is_organic', 'platform',
  'lead_status', 'page_id', 'field_data', 'secret', 'tenant',
  // Extra envelope keys some relay tools add around the lead.
  'lead_id', 'brand', 'event', 'source', 'sent_at', 'freshsales_contact_id',
])
const CONTACT_KEYS = new Set(['full_name', 'first_name', 'last_name', 'email', 'phone_number', 'phone'])

interface MetaLead {
  leadgenId: string
  createdTime: Date
  adId: string
  adName: string
  adsetName: string
  campaignName: string
  formId: string
  formName: string
  isOrganic: boolean
  platform: string
  fields: Record<string, string>
  raw: Record<string, string>
}

type IngestResult =
  | { ok: true; ownerType: 'customer' | 'lead'; ownerId: string; duplicate: boolean }
  | { ok: false; reason: 'insufficient_contact_data' }

function str(v: unknown): string {
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return ''
}

// Flattens to string-only values for logging/audit. Relay tools (Zapier, Make, custom
// syncs) often nest the person under e.g. `contact: {...}` or answers under `fields: [...]`,
// so nested objects are lifted to their leaf keys — a top-level key always wins a clash.
// Answer lists ({name, values} as in Graph's field_data, or {key|question|label, value|answer})
// become "<name>": "a, b".
function toJsonSafe(data: Record<string, unknown>, out: Record<string, string> = {}, parentKey = ''): Record<string, string> {
  for (const [k, v] of Object.entries(data)) {
    if (k === 'secret') continue
    if (Array.isArray(v)) {
      if (v.every(item => typeof item !== 'object' || item === null)) {
        const joined = v.map(str).filter(Boolean).join(', ')
        if (joined && (!parentKey || !(k in out))) out[k] = joined
        continue
      }
      for (const item of v) {
        if (!item || typeof item !== 'object') continue
        const o = item as Record<string, unknown>
        const name = str(o.name) || str(o.key) || str(o.question) || str(o.label)
        const value = 'values' in o ? (Array.isArray(o.values) ? o.values : [o.values]) : [o.value ?? o.answer]
        if (name && value.some(x => str(x))) {
          if (!(name in out)) out[name] = value.map(str).filter(Boolean).join(', ')
        } else {
          toJsonSafe(o, out, k)
        }
      }
    } else if (v && typeof v === 'object') {
      toJsonSafe(v as Record<string, unknown>, out, k)
    } else if (str(v)) {
      // A bare `name` only means the person's name inside a contact-like object.
      const key = k === 'name' && /contact|lead|person|customer|user|guest/i.test(parentKey) ? 'full_name' : k
      if (!parentKey || !(key in out)) out[key] = str(v)
    }
  }
  return out
}

function parseCreatedTime(raw: string): Date {
  // Graph gives "2026-09-26T04:07:03+0000"; the CSV export gives "09/26/2026 04:07:03".
  const d = new Date(raw.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'))
  return isNaN(d.getTime()) ? new Date() : d
}

function toMetaLead(data: Record<string, unknown>): MetaLead {
  const raw = toJsonSafe(data)
  const fields: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (!META_KEYS.has(k)) fields[k] = v
  }
  const platform = (raw.platform ?? '').toLowerCase()
  return {
    leadgenId:    raw.leadgen_id || raw.lead_id || str(data.id),
    createdTime:  parseCreatedTime(raw.created_time ?? ''),
    adId:         raw.ad_id ?? '',
    adName:       raw.ad_name ?? '',
    adsetName:    raw.adset_name ?? '',
    campaignName: raw.campaign_name ?? '',
    formId:       raw.form_id ?? '',
    formName:     raw.form_name ?? '',
    isOrganic:    (raw.is_organic ?? '').toLowerCase() === 'true',
    platform:     platform === 'ig' ? 'instagram' : platform === 'fb' ? 'facebook' : platform,
    fields,
    raw,
  }
}

// Meta answer values come snake-cased: "5–8_nov_·_4d3n" → "5–8 Nov · 4D3N".
function prettyAnswer(v: string): string {
  return v
    .replace(/_/g, ' ')
    .replace(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/gi, m => m[0].toUpperCase() + m.slice(1).toLowerCase())
    .replace(/\b(\d+)d(\d+)n\b/gi, '$1D$2N')
    .replace(/\s+/g, ' ')
    .trim()
}

// "Which_departure_are_you_interested_in?" → "Which departure are you interested in?"
function prettyQuestion(k: string): string {
  const s = k.replace(/_/g, ' ').trim()
  return s.charAt(0).toUpperCase() + s.slice(1)
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

// "5–8 Nov", "28 Nov – 1 Dec" → check-in/out dates. The year isn't in the answer, so it's
// the lead's own year, rolled forward when that would put the trip well in the past
// (a December lead asking about a January departure).
function parseDepartureRange(label: string, ref: Date): { checkIn: Date; checkOut: Date } | null {
  const m = label.toLowerCase().match(/(\d{1,2})\s*([a-z]{3,9})?\s*[–—-]\s*(\d{1,2})\s*([a-z]{3,9})/)
  if (!m) return null
  const endMonth = MONTHS.indexOf(m[4].slice(0, 3))
  const startMonth = m[2] ? MONTHS.indexOf(m[2].slice(0, 3)) : endMonth
  if (endMonth < 0 || startMonth < 0) return null
  let year = ref.getUTCFullYear()
  if (Date.UTC(year, startMonth, +m[1]) < ref.getTime() - 31 * 86_400_000) year++
  const endYear = endMonth < startMonth ? year + 1 : year
  const checkIn = new Date(Date.UTC(year, startMonth, +m[1]))
  const checkOut = new Date(Date.UTC(endYear, endMonth, +m[3]))
  if (isNaN(checkIn.getTime()) || isNaN(checkOut.getTime())) return null
  return { checkIn, checkOut }
}

// "Samara 1 / Bali + Jakarta / …" → "Samara I". Checked in order, so a campaign name wins
// over the form name; Samara II is tested before Samara I since "Samara I" prefixes it.
function vesselFromNames(...names: string[]): string | null {
  for (const name of names) {
    if (!name) continue
    if (/otium/i.test(name)) return 'Otium'
    if (/mischief/i.test(name)) return 'Mischief'
    if (/samara\s*(ii|2)\b/i.test(name)) return 'Samara II'
    if (/samara\s*(i|1)\b/i.test(name)) return 'Samara I'
  }
  return null
}

async function ingestLead(db: PrismaClient, lead: MetaLead, tenantSlug: string, tenantId?: string): Promise<IngestResult> {
  const f = lead.fields
  // Same identity rule as the website form: normalised email, exact E.164 (Meta sends "+62…").
  const email = normalizeEmail(f.email) ?? ''
  const rawPhone = f.phone_number ?? f.phone ?? ''
  const phoneE164 = toE164(rawPhone)
  const phone = phoneE164 ?? rawPhone.trim()
  let firstName = f.first_name ?? ''
  let lastName = f.last_name ?? ''
  const fullNameField = f.full_name ?? ''
  if (!firstName && fullNameField) {
    const parts = fullNameField.split(/\s+/)
    firstName = parts[0]
    lastName = parts.slice(1).join(' ')
  }
  if (!firstName && !email && !phone) return { ok: false, reason: 'insufficient_contact_data' }
  const fullName = fullNameField || [firstName, lastName].filter(Boolean).join(' ') || email || phone

  // Custom questions: departure → dates, guest count → guestCount, the rest only in the message.
  const questions = Object.entries(f).filter(([k]) => !CONTACT_KEYS.has(k))
  const departureEntry = questions.find(([k]) => /departure|date|trip|when/i.test(k))
  const guestsEntry = questions.find(([k]) => /guest|pax|people|person|travell?ing/i.test(k))
  const departure = departureEntry ? prettyAnswer(departureEntry[1]) : ''
  const range = departure ? parseDepartureRange(departure, lead.createdTime) : null
  const guestCount = guestsEntry ? parseInt(guestsEntry[1], 10) : NaN

  const message = [
    ...questions.map(([k, v]) => `${prettyQuestion(k)}: ${prettyAnswer(v)}`),
    lead.formName && `Form: ${lead.formName}`,
    lead.adName && `Ad: ${lead.adName}`,
  ].filter(Boolean).join('\n')

  const website = lead.platform ? `${lead.platform}.com` : null
  // The vessel the ad is for, read off the campaign name (then form/ad set name) — doubles
  // as tripType so brandForInquiry routes Otium/Mischief leads to that brand's sales pool.
  const vessel = vesselFromNames(lead.campaignName, lead.formName, lead.adsetName)
  const tripType = vessel || lead.formName || lead.campaignName || null
  const utmSource = lead.platform || 'meta'
  const utmMedium = lead.isOrganic ? 'organic_social' : 'paid_social'

  // Same per-contact advisory lock keys as every other intake path (src/lib/deal-maker.ts), so the
  // same person arriving from the form and an Instant Form at once is one Lead and one deal.
  const lockKeys = contactLockKeys(email, phoneE164)

  // Set when this delivery created a brand-new Lead → "New lead" notice after commit.
  let newLeadId: string | null = null
  const result = await db.$transaction(async (tx) => {
    await lockContact(tx, lockKeys)
    newLeadId = null

    // Meta retries deliveries it didn't get a 200 for — the leadgen id makes that idempotent.
    if (lead.leadgenId) {
      const seen = await tx.inquiry.findFirst({
        where: { source: SOURCE, reference: lead.leadgenId },
        select: { leadId: true, customerId: true },
      })
      if (seen && (seen.customerId || seen.leadId)) {
        return seen.customerId
          ? { ownerType: 'customer' as const, ownerId: seen.customerId, duplicate: true, pushes: [] as PushNotice[] }
          : { ownerType: 'lead' as const, ownerId: seen.leadId!, duplicate: true, pushes: [] as PushNotice[] }
      }
    }

    let ownerType: 'customer' | 'lead'
    let ownerId: string

    // Guest first, then Lead (src/lib/contact-identity.ts); only empty fields are filled.
    const match = await findContactByIdentity(tx, { email, phoneE164 })
    if (match?.type === 'customer') {
      ownerType = 'customer'
      const cur = await tx.customer.findUniqueOrThrow({ where: { id: match.id }, select: { email: true, phone: true } })
      const fill = fillEmptyOnly(cur, { email: email || null, phone: phone || null })
      if (Object.keys(fill).length) await tx.customer.update({ where: { id: match.id }, data: fill })
      ownerId = match.id
    } else if (match?.type === 'lead') {
      ownerType = 'lead'
      const cur = await tx.lead.findUniqueOrThrow({ where: { id: match.id }, select: { firstName: true, lastName: true, email: true, phone: true, productInterest: true } })
      const fill = fillEmptyOnly(cur, { email: email || null, phone: phone || null, productInterest: vessel || null })
      const rename = !cur.firstName && firstName ? { firstName, lastName: lastName || null, name: fullName } : {}
      if (Object.keys(fill).length || Object.keys(rename).length) {
        await tx.lead.update({ where: { id: match.id }, data: { ...fill, ...rename } })
      }
      ownerId = match.id
    } else {
      ownerType = 'lead'
      const created = await tx.lead.create({
        data: {
          name:      fullName,
          firstName: firstName || null,
          lastName:  lastName  || null,
          email:     email     || null,
          phone:     phone     || null,
          productInterest: vessel || null,
        },
        select: { id: true },
      })
      ownerId = created.id
      newLeadId = created.id
    }

    const inquiry = await tx.inquiry.create({
      select: { id: true },
      data: {
        source: SOURCE,
        ...(ownerType === 'customer' ? { customerId: ownerId } : { leadId: ownerId }),
        checkInDate:  range?.checkIn ?? null,
        checkOutDate: range?.checkOut ?? null,
        guestCount:   isFinite(guestCount) ? guestCount : null,
        tripType,
        message:      message || null,
        website,
        leadSource:   'Meta Lead Ad',
        reference:    lead.leadgenId || null,
        // Campaign → utm_campaign, ad set → utm_term, ad → utm_content, mirroring how
        // Meta's own URL parameters ({{campaign.name}} etc.) are usually mapped.
        utmSource,
        utmMedium,
        utmCampaign:  lead.campaignName || null,
        utmTerm:      lead.adsetName    || null,
        utmContent:   lead.adName       || null,
        lastSource:   utmSource,
        lastMedium:   utmMedium,
        lastCampaign: lead.campaignName || null,
        lastTerm:     lead.adsetName    || null,
        lastContent:  lead.adName       || null,
        rawPayload:   lead.raw,
        createdAt:    lead.createdTime,
      },
    })

    // Deal rules (parity B) — same as the website form. The vessel picks the brand pipeline.
    const guests = isFinite(guestCount) ? guestCount : null
    const dealBrand = clampTenantBrand(tenantSlug, brandForInquiry(website, tripType, tenantDefaultBrand(tenantSlug)))
    const dealTripType = tripTypeFromText(vessel || lead.formName || null, dealBrand)
    // Switched off by an admin (src/lib/deal-maker-switch.ts) → lead + enquiry only, no automatic deal.
    const dm = !(await isDealMakerOn(tx, 'META_FORM')) ? { pushes: [] as PushNotice[] } : await runDealMaker(tx, {
      ...(ownerType === 'customer' ? { customerId: ownerId } : { leadId: ownerId }),
      brand: dealBrand,
      tripType: dealTripType,
      productInterest: inferDealYacht({ text: [vessel, lead.formName].filter(Boolean).join(' '), brand: dealBrand, tripType: dealTripType }),
      channel: 'META_FORM',
      enquiry: true,
      inquiryId: inquiry.id,
      summary: enquirySummary({ tripType: [lead.formName, departure].filter(Boolean).join(' · ') || null, guestCount: guests, checkIn: range?.checkIn ?? null, checkOut: range?.checkOut ?? null }),
      travelStartDate: range?.checkIn ?? null, travelEndDate: range?.checkOut ?? null, guestCount: guests,
    })

    // Normalised UTMs, acquisition brand, standard trip type + the ad attribution of this person's deals
    await finalizeInquiry(tx, inquiry.id, { brand: dealBrand })

    return { ownerType, ownerId, duplicate: false, pushes: dm.pushes }
  }, { timeout: 20000 })

  if (!result.duplicate) {
    await Promise.all([
      flushDealPushes(db, result.pushes, { tenantId }),
      newLeadId ? notifyNewLead(db, newLeadId, { via: 'Meta lead form', tenantId }) : null,
    ])
    logActivity({
      userId: '', userName: 'Meta Lead Ads', userRole: 'SYSTEM',
      action: 'CREATE', entity: result.ownerType === 'customer' ? 'Customer' : 'Lead', entityId: result.ownerId,
      detail: `Meta lead form: ${fullName}${lead.formName ? ` · ${lead.formName}` : ''}${departure ? ` · ${departure}` : ''}`,
    }, db).catch(() => {})
  }

  return { ok: true, ...result }
}

// ── Native Meta leadgen webhook ─────────────────────────────────────────────────

function verifySignature(rawBody: string, header: string | null, appSecret: string): boolean {
  if (!header?.startsWith('sha256=')) return false
  const expected = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')
  const provided = header.slice('sha256='.length)
  if (expected.length !== provided.length) return false
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(provided))
}

// Flat deliveries come from relay tools that each authenticate their own way, so any of
// these is accepted as long as it's built from the tenant's Meta Lead Ads Webhook Secret: a
// header carrying the secret itself (incl. "Bearer <secret>"), or a header carrying an
// HMAC-SHA256 of the raw body (hex or base64, optional "sha256="). Never in the URL or body —
// those end up in access logs and relay-tool histories (handover §11 no. 14: secrets only in a
// server-to-server header).
function isFlatRequestAuthorized(request: NextRequest, rawBody: string, expected: string): boolean {
  const eq = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))
  const hmac = crypto.createHmac('sha256', expected).update(rawBody).digest()
  const accepted = [expected, `Bearer ${expected}`, hmac.toString('hex'), hmac.toString('base64')]
  for (const [, value] of request.headers) {
    const v = value.trim().replace(/^sha256=/i, '')
    if (accepted.some(a => eq(v, a) || eq(v.toLowerCase(), a))) return true
  }
  return false
}

async function graphGet(path: string, token: string): Promise<Record<string, unknown> | null> {
  const res = await fetch(`https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION}/${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!res.ok) {
    console.error('[Meta leads webhook] Graph API', path, res.status, await res.text().catch(() => ''))
    return null
  }
  return res.json()
}

// Subscription handshake — Meta calls this once when the callback URL is saved.
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const resolved = await resolveTenantBySlugFull(params.get('tenant'))
  if (!resolved) return new NextResponse('Unknown tenant', { status: 400 })

  const expected = await getTenantSecret(resolved.tenant.id, 'metaLeadsWebhookSecret')
  if (params.get('hub.mode') === 'subscribe' && expected && params.get('hub.verify_token') === expected) {
    return new NextResponse(params.get('hub.challenge') ?? '', { status: 200 })
  }
  return new NextResponse('Forbidden', { status: 403 })
}

export async function POST(request: NextRequest) {
  const rawTenantSlug = request.nextUrl.searchParams.get('tenant')
  const rawBody = await request.text()

  let data: Record<string, unknown> = {}
  try {
    data = JSON.parse(rawBody)
  } catch {
    for (const [k, v] of new URLSearchParams(rawBody).entries()) data[k] = v
  }

  try {
    const resolved = await resolveTenantBySlugFull(rawTenantSlug)
    if (!resolved) {
      logWebhookFailure({ source: SOURCE, tenantSlug: rawTenantSlug, reason: 'unknown_tenant', rawPayload: toJsonSafe(data) })
      return NextResponse.json({ error: 'Unknown or inactive tenant' }, { status: 400 })
    }
    const { db, tenant } = resolved

    if (data.object === 'page' && Array.isArray(data.entry)) {
      // Native delivery: authenticated by Meta's signature, not ?secret=.
      const appSecret = await getTenantSecret(tenant.id, 'metaLeadsAppSecret')
      if (!appSecret || !verifySignature(rawBody, request.headers.get('x-hub-signature-256'), appSecret)) {
        logWebhookFailure({ source: SOURCE, tenantSlug: tenant.slug, reason: 'unauthorized', rawPayload: { body: rawBody.slice(0, 5000) } })
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      }
      // Messenger DMs arrive on the Page object's single callback URL too — hand them to
      // the DM inbox (see /api/webhooks/meta-messaging).
      if (hasMetaMessagingEvents(data as MetaMessagingBody)) {
        await handleMetaMessagingEvents(db, tenant.id, data as MetaMessagingBody)
      }
      // …and so do comments on the brands' posts / ads (`feed`) → Marketing › Comments
      if (hasFeedComments(data)) {
        await handleMetaFeedChanges(db, tenant.id, data).catch(error => {
          logWebhookFailure({ source: SOURCE, tenantSlug: tenant.slug, reason: 'exception', detail: `feed comments: ${String(error)}`, rawPayload: { body: rawBody.slice(0, 5000) } })
        })
      }
      const token = await getTenantSecret(tenant.id, 'metaLeadsPageToken')
      if (!token) {
        logWebhookFailure({ source: SOURCE, tenantSlug: tenant.slug, reason: 'exception', detail: 'Meta Lead Ads Page Access Token not set', rawPayload: { body: rawBody.slice(0, 5000) } })
        return NextResponse.json({ ok: true })
      }

      const changes = (data.entry as { changes?: { field?: string; value?: Record<string, unknown> }[] }[])
        .flatMap(e => e.changes ?? [])
        .filter(c => c.field === 'leadgen' && c.value?.leadgen_id)

      const formNames = new Map<string, string>()
      for (const change of changes) {
        const value = change.value!
        const leadgenId = str(value.leadgen_id)
        try {
          const graphLead = await graphGet(`${leadgenId}?fields=${GRAPH_LEAD_FIELDS}`, token)
          if (!graphLead) {
            logWebhookFailure({ source: SOURCE, tenantSlug: tenant.slug, reason: 'exception', detail: `Graph API fetch failed for lead ${leadgenId}`, rawPayload: toJsonSafe(value) })
            continue
          }
          const formId = str(graphLead.form_id) || str(value.form_id)
          if (formId && !formNames.has(formId)) {
            const form = await graphGet(`${formId}?fields=name`, token)
            formNames.set(formId, str(form?.name))
          }
          const lead = toMetaLead({ ...graphLead, form_name: formNames.get(formId) ?? '' })
          const result = await ingestLead(db, lead, tenant.slug, tenant.id)
          if (!result.ok) logWebhookFailure({ source: SOURCE, tenantSlug: tenant.slug, reason: result.reason, rawPayload: lead.raw })
        } catch (error) {
          logWebhookFailure({ source: SOURCE, tenantSlug: tenant.slug, reason: 'exception', detail: String(error), rawPayload: toJsonSafe(value) })
          console.error('[Meta leads webhook]', leadgenId, error)
        }
      }
      // Always 200 once authenticated — failures are logged above; a non-200 only makes
      // Meta retry the whole batch (and eventually disable the subscription).
      return NextResponse.json({ ok: true })
    }

    // Flat delivery (Zapier/Make/relay tool/CSV row) — see isFlatRequestAuthorized.
    const expected = await getTenantSecret(tenant.id, 'metaLeadsWebhookSecret')
    if (!expected || !isFlatRequestAuthorized(request, rawBody, expected)) {
      // Header names only (never values) — enough to see how a new sender authenticates.
      const headerNames = [...request.headers.keys()].join(', ')
      logWebhookFailure({ source: SOURCE, tenantSlug: tenant.slug, reason: 'unauthorized', detail: `headers: ${headerNames}`, rawPayload: toJsonSafe(data) })
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // A batch (array of rows, e.g. a whole CSV export) or a single row.
    const rows = Array.isArray(data) ? data as Record<string, unknown>[] : Array.isArray(data.leads) ? data.leads as Record<string, unknown>[] : [data]
    const results: (IngestResult & { id: string | null })[] = []
    for (const row of rows) {
      const lead = toMetaLead(row)
      const result = await ingestLead(db, lead, tenant.slug, tenant.id)
      if (!result.ok) logWebhookFailure({ source: SOURCE, tenantSlug: tenant.slug, reason: result.reason, rawPayload: lead.raw })
      results.push({ id: lead.leadgenId || null, ...result })
    }
    return NextResponse.json(rows.length === 1 ? results[0] : { ok: true, results }, { status: rows.length === 1 && !results[0].ok ? 400 : 200 })
  } catch (error) {
    logWebhookFailure({ source: SOURCE, tenantSlug: rawTenantSlug, reason: 'exception', detail: String(error), rawPayload: toJsonSafe(data) })
    console.error('[Meta leads webhook]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
