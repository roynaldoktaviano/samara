import { NextRequest, NextResponse } from 'next/server'
import { resolveTenantByLookup } from '@/lib/resolve-tenant'
import { isHttpUrl } from '@/lib/url-safety'
import { clickSignatureValid, SCANNER_UA } from '@/lib/lead-magnet-tracking'

// Public, unauthenticated: every link in a lead-magnet email (src/lib/lead-magnet-tracking.ts).
// Records the click on that send, then redirects to the link. Only urls signed for this send are
// followed, so it can't be used as an open redirect. Link scanners (mail security bots) and HEAD
// requests are redirected without being counted.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const url = req.nextUrl.searchParams.get('u') ?? ''
  const sig = req.nextUrl.searchParams.get('s') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(id) || !isHttpUrl(url) || !clickSignatureValid(id, url, sig)) {
    return NextResponse.json({ error: 'Invalid link' }, { status: 400 })
  }

  const ua = req.headers.get('user-agent') ?? ''
  if (ua && !SCANNER_UA.test(ua)) {
    try {
      const match = await resolveTenantByLookup(client =>
        client.leadMagnetSend.findUnique({ where: { id }, select: { id: true } })
      )
      if (match) {
        const now = new Date()
        const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || null
        await match.db.leadMagnetClick.create({ data: { sendId: id, url: url.slice(0, 2000), ipAddress: ip?.slice(0, 64) ?? null, userAgent: ua.slice(0, 1000) } })
        await match.db.leadMagnetSend.update({ where: { id }, data: { clickCount: { increment: 1 }, lastClickUrl: url.slice(0, 2000) } })
        await match.db.leadMagnetSend.updateMany({ where: { id, clickedAt: null }, data: { clickedAt: now } })
      }
    } catch (e) {
      console.error('[lead-magnet] click tracking failed', id, e)
    }
  }
  return NextResponse.redirect(url, 302)
}
