import type { Prisma, PrismaClient, WhatsappBrand } from '@prisma/client'
import { notifyNewLead } from '@/lib/lead-notify'
import { logActivity } from '@/lib/activity'
import { brandForInquiry } from '@/lib/whatsapp-lead'
import { clampTenantBrand, tenantDefaultBrand } from '@/lib/whatsapp-brands'
import { matchDestinationId, parseBudget } from '@/lib/form-trip-details'
import { contactLockKeys, enquirySummary, flushDealPushes, lockContact, runDealMaker, tripTypeFromText, type PushNotice } from '@/lib/deal-maker'
import { isDealMakerOn } from '@/lib/deal-maker-switch'
import { inferDealYacht } from '@/lib/deal-product-interest'
import { isHttpUrl } from '@/lib/url-safety'
import { countryFromIp, nationalityFromCountry, nationalityFromIso2 } from '@/lib/geo-country'
import { cleanValue, trackingFromPayload, withoutDeniedMetaCookies } from '@/lib/inquiry-tracking'
import { fillEmptyOnly, findContactByIdentity, isPlaceholderName, normalizeEmail, toE164 } from '@/lib/contact-identity'
import { finalizeInquiry } from '@/lib/contact-attribution'
import { claimVisitorPageViews } from '@/lib/page-view-attribution'
import { formKindOf, marketingConsentOf, type FormKind } from '@/lib/lead-tags'
import { parseSubscriberBrand, upsertSubscriber } from '@/lib/subscribers'
import { processLeadMagnet } from '@/lib/lead-magnet'
import { processSubscriberWelcome } from '@/lib/subscriber-welcome'
import { formAttribution } from '@/lib/form-attribution'
import { emitTenantEvent } from '@/lib/realtime-bus'

// One website enquiry form submission → Guest / Lead + Inquiry + deal (deal maker), shared by:
//  - the CF7 webhook (/api/webhooks/cf7) — the normal server-side copy the WordPress plugin sends
//    from Contact Form 7 / Elementor Pro forms, and
//  - the form-capture rescue (src/lib/form-capture.ts) — the browser's own copy of a submit the
//    website never accepted (reCAPTCHA / spam check / validation), so the lead is not lost now
//    that Freshsales no longer catches it for us.

export type WebsiteFormResult =
  | { ok: true; ownerType: 'customer' | 'lead'; ownerId: string; duplicate: boolean }
  | { ok: true; skipped: 'ignored_form'; formId: string }
  // Newsletter / lead-magnet sign-up → Marketing › Subscribers, not a lead (src/lib/lead-tags.ts)
  | { ok: true; skipped: 'newsletter' | 'lead_magnet'; formId: string; subscriberId: string | null }
  | { ok: false; reason: 'insufficient_contact_data' }

// First non-blank of the given keys. The site's JS sends the literal "undefined" for hidden
// inputs it never filled — treated as blank (see cleanValue).
export function pickField(data: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const val = cleanValue(data[key], 5000)
    if (val) return val
  }
  return ''
}

/**
 * The Inquiry attribution columns of one website form payload. First touch: every field from ONE
 * visit (marketing audit 2026-11-24): the plugin's first-visit capture (ft_* + ft_ts) when the
 * visitor has one (blank there = a direct first visit, not "use this visit's value"), else this
 * submission's own visit. last* = this submission's own touch (the bare utm_* / click-id fields).
 * Consent, Microsoft click id, Meta cookies, landing pages, referrer, IP, UA, session attributes
 * come from src/lib/inquiry-tracking.ts — no request-IP/UA fallback: the caller is the WordPress
 * server, the plugin forwards the visitor's as visitor_ip / user_agent. Shared by the enquiry
 * intake below and a lead-magnet request that later becomes a lead (src/lib/lead-magnet-lead.ts).
 */
export function formTouchColumns(data: Record<string, unknown>) {
  const ft = {
    source: pickField(data, 'ft_utm_source', 'ft-utm-source'), medium: pickField(data, 'ft_utm_medium', 'ft-utm-medium'),
    campaign: pickField(data, 'ft_utm_campaign', 'ft-utm-campaign'), term: pickField(data, 'ft_utm_term', 'ft-utm-term'),
    content: pickField(data, 'ft_utm_content', 'ft-utm-content'),
    gclid: pickField(data, 'ft_gclid'), gbraid: pickField(data, 'ft_gbraid'), wbraid: pickField(data, 'ft_wbraid'), fbclid: pickField(data, 'ft_fbclid'),
  }
  // Click IDs match a booking back to the ad click that produced it (offline conversion import):
  // gclid = Google Ads, gbraid/wbraid = its app / privacy-sandbox variants, fbclid = Meta.
  const cur = {
    source: pickField(data, 'utm_source', 'utm-source'), medium: pickField(data, 'utm_medium', 'utm-medium'),
    campaign: pickField(data, 'utm_campaign', 'utm-campaign'), term: pickField(data, 'utm_term', 'utm-term'),
    content: pickField(data, 'utm_content', 'utm-content'),
    gclid: pickField(data, 'gclid'), gbraid: pickField(data, 'gbraid'), wbraid: pickField(data, 'wbraid'), fbclid: pickField(data, 'fbclid'),
  }
  const tracking = trackingFromPayload(data)
  // The visitor has a first-visit capture (new plugin: always ft_ts; older: any ft_* value)
  const hasFt = !!(tracking.firstTouchAt || Object.values(ft).some(Boolean))
  const first = hasFt ? ft : cur
  return {
    tracking,
    columns: {
      utmSource: first.source || null, utmMedium: first.medium || null, utmCampaign: first.campaign || null,
      utmTerm: first.term || null, utmContent: first.content || null,
      gclid: first.gclid || null, gbraid: first.gbraid || null, wbraid: first.wbraid || null, fbclid: first.fbclid || null,
      lastSource: cur.source || null, lastMedium: cur.medium || null, lastCampaign: cur.campaign || null,
      lastTerm: cur.term || null, lastContent: cur.content || null,
      lastGclid: cur.gclid || null, lastGbraid: cur.gbraid || null, lastWbraid: cur.wbraid || null, lastFbclid: cur.fbclid || null,
      ...tracking,
    },
  }
}

function parseDate(raw: string): Date | null {
  if (!raw) return null
  const d = new Date(raw)
  return isNaN(d.getTime()) ? null : d
}

function parseInt10(raw: string): number | null {
  const n = parseInt(raw, 10)
  // Int columns are 32-bit — an ad id in a guest-count field would fail the whole enquiry.
  return isFinite(n) && Math.abs(n) <= 2_147_483_647 ? n : null
}

// Strips non-JSON-serializable values (e.g. a File from a multipart upload field)
// before storing the raw submission as an audit trail. Meta's _fbc/_fbp (any spelling) are left
// out on a consent denial in the EU/UK/CH or with no region, same as the columns (handover §2).
export function formPayloadToJsonSafe(data: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(data)) {
    if (typeof v === 'string') out[k] = v
  }
  return withoutDeniedMetaCookies(out)
}

/** The page the form was on, http(s) only. */
export function formPageUrl(data: Record<string, unknown>): string {
  const raw = pickField(data, 'page-url', 'page_url', 'form_page_url', 'url', 'form-url')
  return isHttpUrl(raw) ? raw : ''
}

/** Email / phone of a submission, normalised as everywhere else (src/lib/contact-identity.ts). */
export function formContact(data: Record<string, unknown>): { email: string; phoneE164: string | null; phone: string } {
  // Fallback: any field whose key says email (Elementor custom ids, e.g. Samara's newsletter "field_nl_en_email")
  const email = normalizeEmail(pickField(data, 'field_Email', 'email', 'your-email', 'Email', 'e-mail')
    || pickField(data, ...Object.keys(data).filter(k => /e-?mail/i.test(k) && /@/.test(String(data[k] ?? ''))))) ?? ''
  // phone_e164 = the number the Otium lead-magnet form (5514, "otium-lm-card") already normalised in
  // the browser; whatsapp = what the guest typed there.
  const rawPhone = pickField(data, 'phone_e164', 'field_PhoneWA', 'phone', 'phone-wa', 'phone_wa', 'your-phone', 'Phone', 'whatsapp', 'tel')
  const phoneE164 = toE164(rawPhone)
  return { email, phoneE164, phone: phoneE164 ?? rawPhone }
}

const DEFAULT_IGNORED_CF7_FORMS = 'samaraliveaboard.com:90693'

/** Forms that are never a lead (handover §2: newsletter 90693) — SystemSetting "cf7_ignored_form_ids". */
export async function isIgnoredForm(db: PrismaClient, data: Record<string, unknown>): Promise<string | null> {
  const formId = pickField(data, 'form_id', '_wpcf7')
  if (!formId) return null
  // Newsletter forms are no longer dropped: they become subscribers (Roy, 9 Dec 2026).
  if (await formKindOf(db, data) === 'NEWSLETTER') return null
  const formHost = (() => { try { return new URL(formPageUrl(data)).hostname.replace(/^www\./, '') } catch { return '' } })()
  const row = await db.systemSetting.findUnique({ where: { key: 'cf7_ignored_form_ids' } }).catch(() => null)
  const ignored = new Set((row?.textValue ?? DEFAULT_IGNORED_CF7_FORMS).toLowerCase().split(/[\s,]+/).filter(Boolean).map(e => e.replace(/^www\./, '')))
  return ignored.has(formId.toLowerCase()) || (formHost && ignored.has(`${formHost}:${formId}`.toLowerCase())) ? formId : null
}

export async function ingestWebsiteForm(
  db: PrismaClient,
  tenant: { id: string; slug: string },
  data: Record<string, unknown>,
  opts: {
    /** IP of the HTTP caller — only a fallback when the plugin sent no visitor_ip. */
    requestIp?: string | null
    /** Set when the website never accepted this submit and the ERP saves it from the browser copy. */
    rescued?: { clientStatus: string | null }
    /** The submit reached only Freshsales and is handed over from there (src/lib/freshsales-form-handoff.ts). */
    relay?: 'freshsales'
  } = {},
): Promise<WebsiteFormResult> {
  const ignoredFormId = await isIgnoredForm(db, data)
  if (ignoredFormId) return { ok: true, skipped: 'ignored_form', formId: ignoredFormId }
  // Form Lead / Lead Magnet / Newsletter (src/lib/lead-tags.ts)
  const kind: FormKind = await formKindOf(db, data)
  const consent = kind === 'NEWSLETTER' ? { given: true, text: 'Newsletter sign-up form' } : marketingConsentOf(data)

  // ── Extract fields ────────────────────────────────────────────────────────
  // 'field_*' aliases are the Samara "Request Quote" CF7 form's actual tag names; 'name' etc. are
  // what the plugin sends for Elementor Pro forms (phinisi.com) and other single-name forms.
  let firstName = pickField(data, 'field_FirstName', 'first-name', 'first_name', 'firstName', 'your-first-name')
  let lastName  = pickField(data, 'field_LastName',  'last-name',  'last_name',  'lastName',  'your-last-name')
  const singleName = pickField(data, 'your-name', 'full_name', 'full-name', 'fullname', 'name', 'field_Name')
  // Elementor custom ids ending in FirstName / LastName (Samara's newsletter "field_nl_en_FirstName")
  if (!firstName && !lastName && !singleName) {
    firstName = pickField(data, ...Object.keys(data).filter(k => /first_?name$/i.test(k)))
    lastName  = pickField(data, ...Object.keys(data).filter(k => /last_?name$/i.test(k)))
  }
  if (!firstName && !lastName && singleName) {
    const parts = singleName.split(/\s+/)
    firstName = parts[0]
    lastName = parts.slice(1).join(' ')
  }
  const { email, phoneE164, phone } = formContact(data)
  const numGuests = pickField(data, 'field_NumbGuests', 'number-of-guests', 'num-guests', 'number_of_guests', 'guests', 'guest-count')
  const checkIn   = pickField(data, 'field_CheckIn',  'check-in-date',  'checkin',  'check_in',  'start-date', 'check-in',  'date_start')
  const checkOut  = pickField(data, 'field_CheckOut', 'check-out-date', 'checkout', 'check_out', 'end-date',   'check-out', 'date_end')
  // Otium lead-magnet form (5514): no trip type field — it sends lead_type=lead_magnet +
  // lead_magnet=<itinerary>, so the enquiry says which itinerary the guest asked for.
  const leadMagnet = pickField(data, 'lead_magnet')
  const tripType  = pickField(data, 'field_TripType', 'trip-type',  'trip_type',  'tripType',  'trip')
    || (leadMagnet ? `Lead magnet – ${leadMagnet}` : pickField(data, 'lead_type'))
  // Answers some forms ask besides the message (Otium 5514: dates as typed, WhatsApp / newsletter
  // consent) — kept in the enquiry text so sales see them.
  const sideAnswers = ([['travel-dates', 'Travel dates'], ['consent-whatsapp', 'WhatsApp'], ['consent-updates', 'Updates']] as const)
    .map(([k, label]) => { const v = pickField(data, k); return v ? `${label}: ${v}` : '' }).filter(Boolean).join('\n')
  const formMessage = [pickField(data, 'field_Request',  'request',    'message',    'your-message', 'Request', 'Message'), sideAnswers].filter(Boolean).join('\n\n')
  // Only the guest's own words — rescued / Freshsales-relayed submits are marked in rawPayload, not here.
  const message = formMessage
  // Plugin 2026.12.22.1: required fields still empty when the guest pressed Submit (browser copy only)
  const missingFields = opts.rescued ? pickField(data, 'samara_missing_fields') : ''
  // Charter-form extras (handover §2 "Trip details"): src/lib/form-trip-details.ts
  const destinationText = pickField(data, 'field_Destination', 'destination')
  const nights          = pickField(data, 'nights')
  const durationText    = pickField(data, 'field_Duration', 'duration') || (/^\d+$/.test(nights) ? `${nights} nights` : nights)
  const budget          = parseBudget(pickField(data, 'field_Budget', 'budget'))
  // Attribution columns (first touch / this submission's touch / click ids / consent / landing…)
  const touch = formTouchColumns(data)
  const tracking = touch.tracking
  const url = formPageUrl(data)
  const website = (() => { try { return url ? new URL(url).hostname : '' } catch { return '' } })()
  // Anonymous visitor-id cookie set by the same client-side tracker that reports
  // page views to /api/webhooks/pageview — used below to retroactively attach this
  // visitor's browsing history to whichever Lead/Customer this submission resolves to.
  const visitorId = pickField(data, 'visitorId', 'visitor_id')
  // Best-effort country guess from the submitter's IP — only ever used to fill
  // in a Lead that doesn't have a nationality yet, never to overwrite one a
  // human entered (or, for a matched Customer, their passport-verified data).
  // (A free-text "Country" a form asks for — phinisi.com — goes into the message instead: Lead.nationality
  // holds a nationality from a fixed list, not whatever the guest typed.)
  // An ISO-2 country code the page itself sends (Otium 5514 "country": "US") is used like the IP guess.
  // A country name from a list (Freshsales hand-off "country_name": "United States") counts the same.
  const ipCountry = nationalityFromIso2(pickField(data, 'country')) || nationalityFromCountry(pickField(data, 'country_name')) || countryFromIp(pickField(data, 'visitor_ip') || opts.requestIp || '')

  if (kind === 'NEWSLETTER' || kind === 'LEAD_MAGNET') {
    return ingestSubscriber(db, tenant, data, kind, { email, firstName, name: [firstName, lastName].filter(Boolean).join(' '), url, website, tripType, leadMagnet })
  }
  if (!firstName && !email && !phone) return { ok: false, reason: 'insufficient_contact_data' }

  const fullName = [firstName, lastName].filter(Boolean).join(' ') || email || phone

  // ── Resolve owner: an existing Guest first, then an existing Lead, else a new Lead ──
  // Checking Guest first means someone who already converted and inquires again
  // attaches to their existing Customer instead of spawning a duplicate Lead.
  //
  // Resolution + inquiry insert run under a per-contact advisory lock: the same
  // submission can arrive twice within milliseconds (double-click, or the site firing
  // the webhook twice), and without the lock both requests miss each other's "find
  // existing" check and each create a Lead.
  // Same keys in every intake path (form, Meta, chats — src/lib/deal-maker.ts), sorted so two
  // requests locking the same pair can't deadlock. Held through the deal maker below too, so one
  // person's double submit / form + WhatsApp can't open two deals (parity B3).
  const lockKeys = contactLockKeys(email, phoneE164)
  // A hidden "brand" field on the form wins (optional; none of the live forms send one as of 23 Nov);
  // else the trip type / site decides: "Mischief (#SL)" (form 53463) → Mischief, while the
  // /yacht/otium/ form 52668 ("Private Charter (#SL)" / "Signature Voyage (#SL)") stays Samara with
  // yacht Otium, as in the handover (§2).
  const brandField = (pickField(data, 'brand', 'erp_brand', 'site_brand') || '').trim().toLowerCase()
  // Only the tenant's own brands: every Siloina-tenant enquiry is Siloina.
  const brand: WhatsappBrand = clampTenantBrand(tenant.slug,
    /siloina/.test(brandField) ? 'SILOINA' : /otium/.test(brandField) ? 'OTIUM' : /mischief/.test(brandField) ? 'MISCHIEF' : /samara/.test(brandField) ? 'SAMARA'
      : brandForInquiry(website, tripType, tenantDefaultBrand(tenant.slug)))

  const leadTag = 'FORM_LEAD'
  // Subscriber brand can be one the WhatsApp brands don't have (Flores Runaway)
  const subscriberBrand = parseSubscriberBrand(brandField) ?? parseSubscriberBrand(website) ?? brand

  // Set when this submission created a brand-new Lead → "New lead" notice after commit.
  let newLeadId: string | null = null
  // Before this submission's Inquiry exists — the page-view claim below looks for the browser's previous form.
  const submittedAt = new Date()
  const { ownerType, ownerId, duplicate, pushes } = await db.$transaction(async (tx) => {
    await lockContact(tx, lockKeys)
    newLeadId = null

    let ownerType: 'customer' | 'lead'
    let ownerId: string

    // Guest first, then Lead — normalised email, else exact E.164 (src/lib/contact-identity.ts).
    // "Never overwrite": the form only fills fields that are still empty; the name is only
    // replaced when the current one is a stand-in (an email / number / chat handle).
    const match = await findContactByIdentity(tx, { email, phoneE164 })
    // Destination + budget onto the Lead, only where still empty (never overwrite).
    const destinationId = await matchDestinationId(tx, destinationText)
    const tripExtras = { destinationId, ...(budget ?? {}) }
    const incoming = { firstName: firstName || null, lastName: lastName || null, email: email || null, phone: phone || null }

    if (match?.type === 'customer') {
      ownerType = 'customer'
      const cur = await tx.customer.findUniqueOrThrow({ where: { id: match.id }, select: { name: true, firstName: true, lastName: true, email: true, phone: true } })
      const fill = fillEmptyOnly(cur, incoming)
      if (Object.keys(fill).length) await tx.customer.update({ where: { id: match.id }, data: fill })
      ownerId = match.id
    } else if (match?.type === 'lead') {
      ownerType = 'lead'
      const cur = await tx.lead.findUniqueOrThrow({ where: { id: match.id }, select: { name: true, firstName: true, lastName: true, email: true, phone: true, nationality: true, destinationId: true, budgetMin: true, budgetMax: true, budgetCurrency: true } })
      // Budget fields move together: only when the lead has no budget at all.
      const budgetFill = cur.budgetMin == null && cur.budgetMax == null ? budget ?? {} : {}
      const fill = { ...fillEmptyOnly(cur, { ...incoming, nationality: ipCountry || null, destinationId }), ...budgetFill }
      const realName = [firstName, lastName].filter(Boolean).join(' ')
      const rename = realName && isPlaceholderName(cur.name, cur)
        ? { name: realName, firstName: firstName || null, lastName: lastName || null }
        : {}
      if (Object.keys(fill).length || Object.keys(rename).length) {
        await tx.lead.update({ where: { id: match.id }, data: { ...fill, ...rename } })
      }
      // First tag sticks (an existing lead keeps how it first came in). Marketing status: a ticked
      // updates box subscribes (upsertSubscriber below); without it an existing lead is left as it was.
      await tx.lead.updateMany({ where: { id: match.id, leadTag: null }, data: { leadTag } })
      ownerId = match.id
    } else {
      ownerType = 'lead'
      const created = await tx.lead.create({
        data: {
          name:        fullName,
          firstName:   firstName || null,
          lastName:    lastName  || null,
          email:       email     || null,
          phone:       phone     || null,
          nationality: ipCountry || null,
          ...tripExtras,
          leadTag,
          // A form lead never agreed to marketing mail unless it ticked the box (Roy, 9 Dec 2026)
          marketingStatus: consent.given ? 'SUBSCRIBED' : 'UNSUBSCRIBED',
          marketingStatusAt: new Date(),
        },
        select: { id: true },
      })
      ownerId = created.id
      newLeadId = created.id
    }

    // Ticked the updates / newsletter box → also a subscriber (source = this form's kind)
    if (consent.given && email) {
      await upsertSubscriber(tx, {
        email, name: fullName !== email ? fullName : null, brand: subscriberBrand,
        source: 'FORM', consentText: consent.text,
        website: website || null, pageUrl: url || null, formId: pickField(data, 'form_id', '_wpcf7') || null,
      })
    }

    // Same submission already recorded moments ago → don't store a second copy.
    const duplicate = await tx.inquiry.findFirst({
      where: {
        source: 'CF7',
        ...(ownerType === 'customer' ? { customerId: ownerId } : { leadId: ownerId }),
        message: message || null,
        url: url || null,
        createdAt: { gte: new Date(Date.now() - 2 * 60_000) },
      },
      select: { id: true },
    })
    if (duplicate) return { ownerType, ownerId, duplicate: true, pushes: [] as PushNotice[] }

    const inquiry = await tx.inquiry.create({
      select: { id: true },
      data: {
        source: 'CF7',
        ...(ownerType === 'customer' ? { customerId: ownerId } : { leadId: ownerId }),
        checkInDate:  parseDate(checkIn),
        checkOutDate: parseDate(checkOut),
        guestCount:   numGuests ? parseInt10(numGuests) : null,
        tripType:     tripType || null,
        message:      message  || null,
        website:      website || null,
        url:          url     || null,
        ...touch.columns,
        rawPayload:   formPayloadToJsonSafe(data),
      },
    })

    // Deal rules (parity B): open deal of this brand + trip type → note + 4h task for its owner;
    // else a new deal in New Enquiry owned by the contact owner / round-robin. Website brand
    // (B1): Otium / Mischief trip types and sites go to their own pipeline.
    const checkInDate = parseDate(checkIn), checkOutDate = parseDate(checkOut)
    const guests = numGuests ? parseInt10(numGuests) : null
    // Switched off by an admin (src/lib/deal-maker-switch.ts) → lead + enquiry only, no automatic deal.
    const dm = !(await isDealMakerOn(tx, 'WEBSITE_FORM')) ? { pushes: [] as PushNotice[] } : await runDealMaker(tx, {
      ...(ownerType === 'customer' ? { customerId: ownerId } : { leadId: ownerId }),
      brand,
      tripType: tripTypeFromText(tripType, brand),
      channel: 'WEBSITE_FORM',
      enquiry: true,
      inquiryId: inquiry.id,
      summary: enquirySummary({ tripType, guestCount: guests, checkIn: checkInDate, checkOut: checkOutDate, destination: destinationText, duration: durationText, budget, message }),
      travelStartDate: checkInDate, travelEndDate: checkOutDate, guestCount: guests,
      productInterest: inferDealYacht({ text: tripType, url: url || null, brand, tripType: tripTypeFromText(tripType, brand) }),
    })

    // Normalised UTMs, acquisition brand, standard trip type + the ad attribution of this person's
    // deals (incl. the one just made) — src/lib/contact-attribution.ts
    await finalizeInquiry(tx, inquiry.id, { brand })

    return { ownerType, ownerId, duplicate: false, pushes: dm.pushes }
  }, { timeout: 20000 })

  if (duplicate) return { ok: true, ownerType, ownerId, duplicate: true }
  // Asked for a lead-magnet PDF before with this email → that request (and its ad attribution)
  // joins the lead. Dynamic import: lead-magnet-lead reads this file's formTouchColumns.
  if (ownerType === 'lead') {
    void import('@/lib/lead-magnet-lead').then(m => m.attachSubscriberHistoryToLead(db, ownerId))
      .catch(e => console.error('[form intake] lead magnet link', e))
  }
  // Both at once: the deal maker's rows are committed, so its pushes (+ realtime ping) and the
  // "New lead" notice don't wait on each other's push round-trips.
  await Promise.all([
    flushDealPushes(db, pushes, { tenantId: tenant.id }),
    newLeadId ? notifyNewLead(db, newLeadId, { via: opts.rescued ? `Website form (saved by the ERP${missingFields ? ` — left empty: ${missingFields}` : ''})` : opts.relay === 'freshsales' ? 'Website form (via Freshsales)' : 'Website form', tenantId: tenant.id }) : null,
  ])

  logActivity({
    userId: '', userName: 'Website CF7', userRole: 'SYSTEM',
    action: 'CREATE', entity: ownerType === 'customer' ? 'Customer' : 'Lead', entityId: ownerId,
    detail: `Website inquiry${opts.rescued ? ` (saved from the browser${missingFields ? `, left empty: ${missingFields}` : ''})` : opts.relay === 'freshsales' ? ' (via Freshsales)' : ''}: ${fullName}${formMessage ? ` · ${formMessage}` : ''}`,
  }, db).catch(() => {})

  // Attach this visitor's page-view history (recorded via /api/webhooks/pageview) to the
  // Lead/Customer this submission just resolved to: unowned views, plus everything since this
  // browser's previous form — a shared device's latest submitter gets the pages browsed since the
  // last one (src/lib/page-view-attribution.ts). Ad landings among them → that person's deals.
  if (visitorId) {
    const owner = ownerType === 'customer' ? { customerId: ownerId } : { leadId: ownerId }
    claimVisitorPageViews(db, visitorId, owner, submittedAt)
      .catch(e => console.error('[form intake] claim page views', e))
  }

  return { ok: true, ownerType, ownerId, duplicate: false }
}

/**
 * Newsletter / lead-magnet sign-up → Marketing › Subscribers (src/lib/subscribers.ts). Not a lead:
 * no owner, deal, enquiry or notice (Roy, 9 Dec 2026). Brand: the form's hidden "brand" field, else
 * the site. Optional hidden "subscribe_date" (ISO) is honoured when it isn't in the future.
 * Newsletter = consent by signing up; lead magnet = consent only with the updates box ticked (else
 * kept, never mailed) — and its PDF email goes out as the brand (src/lib/lead-magnet.ts).
 */
async function ingestSubscriber(
  db: PrismaClient,
  tenant: { id: string; slug: string },
  data: Record<string, unknown>,
  kind: 'NEWSLETTER' | 'LEAD_MAGNET',
  p: { email: string; firstName: string; name: string; url: string; website: string; tripType: string; leadMagnet: string },
): Promise<WebsiteFormResult> {
  const formId = pickField(data, 'form_id', '_wpcf7')
  if (!p.email) return { ok: false, reason: 'insufficient_contact_data' }
  const brandField = pickField(data, 'brand', 'erp_brand', 'site_brand')
  // WhatsApp-style brand (picks the lead-magnet design) — same rule as an enquiry
  const waBrand: WhatsappBrand = clampTenantBrand(tenant.slug, (() => {
    const b = brandField.toLowerCase()
    return /siloina/.test(b) ? 'SILOINA' : /otium/.test(b) ? 'OTIUM' : /mischief/.test(b) ? 'MISCHIEF' : /samara/.test(b) ? 'SAMARA'
      : brandForInquiry(p.website, p.tripType, tenantDefaultBrand(tenant.slug))
  })())
  // Subscriber brand may be one the WhatsApp brands don't have (Flores Runaway)
  const brand = parseSubscriberBrand(brandField) ?? parseSubscriberBrand(p.website) ?? waBrand
  const rawDate = parseDate(pickField(data, 'subscribe_date', 'subscribed_at'))
  const subscribedAt = rawDate && rawDate.getTime() <= Date.now() ? rawDate : null
  const box = marketingConsentOf(data)
  const consent = kind === 'NEWSLETTER' || box.given
  const res = await upsertSubscriber(db, {
    email: p.email, name: p.name || null, brand, source: kind === 'NEWSLETTER' ? 'NEWSLETTER' : 'LEAD_MAGNET', subscribedAt,
    consent,
    consentText: box.text ?? (kind === 'NEWSLETTER' ? 'Newsletter sign-up form' : null),
    website: p.website || null, pageUrl: p.url || null, formId: formId || null,
    rawPayload: formPayloadToJsonSafe(data),
  })
  emitTenantEvent(tenant.id, 'leads')
  // A brand-new newsletter subscriber → the brand's welcome email (Marketing › Subscriber Template),
  // in the background like the PDF email. Repeat sign-ups don't get it again.
  if (kind === 'NEWSLETTER' && res?.created) {
    void processSubscriberWelcome(db, {
      tenantId: tenant.id, subscriberId: res.id, email: p.email, firstName: p.firstName || null, fullName: p.name || null, brand: waBrand,
    })
  }
  if (kind === 'LEAD_MAGNET') {
    // In the background: the website shouldn't wait on the mail server (long-running pm2 server).
    void processLeadMagnet(db, {
      tenantId: tenant.id, subscriberId: res?.id ?? null, email: p.email, firstName: p.firstName || null,
      fullName: p.name || p.email, brand: waBrand, pageUrl: p.url, leadMagnetValue: p.leadMagnet,
      tracking: (formAttribution(data) as unknown as Prisma.InputJsonValue) ?? null,
      rawPayload: formPayloadToJsonSafe(data),
    })
  }
  logActivity({
    userId: '', userName: 'Website CF7', userRole: 'SYSTEM',
    action: 'CREATE', entity: 'NewsletterSubscriber', entityId: res?.id ?? '',
    detail: `${kind === 'NEWSLETTER' ? 'Newsletter sign-up' : `Lead magnet${p.leadMagnet ? ` (${p.leadMagnet})` : ''}`}${res?.created === false ? ' (already a subscriber)' : ''}: ${p.email} · ${brand}`,
  }, db).catch(() => {})
  return { ok: true, skipped: kind === 'NEWSLETTER' ? 'newsletter' : 'lead_magnet', formId: formId || kind.toLowerCase(), subscriberId: res?.id ?? null }
}
