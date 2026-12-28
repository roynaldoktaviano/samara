import type { NextRequest } from 'next/server'

/**
 * The real client IP, for rate limits and logs.
 *
 * Production runs Cloudflare → Cloudways (Nginx/Apache) → Node. Cloudflare sets CF-Connecting-IP
 * to the address that actually connected to it and overwrites any value the client sent, so it
 * can't be forged through Cloudflare. X-Forwarded-For is different: Cloudflare keeps whatever
 * the client put there and only appends, so its FIRST value is attacker-controlled. Keying rate
 * limits on it let anyone reset their limit per request by sending a new X-Forwarded-For.
 *
 * Order: CF-Connecting-IP → X-Real-IP → first X-Forwarded-For hop (local dev / no proxy only).
 * This assumes the origin only takes traffic through Cloudflare; anyone able to reach the
 * server directly could still send their own CF-Connecting-IP.
 */
export function getClientIp(request: NextRequest | Request): string | null {
  const h = request.headers
  const cf = h.get('cf-connecting-ip')?.trim()
  if (cf) return cf
  const real = h.get('x-real-ip')?.trim()
  if (real) return real
  return h.get('x-forwarded-for')?.split(',')[0]?.trim() || null
}
