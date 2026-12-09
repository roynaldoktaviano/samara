import { NextRequest, NextResponse } from 'next/server'
import type { WhatsappBrand } from '@prisma/client'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'
import { tenantBrands } from '@/lib/whatsapp-brands'
import { destinationData } from '@/lib/lead-magnet-destination'

export async function POST(req: NextRequest) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const body = await req.json().catch(() => ({}))
  const brand = body.brand as WhatsappBrand
  if (!tenantBrands((session.user as { tenantSlug?: string }).tenantSlug).includes(brand)) return NextResponse.json({ error: 'Unknown brand' }, { status: 400 })
  const data = await destinationData(body, null)
  if (!data.name) return NextResponse.json({ error: 'Destination name is required' }, { status: 400 })
  if (!data.urlMatch) return NextResponse.json({ error: 'Page match is required (e.g. /komodo, or * for every other page)' }, { status: 400 })
  return NextResponse.json(await db.leadMagnetDestination.create({ data: { brand, ...data } }))
}
