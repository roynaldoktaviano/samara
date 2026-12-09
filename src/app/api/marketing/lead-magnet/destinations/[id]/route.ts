import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'
import { destinationData } from '@/lib/lead-magnet-destination'

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { id } = await params
  const cur = await db.leadMagnetDestination.findUnique({ where: { id } })
  if (!cur) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const body = await req.json().catch(() => ({}))
  const data = await destinationData(body, cur.pdfUrl)
  if (!data.name) return NextResponse.json({ error: 'Destination name is required' }, { status: 400 })
  if (!data.urlMatch) return NextResponse.json({ error: 'Page match is required' }, { status: 400 })
  return NextResponse.json(await db.leadMagnetDestination.update({ where: { id }, data }))
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { id } = await params
  await db.leadMagnetDestination.deleteMany({ where: { id } })
  return NextResponse.json({ ok: true })
}
