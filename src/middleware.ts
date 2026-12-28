import { withAuth } from 'next-auth/middleware'
import { getToken } from 'next-auth/jwt'
import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'

// Hard lifetime of a BOT cookie session, measured from login (see token.loginAt in auth.ts).
const BOT_SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000
// Create-only endpoints a BOT may POST to (exact paths). Everything else under /api/bot stays
// GET-only, and no PUT/PATCH/DELETE is ever allowed — bots can add, never edit or delete.
const BOT_WRITE_PATHS = new Set(['/api/bot/talent-pool'])

// API routes gated behind a tenant feature flag — checked here so the flag can't be
// bypassed by calling the endpoint directly once the nav item is hidden client-side.
const FEATURE_GATED_API_PREFIXES = [
  { prefix: '/api/purchasing', feature: 'purchasing' },
  { prefix: '/api/finance/purchase-order-payments', feature: 'purchasing' },
  { prefix: '/api/finance/po-reimbursements', feature: 'purchasing' },
  { prefix: '/api/marketing/campaigns', feature: 'marketing' },
  { prefix: '/api/marketing/templates', feature: 'marketing' },
  { prefix: '/api/marketing/fonts', feature: 'marketing' },
]

const PUBLIC_PATHS = [
  '/login',
  '/api/public',
  '/api/webhooks',
  // /proto, /proto-2, /proto-3 (design blueprints, ~11k lines) used to be listed here. They now
  // need an ERP login like every other internal page.
  // Internal Request Order page — used by staff without an ERP login (crew, field staff, etc.)
  '/request-order',
  '/api/hr/request-orders',
  // Agent Portal — has its own per-agent password login, separate from staff NextAuth
  '/agent-portal',
  '/api/agent-portal',
  '/media-kit',
    // Per-yacht availability calendar (e.g. Mischief) — shared as a plain link with external
  // partners; its API (/api/public/yacht-calendar) only returns which dates are taken and
  // why (booked / crossing / docking / unavailable) — no customer, price, or trip details
  '/calendar/yacht',

  // Marketing Intelligence dashboard — static page on dummy data (public/marketing-dashboard),
  // open without login for now
  '/marketing-dashboard',
  // Sales presentation microsite — gated by its own shared password, not staff NextAuth
  '/sales-pro',
  '/api/sales-pro',
  // Guest-facing form — access controlled by its own per-guest token, not staff login
  '/guest-form',
  '/api/guest-form',
  '/api/booking-form',
  // Crew-facing receive confirmation — access controlled by its own per-shipment token, not staff login
  '/crew-receive',
  '/api/crew-receive',
  // Crew-facing PO goods-receipt confirmation — access controlled by its own per-PO token, not staff login
  '/po-receive',
  '/api/po-receive',
  // New-joiner Onboarding Form — access controlled by its own per-form token + PIN (see
  // src/lib/onboarding-access.ts), not staff login
  '/onboarding',
  '/api/onboarding',
  // Cashier — no ERP login; each vessel terminal is unlocked by its own PIN (cashier-access
  // cookie, see src/lib/cashier-access.ts), checked by every /api/cashier route itself
  '/cashier',
  '/api/cashier',
  // Email unsubscribe — reached from a link in a sent email, no staff login
  '/unsubscribe',
  '/api/marketing/unsubscribe',
  // Marketing automations tick — triggered by the self-hosted interval in
  // instrumentation-node.ts, authenticates via its own CRON_SECRET bearer token
  '/api/marketing/automations/tick',
  // Scheduled-campaign dispatcher — triggered by Vercel Cron, authenticates via its own bearer secret
  '/api/marketing/campaigns/dispatch',
  // Sales Pipeline 24h stagnant-lead reassignment — self-hosted interval in
  // instrumentation-node.ts, authenticates via its own CRON_SECRET bearer token
  '/api/leads/stagnant-check',
  // My Works weekly/monthly/yearly task spawner — self-hosted interval in
  // instrumentation-node.ts, authenticates via its own CRON_SECRET bearer token
  '/api/my-works/recurring-tick',
  // Google Ads booking sheet + go-live offline feed (parity D) — self-hosted interval in
  // instrumentation-node.ts, authenticate via their own CRON_SECRET bearer token
  '/api/marketing/google-ads-conversions/sync',
  '/api/marketing/offline-feed/sync',
  '/api/marketing/offline-sheets/sync',
  '/api/marketing/meta-capi/live',
  // Meta Ads stats pull — GET is cron-only (CRON_SECRET); POST checks the session itself
  '/api/marketing/meta-ads/sync',
  // Google Ads stats pull — same: GET is cron-only (CRON_SECRET); POST checks the session itself
  '/api/marketing/google-ads/sync',
  // PWA manifest + service worker — must be fetchable pre-login (browsers request these
  // to decide installability before the user necessarily has a session)
  '/manifest.webmanifest',
  '/sw.js',
]

function isPublic(pathname: string) {
  return PUBLIC_PATHS.some(p => pathname === p || pathname.startsWith(p + '/') || pathname.startsWith(p + '?'))
}

const authMiddleware = withAuth({
  pages: { signIn: '/login' },
})

function isAgentPortalPath(pathname: string) {
  return pathname === '/agent-portal' || pathname.startsWith('/agent-portal/')
    || pathname === '/api/agent-portal' || pathname.startsWith('/api/agent-portal/')
}

export default async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl

  // Agent Portal is split onto its own subdomain (AGENT_PORTAL_HOST, e.g. agent.samarayachting.com):
  //  - On that host, ONLY agent-portal routes are servable — the root path is rewritten to
  //    /agent-portal so agents get a clean URL, and everything else 404s (no ERP access here).
  //  - On every other host (the main ERP domain), agent-portal routes are blocked outright —
  //    agents must not be able to reach the portal via erp.samarayachting.com/agent-portal.
  // Prefer X-Forwarded-Host over Host: on this app's production reverse proxy chain (Cloudflare
  // → Cloudways' Apache/Nginx → Node), the Host header the app actually receives is rewritten to
  // the internal upstream address (e.g. "127.0.0.1:3000"), not the original public hostname —
  // only X-Forwarded-Host carries it. Some proxies append to it per hop ("a.com, a.com"), so take
  // just the first value. Falls back to Host: for local dev, where there's no proxy in front at all.
  const forwardedHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  const hostname = (forwardedHost || req.headers.get('host') || '').split(':')[0]
  const agentPortalHost = process.env.AGENT_PORTAL_HOST
  if (agentPortalHost && hostname === agentPortalHost) {
    if (isAgentPortalPath(pathname)) return NextResponse.next()
    // Anything else on this host (including /login, which is otherwise matcher-excluded
    // below so the ERP's own login page keeps working) always lands on the agent portal —
    // this domain has exactly one purpose.
    return NextResponse.rewrite(new URL('/agent-portal', req.url))
  }
  if (agentPortalHost && isAgentPortalPath(pathname)) {
    return new NextResponse('Not found', { status: 404 })
  }

  // Cashier is served on its own subdomain (CASHIER_HOST, e.g. cashier.samarayachting.com) with
  // one clean link per vessel: "/samara1" → terminal locked to Samara I. The bare root (and the
  // un-scoped /cashier picker) 404s here — terminals must use their own vessel link.
  // No ERP login here (PIN only) — only the cashier page + its API exist on this host.
  // Defaults to the production host so the subdomain works even if the env var is missing at build
  // time (middleware env is inlined at build, so a server-side .env edit alone doesn't take effect).
  const cashierHost = process.env.CASHIER_HOST || 'cashier.samarayachting.com'
  if (hostname === cashierHost) {
    if (pathname === '/api/cashier' || pathname.startsWith('/api/cashier/') || pathname.startsWith('/cashier/')) return NextResponse.next()
    // The terminal's offline service worker (public/cashier-sw.js) — must not be read as a vessel slug.
    if (pathname === '/cashier-sw.js') return NextResponse.next()
    const segs = pathname.split('/').filter(Boolean)
    if (segs.length !== 1 || pathname.startsWith('/api/') || segs[0] === 'cashier') return new NextResponse('Not found', { status: 404 })
    return NextResponse.rewrite(new URL(`/cashier/${segs[0]}`, req.url))
  }

  const gated = FEATURE_GATED_API_PREFIXES.find(g => pathname === g.prefix || pathname.startsWith(g.prefix + '/'))
  if (gated) {
    const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET })
    // No token: fall through to the normal auth flow below (401/redirect), not a feature error.
    if (token) {
      const isSuperAdmin = token.isSuperAdmin === true
      const features = (token.tenantFeatures as Record<string, boolean> | undefined) ?? {}
      if (!isSuperAdmin && !features[gated.feature]) {
        return NextResponse.json({ error: 'This feature is not enabled for your account' }, { status: 403 })
      }
    }
  }

  // ── Agent calendar: allow if token in URL OR cal-access cookie present ──
  if (pathname === '/agent/calendar' || pathname.startsWith('/agent/calendar/')) {
    const token  = req.nextUrl.searchParams.get('token')
    const cookie = req.cookies.get('cal-access')?.value
    if (token) {
      // Persist token to httpOnly cookie so future visits don't expose token in URL
      const res = NextResponse.next()
      res.cookies.set('cal-access', token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 60 * 60 * 24 * 30, // 30 days
        path: '/agent/calendar',
      })
      return res
    }
    if (cookie) return NextResponse.next()
    return NextResponse.rewrite(new URL('/agent/calendar/denied', req.url))
  }

  // ── BOT role: read-only, deny-by-default ──
  // A BOT session may only GET the curated read-only API under /api/bot (see
  // src/lib/bot-access.ts). Every page, every other API route, and every write method
  // (POST/PUT/PATCH/DELETE) is refused here, before any route handler runs — so the bot can
  // never post, approve or delete anything regardless of what individual routes allow.
  const isBotApiPath = pathname === '/api/bot' || pathname.startsWith('/api/bot/')
  // The only writes a BOT may make: create-only endpoints (no edit, no delete) listed here.
  const isBotWrite = req.method === 'POST' && BOT_WRITE_PATHS.has(pathname)
  // BOT API key (`Authorization: Bearer sbk_…`, see src/lib/bot-api-key.ts): no cookie session,
  // so it can't pass withAuth below — let it through to /api/bot/* reads only. The route handler
  // verifies the key and always treats it as the BOT role. Off /api/bot the header is ignored.
  if (isBotApiPath && /^Bearer\s+sbk_/i.test(req.headers.get('authorization') ?? '')) {
    if (req.method !== 'GET' && req.method !== 'HEAD' && !isBotWrite) {
      return NextResponse.json({ error: 'Bot API keys are read-only (except POST /api/bot/talent-pool)' }, { status: 403 })
    }
    return NextResponse.next()
  }

  const sessionToken = await getToken({ req, secret: process.env.NEXTAUTH_SECRET })
  if (sessionToken?.role === 'BOT') {
    const isRead = req.method === 'GET' || req.method === 'HEAD'
    if (!isBotApiPath || (!isRead && !isBotWrite)) {
      return NextResponse.json({ error: 'Bot accounts are read-only and limited to /api/bot' }, { status: 403 })
    }
    // BOT cookie sessions get a hard 12h lifetime from login instead of the normal 30-day
    // sliding window. Tokens without loginAt (issued before this rule, or a user switched to
    // BOT mid-session) count as expired, forcing a fresh login.
    if (!sessionToken.loginAt || Date.now() - sessionToken.loginAt > BOT_SESSION_MAX_AGE_MS) {
      return NextResponse.json({ error: 'Bot session expired — log in again' }, { status: 401 })
    }
  }

  if (isPublic(pathname)) return NextResponse.next()
  return (authMiddleware as any)(req, {} as any)
}

export const config = {
  // 'login' is intentionally NOT excluded here (unlike before) — it needs to reach the
  // middleware function so the agent-host rewrite above can intercept agent.*'s /login too.
  // isPublic() still lets it through untouched on every other host, so ERP behavior is unchanged.
  matcher: ['/((?!kalender|api/auth|api/public|_next/static|_next/image|favicon.ico|.*\\.webp|.*\\.png|.*\\.jpg|.*\\.svg).*)'],
}
