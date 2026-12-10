import { cleanValue } from '@/lib/inquiry-tracking'

// Where a subscriber / lead-magnet request came from, read off the raw website form payload
// (same fields the enquiry intake stores on Inquiry — src/lib/website-form-intake.ts): this
// submission's own UTMs + click ids, the visitor's first touch (ft_*), landing pages, referrer,
// device. Subscribers aren't leads, so it isn't spread over columns: it's kept as one JSON
// (LeadMagnetSend.tracking) or worked out from NewsletterSubscriber.rawPayload when shown.

export interface TouchUtm {
  source: string | null
  medium: string | null
  campaign: string | null
  term: string | null
  content: string | null
}

export interface FormAttribution {
  /** This submission's own traffic source */
  current: TouchUtm & { gclid: string | null; gbraid: string | null; wbraid: string | null; fbclid: string | null; msclkid: string | null }
  /** The visitor's very first visit (the site's ft_* cookies) */
  firstTouch: (TouchUtm & { at: string | null; landingUrl: string | null; referrer: string | null; gclid: string | null; fbclid: string | null }) | null
  pageUrl: string | null
  landingUrl: string | null
  referrer: string | null
  country: string | null
  ipAddress: string | null
  userAgent: string | null
  adConsent: string | null
  /** The site's samara_vid cookie: ties the request to the visitor's page views (website journey).
   *  Missing on rows stored before 10 Dec 2026. */
  visitorId?: string | null
}

const pick = (data: Record<string, unknown>, ...keys: string[]): string | null => {
  for (const k of keys) {
    const v = cleanValue(data[k], 2000)
    if (v) return v
  }
  return null
}

/** utm_* off a URL's query string (the form page / landing URL often still carries them). */
function utmFromUrl(raw: string | null): Partial<Record<keyof TouchUtm, string>> {
  if (!raw) return {}
  try {
    const sp = new URL(raw).searchParams
    const out: Partial<Record<keyof TouchUtm, string>> = {}
    for (const k of ['source', 'medium', 'campaign', 'term', 'content'] as const) {
      const v = cleanValue(sp.get(`utm_${k}`), 500)
      if (v) out[k] = v
    }
    return out
  } catch {
    return {}
  }
}

const hasAny = (o: Record<string, unknown>) => Object.values(o).some(v => v != null && v !== '')

export function formAttribution(raw: unknown): FormAttribution | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const data = raw as Record<string, unknown>
  const pageUrl = pick(data, 'page-url', 'page_url', 'form_page_url', 'url', 'form-url')
  const landingUrl = pick(data, 'landing_url')
  const fromUrl = { ...utmFromUrl(landingUrl), ...utmFromUrl(pageUrl) }
  const current = {
    source: pick(data, 'utm_source', 'utm-source') ?? fromUrl.source ?? null,
    medium: pick(data, 'utm_medium', 'utm-medium') ?? fromUrl.medium ?? null,
    campaign: pick(data, 'utm_campaign', 'utm-campaign') ?? fromUrl.campaign ?? null,
    term: pick(data, 'utm_term', 'utm-term') ?? fromUrl.term ?? null,
    content: pick(data, 'utm_content', 'utm-content') ?? fromUrl.content ?? null,
    gclid: pick(data, 'gclid'),
    gbraid: pick(data, 'gbraid'),
    wbraid: pick(data, 'wbraid'),
    fbclid: pick(data, 'fbclid'),
    msclkid: pick(data, 'msclkid'),
  }
  const ftLanding = pick(data, 'ft_landing_url', 'first_landing_url')
  const ftFromUrl = utmFromUrl(ftLanding)
  const firstTouch = {
    source: pick(data, 'ft_utm_source', 'ft-utm-source') ?? ftFromUrl.source ?? null,
    medium: pick(data, 'ft_utm_medium', 'ft-utm-medium') ?? ftFromUrl.medium ?? null,
    campaign: pick(data, 'ft_utm_campaign', 'ft-utm-campaign') ?? ftFromUrl.campaign ?? null,
    term: pick(data, 'ft_utm_term', 'ft-utm-term') ?? ftFromUrl.term ?? null,
    content: pick(data, 'ft_utm_content', 'ft-utm-content') ?? ftFromUrl.content ?? null,
    at: firstTouchIso(pick(data, 'ft_ts', 'first_touch_at')),
    landingUrl: ftLanding,
    referrer: pick(data, 'ft_referrer'),
    gclid: pick(data, 'ft_gclid'),
    fbclid: pick(data, 'ft_fbclid'),
  }
  const out: FormAttribution = {
    current,
    firstTouch: hasAny(firstTouch) ? firstTouch : null,
    pageUrl,
    landingUrl,
    referrer: pick(data, 'referrer', 'http_referer'),
    country: pick(data, 'country'),
    ipAddress: pick(data, 'visitor_ip', 'ip', 'ip_address'),
    userAgent: pick(data, 'user_agent', 'visitor_user_agent', 'ua'),
    adConsent: pick(data, 'ad_consent'),
    visitorId: pick(data, 'visitorId', 'visitor_id'),
  }
  return out
}

function firstTouchIso(v: string | null): string | null {
  if (!v) return null
  const t = new Date(/^\d{10,13}$/.test(v) ? Number(v.length === 10 ? Number(v) * 1000 : v) : v)
  const ms = t.getTime()
  if (Number.isNaN(ms) || ms > Date.now() + 5 * 60_000 || ms < Date.UTC(2015, 0, 1)) return null
  return t.toISOString()
}

/** A stored LeadMagnetSend.tracking value back to the typed shape (null when missing / malformed). */
export function readFormAttribution(v: unknown): FormAttribution | null {
  if (!v || typeof v !== 'object' || Array.isArray(v) || !('current' in v)) return null
  return v as FormAttribution
}
