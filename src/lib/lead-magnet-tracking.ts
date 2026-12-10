import crypto from 'crypto'

// Our own open + click tracking for lead-magnet emails (Roy, 10 Dec 2026): Resend's open pixel
// depends on the sender domain's setting (off on otiumyacht.com), so the email carries its own
// pixel (/api/public/lead-magnet/open/<id>) and every link goes through
// /api/public/lead-magnet/click/<id>?u=<url>&s=<sig>. The signature ties the url to the send, so
// the redirect can't be used to send people anywhere else (no open redirect).
// The View Document button is left alone: it already goes through the tracked PDF redirect.

export function appBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL || 'https://erp.samarayachting.com').replace(/\/$/, '')
}

function signingKey(): string {
  const key = process.env.NEXTAUTH_SECRET
  if (!key) throw new Error('NEXTAUTH_SECRET is not set')
  return key
}

export function signClick(sendId: string, url: string): string {
  return crypto.createHmac('sha256', signingKey()).update(`lead-magnet-click|${sendId}|${url}`).digest('base64url').slice(0, 32)
}

export function clickSignatureValid(sendId: string, url: string, sig: string): boolean {
  const expected = Buffer.from(signClick(sendId, url))
  const given = Buffer.from(sig)
  return expected.length === given.length && crypto.timingSafeEqual(expected, given)
}

export function trackedClickUrl(sendId: string, url: string): string {
  return `${appBaseUrl()}/api/public/lead-magnet/click/${sendId}?u=${encodeURIComponent(url)}&s=${signClick(sendId, url)}`
}

const decodeAttr = (v: string) => v.replace(/&amp;/g, '&').replace(/&#38;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
const encodeAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

/**
 * The sent HTML with every http(s) link wrapped in the click redirect (except `skip`, e.g. the
 * tracked PDF link) and the open pixel added at the end of the body.
 */
export function addEmailTracking(html: string, sendId: string, skip: string[] = []): string {
  const base = appBaseUrl()
  const wrapped = html.replace(/(<a\b[^>]*?\bhref\s*=\s*)(["'])(.*?)\2/gi, (all, pre: string, _q: string, raw: string) => {
    const url = decodeAttr(raw.trim())
    if (!/^https?:\/\//i.test(url) || url.startsWith(base) || skip.includes(url)) return all
    return `${pre}"${encodeAttr(trackedClickUrl(sendId, url))}"`
  })
  const pixel = `<img src="${base}/api/public/lead-magnet/open/${sendId}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;opacity:0" />`
  return /<\/body>/i.test(wrapped) ? wrapped.replace(/<\/body>/i, `${pixel}</body>`) : wrapped + pixel
}

// Mail security scanners prefetch links / images; a person's mail app doesn't say "bot".
export const SCANNER_UA = /bot|crawler|spider|preview|scanner|safelinks|proofpoint|mimecast|barracuda|urldefense|python-requests|curl|wget|headless/i
