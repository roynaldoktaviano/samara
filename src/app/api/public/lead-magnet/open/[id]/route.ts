import { NextRequest, NextResponse } from 'next/server'
import { resolveTenantByLookup } from '@/lib/resolve-tenant'
import { SCANNER_UA } from '@/lib/lead-magnet-tracking'

// Public, unauthenticated: the open pixel at the bottom of a lead-magnet email
// (src/lib/lead-magnet-tracking.ts). Counts an open on that send and always answers with a 1×1 GIF,
// so a mail app never shows a broken image. Gmail fetches it through its image proxy when the
// email is opened; Apple Mail may fetch it on its own (Mail Privacy Protection) — a signal, not proof.
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
// The mail server's own fetch right after sending (some providers scan images on receipt)
const MIN_AFTER_SEND_MS = 5_000

function pixel() {
  return new NextResponse(new Uint8Array(GIF), {
    headers: { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', Pragma: 'no-cache' },
  })
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) return pixel()
  const ua = req.headers.get('user-agent') ?? ''
  if (SCANNER_UA.test(ua)) return pixel()
  try {
    const match = await resolveTenantByLookup(client =>
      client.leadMagnetSend.findUnique({ where: { id }, select: { id: true, sentAt: true } })
    )
    if (match && (!match.record.sentAt || Date.now() - match.record.sentAt.getTime() > MIN_AFTER_SEND_MS)) {
      const now = new Date()
      await match.db.leadMagnetSend.update({ where: { id }, data: { openCount: { increment: 1 } } })
      await match.db.leadMagnetSend.updateMany({ where: { id, openedAt: null }, data: { openedAt: now } })
    }
  } catch (e) {
    console.error('[lead-magnet] open pixel failed', id, e)
  }
  return pixel()
}
