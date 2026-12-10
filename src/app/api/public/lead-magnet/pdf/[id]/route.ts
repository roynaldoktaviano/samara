import { NextRequest, NextResponse } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { resolveTenantByLookup } from '@/lib/resolve-tenant'
import { isHttpUrl } from '@/lib/url-safety'

// Public, unauthenticated: the "View Document" button of a lead-magnet email (src/lib/lead-magnet.ts,
// leadMagnetPdfLink). Counts the download on that send, then redirects to the PDF. The id is a random
// UUID, so it can't be guessed. Not counted: HEAD requests and link scanners (mail security bots
// prefetch links), and staff signed in to the ERP (opening it from Chat › Email or the Sent log).
const BOT_UA = /bot|crawler|spider|preview|scanner|safelinks|proofpoint|mimecast|barracuda|urldefense|python-requests|curl|wget|headless/i

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const match = await resolveTenantByLookup(client =>
    client.leadMagnetSend.findUnique({ where: { id }, select: { id: true, pdfUrl: true, destinationRuleId: true } })
  )
  if (!match) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { record, db } = match

  // The PDF the email pointed at; the destination's current file if that one was never stored.
  let target = record.pdfUrl
  if (!target && record.destinationRuleId) {
    target = (await db.leadMagnetDestination.findUnique({ where: { id: record.destinationRuleId }, select: { pdfUrl: true } }))?.pdfUrl ?? null
  }
  if (!target || !isHttpUrl(target)) return NextResponse.json({ error: 'This document is no longer available' }, { status: 410 })

  const ua = req.headers.get('user-agent') ?? ''
  const staff = await getToken({ req, secret: process.env.NEXTAUTH_SECRET }).catch(() => null)
  if (!staff && ua && !BOT_UA.test(ua)) {
    const now = new Date()
    await db.leadMagnetSend.update({
      where: { id: record.id },
      data: { downloadCount: { increment: 1 }, lastDownloadedAt: now },
    }).catch(e => console.error('[lead-magnet] download count failed', id, e))
    await db.leadMagnetSend.updateMany({ where: { id: record.id, downloadedAt: null }, data: { downloadedAt: now } }).catch(() => {})
  }
  return NextResponse.redirect(target, 302)
}
