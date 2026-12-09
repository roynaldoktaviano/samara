import { NextRequest, NextResponse } from 'next/server'
import type { WhatsappBrand } from '@prisma/client'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'
import { tenantBrands } from '@/lib/whatsapp-brands'

const str = (v: unknown, max = 2000) => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null

// Save one brand's email design (+ footer links / hero image) and switch it on / off.
export async function PUT(req: NextRequest) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const b = await req.json().catch(() => ({}))
  const brand = b.brand as WhatsappBrand
  if (!tenantBrands((session.user as { tenantSlug?: string }).tenantSlug).includes(brand)) return NextResponse.json({ error: 'Unknown brand' }, { status: 400 })
  const subject = str(b.subject, 300)
  const html = typeof b.html === 'string' ? b.html.slice(0, 500_000) : ''
  if (!subject) return NextResponse.json({ error: 'Subject is required' }, { status: 400 })
  if (!html.trim()) return NextResponse.json({ error: 'Email HTML is required' }, { status: 400 })
  for (const k of ['senderEmail', 'replyTo'] as const) {
    if (str(b[k]) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str(b[k])!)) return NextResponse.json({ error: `${k === 'senderEmail' ? 'Sender' : 'Reply-To'} email is not valid` }, { status: 400 })
  }
  const data = {
    enabled: !!b.enabled, subject, html,
    senderName: str(b.senderName, 200), senderTitle: str(b.senderTitle, 200), senderPhone: str(b.senderPhone, 100),
    senderEmail: str(b.senderEmail, 200)?.toLowerCase() ?? null, replyTo: str(b.replyTo, 200)?.toLowerCase() ?? null,
    heroImageUrl: str(b.heroImageUrl), websiteUrl: str(b.websiteUrl), instagramUrl: str(b.instagramUrl),
    whatsappUrl: str(b.whatsappUrl), companyAddress: str(b.companyAddress, 500), updatedById: session.user.id,
  }
  const saved = await db.leadMagnetTemplate.upsert({ where: { brand }, update: data, create: { brand, ...data } })
  return NextResponse.json(saved)
}
