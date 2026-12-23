import type { PrismaClient, Prisma } from '@prisma/client'
import { cleanValue } from '@/lib/inquiry-tracking'

// What a website form submission is (Roy, 9 Dec 2026):
//   FORM        — enquiry / quote form → Lead tagged FORM_LEAD + deal + "New lead" notice, as always.
//                 Marketing status UNSUBSCRIBED (they never agreed to marketing mail) unless the
//                 form's updates / newsletter box was ticked.
//   LEAD_MAGNET — asked for a PDF → like a newsletter: not a lead, no sales owner; a subscriber tagged
//                 Lead Magnet, and the PDF email goes out automatically as the brand (src/lib/lead-magnet.ts).
//   NEWSLETTER  — sign-up form → not a lead at all: Marketing › Subscribers (src/lib/subscribers.ts).
//
// A form says which it is with a hidden field `lead_type` (newsletter | lead_magnet | form); forms
// that can't be edited are listed by id in SystemSetting "newsletter_form_ids" / "lead_magnet_form_ids"
// (same "<id>" or "<site>:<id>" format as cf7_ignored_form_ids). The Otium card form already sends
// lead_type=lead_magnet + lead_magnet=<itinerary>.

export type FormKind = 'FORM' | 'LEAD_MAGNET' | 'NEWSLETTER'
// Lead.leadTag. Lead magnets are subscribers (NewsletterSubscriber.source LEAD_MAGNET), not leads.
export const LEAD_TAGS = ['FORM_LEAD'] as const
export type LeadTag = (typeof LEAD_TAGS)[number]
export const LEAD_TAG_LABEL: Record<LeadTag, string> = { FORM_LEAD: 'Form Lead' }

export const NEWSLETTER_FORM_IDS_KEY = 'newsletter_form_ids'
export const LEAD_MAGNET_FORM_IDS_KEY = 'lead_magnet_form_ids'
// The samaraliveaboard.com newsletter form (handover §2) — was ignored, now becomes a subscriber.
// Elementor sign-up forms (Roy, 10 Dec 2026 — Otium's were landing as leads): otiumyacht.com footer
// "Newsletter", samaraliveaboard.com "Newsletter" (#sl_newsletter_top), mischiefvoyage.com footer
// "Footer Form" ("For News & Promos": name + email only).
export const DEFAULT_NEWSLETTER_FORM_IDS = 'samaraliveaboard.com:90693, otiumyacht.com:elementor:83bce15, samaraliveaboard.com:elementor:9327016, mischiefvoyage.com:elementor:eaf0fab'
// An Elementor form's own name (the plugin sends it as form_name) that marks a sign-up form.
const NEWSLETTER_FORM_NAME_RE = /\b(newsletter|subscribe|subscription|sign[\s-]?up)\b/i

function field(data: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = cleanValue(data[k], 500)
    if (v) return v
  }
  return ''
}

function formHost(data: Record<string, unknown>): string {
  const raw = field(data, 'page-url', 'page_url', 'form_page_url', 'url', 'form-url')
  try { return new URL(raw).hostname.replace(/^www\./, '').toLowerCase() } catch { return '' }
}

/** Parses a "<id>, <site>:<id>" setting value. */
export function parseFormIdList(raw: string | null | undefined): string[] {
  return (raw ?? '').toLowerCase().split(/[\s,]+/).filter(Boolean).map(e => e.replace(/^www\./, ''))
}

/** True when this submission's form id (bare or "<site>:<id>") is in the setting's list. */
export async function formIdListed(db: PrismaClient | Prisma.TransactionClient, data: Record<string, unknown>, key: string, fallback = ''): Promise<boolean> {
  const formId = field(data, 'form_id', '_wpcf7').toLowerCase()
  if (!formId) return false
  const row = await db.systemSetting.findUnique({ where: { key } }).catch(() => null)
  const list = new Set(parseFormIdList(row?.textValue ?? fallback))
  const host = formHost(data)
  return list.has(formId) || (!!host && list.has(`${host}:${formId}`))
}

export async function formKindOf(db: PrismaClient | Prisma.TransactionClient, data: Record<string, unknown>): Promise<FormKind> {
  const type = field(data, 'lead_type', 'leadType', 'form_type', 'erp_lead_type').toLowerCase().replace(/[\s-]+/g, '_')
  if (/^(newsletter|subscribe|subscriber|subscription)$/.test(type)) return 'NEWSLETTER'
  if (type === 'lead_magnet' || type === 'leadmagnet') return 'LEAD_MAGNET'
  if (type === 'form' || type === 'form_lead' || type === 'enquiry' || type === 'inquiry') return 'FORM'
  if (await formIdListed(db, data, NEWSLETTER_FORM_IDS_KEY, DEFAULT_NEWSLETTER_FORM_IDS)) return 'NEWSLETTER'
  if (NEWSLETTER_FORM_NAME_RE.test(field(data, 'form_name', 'form-name'))) return 'NEWSLETTER'
  if (field(data, 'lead_magnet')) return 'LEAD_MAGNET'
  if (await formIdListed(db, data, LEAD_MAGNET_FORM_IDS_KEY)) return 'LEAD_MAGNET'
  return 'FORM'
}

// Checkbox / acceptance fields that mean "send me updates / the newsletter". Ad-consent fields
// (ad_consent, consent-whatsapp) are something else and never count.
// field_Newsletter: the "Send me occasional voyage updates…" box on the Samara / Mischief / Otium
// enquiry forms ("1" when ticked) — the same box was named field_Consent until 23 Dec 2026 (Roy:
// "dia ada di form dari awal"). mc4wp_checkbox: Mailchimp for WP's own box on older Mischief forms.
const MARKETING_CONSENT_KEYS = ['field_Newsletter', 'field_newsletter', 'field_Consent', 'mc4wp_checkbox', 'consent-updates', 'consent_updates', 'newsletter', 'newsletter-consent', 'newsletter_consent', 'subscribe', 'subscribe-newsletter', 'marketing-consent', 'marketing_consent', 'email-consent', 'email_consent', 'opt-in', 'optin', 'updates']
const NO_RE = /^(0|no|false|off|n|tidak|unchecked|-)$/i

/** The form's marketing opt-in: { given, text } — text is the box's value / label as sent. */
export function marketingConsentOf(data: Record<string, unknown>): { given: boolean; text: string | null } {
  for (const k of MARKETING_CONSENT_KEYS) {
    const v = cleanValue(data[k], 500)
    if (v && !NO_RE.test(v.trim())) return { given: true, text: `${k}: ${v}` }
  }
  return { given: false, text: null }
}
