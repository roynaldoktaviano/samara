import { NextRequest, NextResponse } from 'next/server'
import { resolveTenantByLookup } from '@/lib/resolve-tenant'
import { SCANNER_UA } from '@/lib/lead-magnet-tracking'
import { EMAIL_MESSAGE_ID_RE } from '@/lib/email-open-tracking'

// Public, unauthenticated: the open pixel in an email sent from Chat › Email
// (src/lib/email-open-tracking.ts). Marks that EmailInboxMessage opened and always answers with a
// 1×1 GIF, so a mail app never shows a broken image.
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
// The message row is created just before sending; a fetch this soon is a mail server scanning on
// receipt, not the guest.
const MIN_AFTER_SEND_MS = 10_000

function pixel() {
  return new NextResponse(new Uint8Array(GIF), {
    headers: { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', Pragma: 'no-cache' },
  })
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!EMAIL_MESSAGE_ID_RE.test(id)) return pixel()
  if (SCANNER_UA.test(req.headers.get('user-agent') ?? '')) return pixel()
  try {
    const match = await resolveTenantByLookup(client =>
      client.emailInboxMessage.findUnique({ where: { id }, select: { id: true, direction: true, openCount: true, createdAt: true } })
    )
    const m = match?.record
    if (match && m && m.direction === 'OUT' && m.openCount !== null && Date.now() - m.createdAt.getTime() > MIN_AFTER_SEND_MS) {
      const now = new Date()
      await match.db.emailInboxMessage.update({ where: { id }, data: { openCount: { increment: 1 }, lastOpenedAt: now } })
      await match.db.emailInboxMessage.updateMany({ where: { id, openedAt: null }, data: { openedAt: now } })
    }
  } catch (e) {
    console.error('[email-inbox] open pixel failed', id, e)
  }
  return pixel()
}
