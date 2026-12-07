import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import type { Prisma } from '@prisma/client'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { chatRole, roleMatches } from '@/lib/role-utils'
import { dealAccessScope } from '@/lib/deal-stage'
import { attachDealToBooking, DEAL_MATCH_DATE_DAYS } from '@/lib/deal-booking'
import { toE164 } from '@/lib/contact-identity'

const DAY = 24 * 60 * 60 * 1000

async function auth() {
  const session = await getServerSession(authOptions)
  const role = chatRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !roleMatches(role, ['ADMIN', 'SALES'])) return null
  return { session, role }
}

// "Link booking" on a Sales Pipeline deal. GET: bookings it may belong to — booked by the same
// agent / guest (by email / WhatsApp, not name) around the deal's date — plus a search (?q= code
// or guest name). POST { bookingId }: link it; the booking then drives the stage.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const a = await auth()
  if (!a) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { id } = await params
  const db = await getDb(a.session)
  const deal = await db.deal.findFirst({
    where: { id, deletedAt: null, ...dealAccessScope(a.role, a.session.user.id) },
    select: { tripType: true, travelStartDate: true, customerId: true, lead: { select: { email: true, phoneE164: true } }, customer: { select: { email: true, phoneE164: true } } },
  })
  if (!deal) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const emails = [deal.lead?.email, deal.customer?.email].map(e => e?.trim().toLowerCase()).filter((e): e is string => !!e)
  const phones = [deal.lead?.phoneE164, deal.customer?.phoneE164].filter((p): p is string => !!p)
  // Agents whose own / contact email or WhatsApp is the enquirer's
  const agentIds = new Set<string>()
  if (emails.length) {
    const ag = await db.agent.findMany({ where: { OR: [{ email: { in: emails, mode: 'insensitive' } }, { contacts: { some: { email: { in: emails, mode: 'insensitive' } } } }] }, select: { id: true } })
    ag.forEach(x => agentIds.add(x.id))
  }
  if (phones.length) {
    const ag = await db.agent.findMany({ where: { OR: [{ whatsapp: { not: null } }, { contacts: { some: { whatsapp: { not: null } } } }] }, select: { id: true, whatsapp: true, contacts: { select: { whatsapp: true } } } })
    for (const x of ag) if ([x.whatsapp, ...x.contacts.map(c => c.whatsapp)].some(w => { const e = toE164(w, { international: true }); return !!e && phones.includes(e) })) agentIds.add(x.id)
  }

  const who: Prisma.BookingWhereInput[] = []
  if (agentIds.size) who.push({ agentId: { in: [...agentIds] } })
  if (deal.customerId) who.push({ customerId: deal.customerId })
  if (emails.length) who.push({ customer: { email: { in: emails, mode: 'insensitive' } } })
  if (phones.length) who.push({ customer: { phoneE164: { in: phones } } })

  const search = req.nextUrl.searchParams.get('q')?.trim()
  const base: Prisma.BookingWhereInput = { status: { notIn: ['cancelled', 'on_hold'] }, isComplimentary: false }
  let where: Prisma.BookingWhereInput
  if (search) {
    where = { ...base, OR: [{ bookingCode: { contains: search, mode: 'insensitive' } }, { customer: { name: { contains: search, mode: 'insensitive' } } }] }
  } else if (who.length) {
    where = {
      ...base, OR: who,
      ...(deal.tripType && { tripType: deal.tripType }),
      ...(deal.travelStartDate
        ? { startDate: { gte: new Date(+deal.travelStartDate - DEAL_MATCH_DATE_DAYS * DAY), lte: new Date(+deal.travelStartDate + DEAL_MATCH_DATE_DAYS * DAY) } }
        : { createdAt: { gte: new Date(Date.now() - 60 * DAY) } }),
    }
  } else {
    return NextResponse.json({ bookings: [] })
  }

  const bookings = await db.booking.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 15,
    select: {
      id: true, bookingCode: true, status: true, tripType: true, startDate: true, guestCount: true, totalPrice: true,
      customer: { select: { name: true } }, agent: { select: { name: true } }, _count: { select: { deals: true } },
    },
  })
  return NextResponse.json({ bookings })
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const a = await auth()
  if (!a) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { id } = await params
  const { bookingId } = await req.json().catch(() => ({})) as { bookingId?: string }
  if (!bookingId) return NextResponse.json({ error: 'bookingId is required' }, { status: 400 })
  const db = await getDb(a.session)
  const deal = await db.deal.findFirst({ where: { id, deletedAt: null, ...dealAccessScope(a.role, a.session.user.id) }, select: { id: true } })
  if (!deal) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const r = await attachDealToBooking(db, id, bookingId, a.session.user.id)
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  const b = await db.booking.findUnique({ where: { id: bookingId }, select: { bookingCode: true } })
  logActivity({
    userId: a.session.user.id, userName: a.session.user.name ?? a.session.user.email ?? 'Unknown', userRole: a.role,
    action: 'UPDATE', entity: 'Deal', entityId: id, detail: `Deal linked to booking ${b?.bookingCode ?? bookingId}`,
  }, db).catch(() => {})
  emitTenantEvent(a.session.user.tenantId, 'chat')
  return NextResponse.json({ ok: true })
}
