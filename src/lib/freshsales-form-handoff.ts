import type { PrismaClient } from '@prisma/client'
import { AGENT_PIPELINE, OLD_PIPELINE, normEmail, normPhone } from '@/lib/freshsales-erp-sync'
import { looksLikeTest } from '@/lib/deal-quality'
import { ingestWebsiteForm } from '@/lib/website-form-intake'
import { normalizeEmail, toE164 } from '@/lib/contact-identity'
import { iso2FromCountry } from '@/lib/geo-country'

// Freshsales → ERP form hand-off (Roy, 9 Dec 2026: "freshsales udah ga ada salesowner, jadi oper aja
// dari freshsales ke erp nanti salesownernya ditentukan erp").
//
// A website / landing-page form that reached Freshsales but not the ERP webhook (refused by CF7, a CF7
// form in an Elementor popup, an old plugin …) is replayed into the ERP's own form intake
// (src/lib/website-form-intake.ts) exactly as if the webhook had received it: Lead (or the existing
// Guest / Lead), an Inquiry with the form's answers and ad touch, and the ERP deal maker — which picks
// the owner by the ERP's rules (the contact's active owner, else Leads Distribution round-robin), opens
// or joins the deal, and notifies. Freshsales owners are ignored (it no longer assigns any).
//
// Two kinds of Freshsales event in the window:
//  - a NEW contact made by a form (Trip Type / Referer / Form Source filled), with or without a deal
//    (the Otium lead-magnet form makes no deal);
//  - a form-made DEAL (deal maker fields: cf_trip_type_form / cf_request_form / utm …) on a contact
//    that existed before — a returning person enquiring again.
// Skipped when the ERP already has an enquiry or deal for that person within ±60 min of the event
// (the webhook did get it, or the old create-only sync already copied it), for test names, and when
// already handed off (Inquiry.rawPayload.fs_event). Runs before the create-only reconcile, so that one
// then sees these people as known and leaves them alone.

type Json = Record<string, unknown>
type Log = (m: string) => void

const HOUR_MS = 60 * 60_000
const SAME_EVENT_MS = 60 * 60_000
// A deal created within this long after its contact belongs to that contact's first submit.
const NEW_CONTACT_DEAL_MS = 30 * 60_000
const TEST_EMAIL_RE = /^abots\+|@example\.|^test@/i
const CONTACT_FORM_KEYS = ['cf_trip_type', 'cf_referer_field', 'cf_form_source', 'cf_art_der_reise', 'cf_anfrage']
const DEAL_FORM_KEYS = ['cf_trip_type_form', 'cf_request_form', 'cf_lead_source_channel', 'cf_utm_source', 'cf_utm_medium', 'cf_utm_campaign', 'cf_gcl_id']

const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
const first = (...v: unknown[]) => v.map(s).find(Boolean) ?? ''
const has = (o: Json, keys: string[]) => keys.some(k => s(o[k]))
const http = (...v: unknown[]) => v.map(s).find(x => /^https?:\/\//i.test(x)) ?? ''
// Click ids from Freshsales are sometimes junk the page put there ("otium") — only real-looking ones.
const clickId = (v: unknown) => { const x = s(v); return x.length >= 12 && /\d/.test(x) ? x : '' }

const MISCHIEF_TRIP_RE = /^\d+\s*D\s*\d+\s*N\s*\//i

// Freshsales keeps the number as typed ("2133082624", "0413482434"); with the contact's country it
// becomes international, so the lead gets an E.164 phone like a webhook submit with a +code.
const CALLING_CODE: Record<string, string> = {
  US: '1', CA: '1', AU: '61', NZ: '64', GB: '44', IE: '353', DE: '49', AT: '43', CH: '41', FR: '33', IT: '39',
  ES: '34', PT: '351', NL: '31', BE: '32', LU: '352', DK: '45', SE: '46', NO: '47', FI: '358', PL: '48',
  CZ: '420', SG: '65', MY: '60', ID: '62', HK: '852', JP: '81', KR: '82', CN: '86', IN: '91', AE: '971',
  IL: '972', ZA: '27', BR: '55', MX: '52',
}
function withCountryCode(phone: string, country: string): string {
  if (!phone || /^\s*(\+|00)/.test(phone)) return phone
  const code = CALLING_CODE[iso2FromCountry(country) ?? '']
  if (!code) return phone
  let digits = phone.replace(/\D/g, '')
  if (digits.startsWith(code) && digits.length > (code === '1' ? 10 : 9)) return `+${digits}`
  if (code !== '1' && code !== '39') digits = digits.replace(/^0/, '') // trunk 0 (AU 04…, UK 07…); Italy keeps it
  if (code === '1' && digits.length !== 10) return phone
  return /^\d{6,13}$/.test(digits) ? `+${code}${digits}` : phone
}

// Only the keys read below — a free-text field in the note may itself hold ", " so nothing else is trusted.
const NOTE_KEYS = ['vx_url', 'ft_utm_campaign', 'utm_campaign', 'field_NumbGuests', 'field_CheckIn', 'field_CheckOut', 'field_Destination'] as const
function noteFields(note: unknown): Partial<Record<(typeof NOTE_KEYS)[number], string>> {
  const n = s(note)
  if (!n.startsWith('{')) return {}
  const out: Partial<Record<(typeof NOTE_KEYS)[number], string>> = {}
  for (const k of NOTE_KEYS) {
    const m = n.match(new RegExp(`(?:^\\{|, )${k}=([^,}]*)`))
    if (m?.[1]?.trim()) out[k] = m[1].trim()
  }
  return out
}
// Landing page without its query (the ad's utm / fbclid are kept in their own fields)
function pageOf(url: unknown): string {
  try { const u = new URL(s(url)); return `${u.origin}${u.pathname}` } catch { return '' }
}

/** The CF7-webhook-shaped payload of one Freshsales form submit: deal custom fields first, then the contact's. */
function formPayload(c: { id: string; name: string | null; email: string | null; phone: string | null; raw: unknown }, deal: { id: string; customFields: unknown } | null, eventKey: string): Json {
  const raw = (c.raw ?? {}) as Json
  const cf = (raw.custom_field ?? {}) as Json
  const dcf = (deal?.customFields ?? {}) as Json
  const tripType = first(dcf.cf_trip_type_form, cf.cf_trip_type, cf.cf_art_der_reise)
  // Freshsales' CF7 integration keeps the whole post as the contact's note ("{vx_url=…, ft_utm_campaign=…,
  // field_NumbGuests=1, …}") while the custom fields of a Mischief landing-page form hold only trip type +
  // ad set — without the note those came over as Samara with no page / campaign (Teresa Spence, 21 Dec 2026).
  const note = noteFields(raw.recent_note)
  const campaign = first(dcf.cf_utm_campaign, cf.cf_utm_campaign, note.ft_utm_campaign, note.utm_campaign)
  // cf_door_opener = the page the form sat on; cf_referer_field is often the page before it (google.com).
  const pageUrl = http(dcf.cf_landing_url, cf.cf_door_opener, cf.cf_referer_field, cf.cf_telefon_wa_lead_field, dcf.cf_website, pageOf(note.vx_url))
  // Brand when the trip type / page / campaign names it (Otium lead-magnet form: trip type "lead_magnet",
  // campaign "01.11 Otium Raja TOFU Campaign"); else the intake decides from the trip type and site.
  const brandText = [tripType, pageUrl, campaign, s(cf.cf_referer_field)].join(' ')
  // Mischief landing-page itineraries are named "6D5N / Central Raja Ampat" — no other site uses that shape.
  const brand = /siloina/i.test(brandText) ? 'siloina' : /otium/i.test(brandText) ? 'otium'
    : /mischief|#MC\b|\(MC\)/i.test(brandText) || MISCHIEF_TRIP_RE.test(tripType) ? 'mischief' : ''
  const nights = first(dcf.cf_number_of_nights, cf.cf_duration)
  return {
    'first-name': first(raw.first_name, cf.cf_vorname) || (!raw.last_name ? s(c.name) : ''),
    'last-name': first(raw.last_name, cf.cf_nachname),
    email: first(c.email, raw.email, cf.cf_e_mail_adresse),
    phone: withCountryCode(first(dcf.cf_phonewa_form, cf.cf_whatsapp_number, raw.mobile_number, c.phone, raw.work_number, cf.cf_mobile_number_backup, cf.cf_telefon_wa_lead_field && !/^https?:/i.test(s(cf.cf_telefon_wa_lead_field)) ? cf.cf_telefon_wa_lead_field : ''), s(raw.country)),
    country_name: s(raw.country),
    'trip-type': tripType,
    'check-in': first(dcf.cf_date_window_start, cf.cf_trip_date, note.field_CheckIn),
    'check-out': first(dcf.cf_date_window_end, cf.cf_check_out_date, note.field_CheckOut),
    // Only a real head count: Freshsales' form mapping sometimes fills these with Meta ad ids
    // (Chris Darby 22 Dec: cf_anzahl_der_gaste = utm_medium 120251800121260511).
    guests: first(...[dcf.cf_number_of_guestss, cf.cf_number_of_guests, cf.cf_anzahl_der_gaste, note.field_NumbGuests].filter(v => /^\s*\d{1,3}\b/.test(s(v)))),
    // Mischief LP "Destination" dropdown ("Tailor-Made Voyage / Raja Ampat") lives only in the note.
    destination: s(note.field_Destination),
    // Freshsales' older form mapping put click ids in cf_duration ("0AAAAADCOH…") — only real durations.
    duration: /^\d{1,2}$/.test(nights) ? `${nights} nights` : /\d+\s*(nights?|days?|D\s*\d+\s*N)/i.test(nights) && nights.length <= 40 ? nights : '',
    message: first(dcf.cf_request_form, cf.cf_details_and_special_requests, cf.cf_anfrage, cf.cf_comments),
    'page-url': pageUrl,
    brand,
    utm_source: first(dcf.cf_utm_source, cf.cf_utm_source, cf.cf_form_source),
    utm_medium: first(dcf.cf_utm_medium, cf.cf_utm_medium),
    utm_campaign: campaign,
    utm_term: first(dcf.cf_utm_term, cf.cf_utm_term),
    utm_content: first(dcf.cf_utm_content, cf.cf_utm_content),
    gclid: clickId(first(dcf.cf_gcl_id, cf.cf_gclid)),
    gbraid: clickId(first(dcf.cf_gbraid, cf.cf_gbraid)),
    wbraid: clickId(first(dcf.cf_wbraid, cf.cf_wbraid)),
    fbclid: clickId(cf.cf_fbclid),
    _fbp: first(dcf.cf_meta_fbp),
    user_agent: first(dcf.cf_browser_user_agent),
    ad_consent: first(cf.cf_ad_consent),
    consent_region: first(cf.cf_consent_region),
    // Hand-off bookkeeping (kept in Inquiry.rawPayload): idempotency key + where it came from.
    fs_event: eventKey,
    fs_contact_id: c.id,
    ...(deal ? { fs_deal_id: deal.id } : {}),
    erp_via: 'freshsales',
  }
}

/**
 * A Meta ad form in Freshsales often keeps only the ad set id (utm_term) — no campaign, no page. The same
 * ad set already brought webhook enquiries, so their campaign name and landing page fill the gaps.
 */
async function fillFromAdSet(db: PrismaClient, data: Json) {
  const term = s(data.utm_term)
  if (!/^\d{12,}$/.test(term) || (s(data.utm_campaign) && s(data['page-url']))) return
  // Hand-offs themselves are skipped in JS: a Prisma `NOT { path: ['erp_via'], equals }` filter also
  // drops every row without erp_via (SQL NULL), i.e. every webhook enquiry — so it never matched.
  const prev = (await db.inquiry.findMany({
    where: { utmTerm: term, utmCampaign: { not: null }, url: { not: null } },
    orderBy: { createdAt: 'desc' }, take: 20, select: { utmCampaign: true, url: true, rawPayload: true },
  })).find(i => (i.rawPayload as Json | null)?.erp_via !== 'freshsales')
  if (!prev) return
  if (!s(data.utm_campaign)) data.utm_campaign = prev.utmCampaign
  if (!s(data['page-url'])) { try { const u = new URL(prev.url!); data['page-url'] = `${u.origin}${u.pathname}` } catch { /* keep blank */ } }
}

/** Does the ERP already hold an enquiry / deal of this person around the event (the webhook got it)? */
async function erpHadIt(db: PrismaClient, email: string, phone: string, fsLeadId: string | null, at: Date): Promise<boolean> {
  const e = normEmail(email)
  const p164 = toE164(phone)
  // Freshsales often holds the number without its country code ("3055869889") — last 10 digits, as the sync matches.
  const p10 = normPhone(phone)
  const [leads, custs] = await Promise.all([
    db.$queryRawUnsafe<{ id: string }[]>(`
      SELECT id FROM "Lead"
       WHERE id = $1 OR ($2::text IS NOT NULL AND lower(email) = $2) OR ($3::text IS NOT NULL AND "phoneE164" = $3)
          OR ($4::text IS NOT NULL AND right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 10) = $4)`,
      fsLeadId ?? '', e, p164, p10),
    db.$queryRawUnsafe<{ id: string }[]>(`
      SELECT id FROM "Customer"
       WHERE "deletedAt" IS NULL AND (($1::text IS NOT NULL AND lower(email) = $1) OR ($2::text IS NOT NULL AND "phoneE164" = $2)
          OR ($3::text IS NOT NULL AND right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 10) = $3))`,
      e, p164, p10),
  ])
  const leadIds = leads.map(l => l.id), custIds = custs.map(c => c.id)
  if (!leadIds.length && !custIds.length) return false
  const from = new Date(+at - SAME_EVENT_MS), to = new Date(+at + SAME_EVENT_MS)
  const person = [...(leadIds.length ? [{ leadId: { in: leadIds } }] : []), ...(custIds.length ? [{ customerId: { in: custIds } }] : [])]
  const [inq, deal] = await Promise.all([
    db.inquiry.count({ where: { OR: person, createdAt: { gte: from, lte: to }, NOT: { source: 'freshsales' } } }),
    db.deal.count({ where: { OR: person, createdAt: { gte: from, lte: to } } }),
  ])
  return inq + deal > 0
}

export type HandoffResult = { handedOff: number; alreadyInErp: number; done: number; skipped: number; failed: number }

export async function handOffFreshsalesForms(
  db: PrismaClient,
  tenant: { id: string; slug: string },
  // contactIds: only these Freshsales contacts' events (a hand-picked catch-up).
  opts: { sinceMs?: number; apply?: boolean; log?: Log; contactIds?: string[] } = {},
): Promise<HandoffResult> {
  const log = opts.log ?? console.log
  const apply = opts.apply !== false
  const since = new Date(Date.now() - (opts.sinceMs ?? 24 * HOUR_MS))
  const r: HandoffResult = { handedOff: 0, alreadyInErp: 0, done: 0, skipped: 0, failed: 0 }

  const [pipelines, newContacts, newDeals] = await Promise.all([
    db.freshsalesLookup.findMany({ where: { kind: 'DEAL_PIPELINE' }, select: { fsId: true, name: true } }),
    db.freshsalesContact.findMany({ where: { isDeleted: false, fsCreatedAt: { gte: since } }, select: { id: true, name: true, email: true, phone: true, raw: true, fsCreatedAt: true, leadId: true } }),
    db.freshsalesDeal.findMany({ where: { isDeleted: false, fsCreatedAt: { gte: since } }, select: { id: true, name: true, customFields: true, contactFsIds: true, pipelineFsId: true, fsCreatedAt: true } }),
  ])
  const pipelineName = new Map(pipelines.map(p => [p.fsId, p.name]))
  const guestDeals = newDeals.filter(d => {
    const name = pipelineName.get(d.pipelineFsId ?? '') ?? ''
    return name !== AGENT_PIPELINE && !OLD_PIPELINE.test(name)
  })

  type Ev = { key: string; at: Date; contactId: string; deal: (typeof guestDeals)[number] | null }
  const events: Ev[] = []
  const newContactIds = new Set<string>()
  for (const c of newContacts) {
    const cf = (((c.raw ?? {}) as Json).custom_field ?? {}) as Json
    if (!has(cf, CONTACT_FORM_KEYS)) continue
    newContactIds.add(c.id)
    const deal = guestDeals.find(d => d.contactFsIds.includes(c.id) && Math.abs(+(d.fsCreatedAt ?? 0) - +c.fsCreatedAt!) <= NEW_CONTACT_DEAL_MS) ?? null
    events.push({ key: `contact:${c.id}`, at: c.fsCreatedAt!, contactId: c.id, deal })
  }
  for (const d of guestDeals) {
    const holder = d.contactFsIds[0]
    if (!holder || newContactIds.has(holder) || !has((d.customFields ?? {}) as Json, DEAL_FORM_KEYS)) continue
    events.push({ key: `deal:${d.id}`, at: d.fsCreatedAt!, contactId: holder, deal: d })
  }
  if (!events.length) return r

  const contacts = new Map((await db.freshsalesContact.findMany({ where: { id: { in: [...new Set(events.map(e => e.contactId))] } }, select: { id: true, name: true, email: true, phone: true, raw: true, leadId: true } })).map(c => [c.id, c]))
  const done = new Set((await db.$queryRawUnsafe<{ k: string }[]>(
    `SELECT "rawPayload"->>'fs_event' k FROM "Inquiry" WHERE "rawPayload"->>'fs_event' = ANY($1::text[])`, events.map(e => e.key))).map(x => x.k))

  // Manual catch-up for named Freshsales contacts only (scripts/freshsales-form-handoff.ts ids=…)
  const only = opts.contactIds?.length ? new Set(opts.contactIds) : null
  for (const ev of events.sort((a, b) => +a.at - +b.at)) {
    if (only && !only.has(ev.contactId)) continue
    if (done.has(ev.key)) { r.done++; continue }
    const c = contacts.get(ev.contactId)
    if (!c) { r.skipped++; continue }
    const data = formPayload(c, ev.deal, ev.key)
    const email = normalizeEmail(s(data.email)) ?? ''
    const phone = s(data.phone)
    const name = [s(data['first-name']), s(data['last-name'])].filter(Boolean).join(' ') || c.name
    if ((!email && !phone) || looksLikeTest(name, c.name, email) || TEST_EMAIL_RE.test(email)) { r.skipped++; continue }
    // phinisi.com (yacht build / buy / sell — not a charter enquiry, form source "pfform01") stays out
    // until it is decided where those leads go.
    const ccf = (((c.raw ?? {}) as Json).custom_field ?? {}) as Json
    if (/phinisi/i.test(s(ccf.cf_referer_field)) || /^pfform/i.test(s(ccf.cf_form_source))) { r.skipped++; continue }
    // A lead-magnet sign-up is a subscriber, not a sales lead (src/lib/freshsales-cutover.ts); the CF7
    // webhook already stores it as one. Handed off it would carry no lead_type and become a Lead + deal.
    if (/^lead[\s_-]?magnet/i.test(s(data['trip-type']))) { r.skipped++; continue }
    if (await erpHadIt(db, email, phone, c.leadId, ev.at)) { r.alreadyInErp++; continue }
    await fillFromAdSet(db, data)
    if (!apply) { r.handedOff++; log(`[fs-handoff] would hand off ${ev.key} ${name} <${email || phone}> ${s(data['trip-type'])}`); continue }
    try {
      const res = await ingestWebsiteForm(db, tenant, data, { relay: 'freshsales' })
      if (!res.ok || 'skipped' in res) { r.skipped++; continue }
      r.handedOff++
      // Link the Freshsales contact to the ERP lead it became (history panel, later syncs).
      if (res.ownerType === 'lead') {
        await db.lead.updateMany({ where: { id: res.ownerId, freshsalesContactId: null }, data: { freshsalesContactId: c.id } }).catch(() => {})
        await db.freshsalesContact.updateMany({ where: { id: c.id, leadId: null }, data: { leadId: res.ownerId } }).catch(() => {})
      } else {
        await db.freshsalesContact.updateMany({ where: { id: c.id, customerId: null }, data: { customerId: res.ownerId } }).catch(() => {})
      }
      log(`[fs-handoff] ${ev.key} ${name} → ${res.ownerType} ${res.ownerId}${res.duplicate ? ' (duplicate)' : ''}`)
    } catch (err) {
      r.failed++
      log(`[fs-handoff] ${ev.key} failed: ${String((err as Error)?.message ?? err).slice(0, 300)}`)
    }
  }
  if (r.handedOff || r.failed) log(`[fs-handoff] ${JSON.stringify(r)}`)
  return r
}
