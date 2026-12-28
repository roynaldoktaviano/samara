import { NextRequest, NextResponse } from 'next/server'
import { requireBookingEditor } from '@/lib/booking-access'
import crypto from 'crypto'

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  // Anyone holding this link sees every guest's passport, DOB, address and medical data, so only
  // booking editors may mint or disable it (see src/lib/booking-access.ts).
  const access = await requireBookingEditor()
  if ('error' in access) return access.error
  const { db } = access

  const { id } = await params
  const booking = await db.booking.findUnique({ where: { id } })
  if (!booking) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  // Master form links never expire: reuse the existing token (so copies already
  // sent to the guest keep working) and only mint one when there isn't one yet.
  // Staff can still kill a link via "Disable" (DELETE below).
  const reused = !!booking.masterFormToken
  const token  = booking.masterFormToken ?? crypto.randomBytes(32).toString('hex')

  if (!reused || booking.masterFormExpiresAt) {
    await db.booking.update({
      where: { id },
      data: { masterFormToken: token, masterFormExpiresAt: null },
    })
  }

  const fwdProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
  const fwdHost  = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  const baseUrl  = fwdProto && fwdHost
    ? `${fwdProto}://${fwdHost}`
    : (process.env.NEXTAUTH_URL ?? `${req.nextUrl.protocol}//${req.nextUrl.host}`)
  const link = `${baseUrl}/guest-form/booking/${token}`

  return NextResponse.json({ link, reused })
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  // Anyone holding this link sees every guest's passport, DOB, address and medical data, so only
  // booking editors may mint or disable it (see src/lib/booking-access.ts).
  const access = await requireBookingEditor()
  if ('error' in access) return access.error
  const { db } = access

  const { id } = await params
  const booking = await db.booking.findUnique({ where: { id } })
  if (!booking) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  await db.booking.update({
    where: { id },
    data: { masterFormToken: null, masterFormExpiresAt: null },
  })

  return NextResponse.json({ ok: true })
}
