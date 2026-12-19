import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import type { WhatsappBrand } from '@prisma/client'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import { chatRole, roleMatches } from '@/lib/role-utils'
import { canAccessCustomer } from '@/lib/customer-access'
import { runDealMakerLocked } from '@/lib/deal-maker'
import { inferDealYacht } from '@/lib/deal-product-interest'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { WHATSAPP_BRANDS } from '@/lib/whatsapp-brands'

// "New deal" by hand for a Guest — the Contact page / Sales Pipeline, for a contact that has no lead
// (a contact with a lead goes through POST /api/leads/[id]/deal, same body). One person can hold
// several deals at once, so this always opens a new one (src/lib/deal-maker.ts forceNew).
// Body: { brand, trip: { tripType, productInterest?, travelStartDate?, travelEndDate?, guestCount?, guestName?, agentBooking? } }
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const role = chatRole((session.user as { role?: string }).role)
  if (!roleMatches(role, ['ADMIN', 'SALES'])) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const db = await getDb(session)
  try {
    const { id } = await params
    if (!(await canAccessCustomer(db, role, session.user.id, id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const guest = await db.customer.findFirst({ where: { id, deletedAt: null }, select: { id: true, name: true } })
    if (!guest) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const body = await request.json().catch(() => ({})) as {
      brand?: string
      trip?: { tripType?: string; productInterest?: string; travelStartDate?: string; travelEndDate?: string; guestCount?: string | number; guestName?: string; agentBooking?: boolean }
    }
    const brand: WhatsappBrand = (WHATSAPP_BRANDS as readonly string[]).includes(body.brand ?? '') ? body.brand as WhatsappBrand : 'SAMARA'
    const t = body.trip ?? {}
    if (t.tripType !== 'PRIVATE_CHARTER' && t.tripType !== 'OPEN_TRIP') return NextResponse.json({ error: 'Pick the trip type — Private Charter or Open Trip' }, { status: 400 })
    const day = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(v) : null)
    const start = day(t.travelStartDate), end = day(t.travelEndDate)
    if (start && end && end < start) return NextResponse.json({ error: 'Travel end date cannot be before the start date' }, { status: 400 })
    const pax = Number(t.guestCount)
    const guestName = typeof t.guestName === 'string' ? t.guestName.trim().slice(0, 200) || null : null
    const yacht = typeof t.productInterest === 'string' && t.productInterest.trim() ? t.productInterest.trim() : null

    const made = await runDealMakerLocked(db, {
      customerId: id,
      brand,
      tripType: t.tripType,
      channel: 'MANUAL',
      enquiry: false,
      forceNew: true,
      fallbackOwnerId: role === 'SALES' ? session.user.id : null,
      actingUserId: session.user.id,
      summary: guestName ? `Deal created for guest ${guestName}` : 'Deal created by hand',
      travelStartDate: start,
      travelEndDate: end,
      guestCount: Number.isInteger(pax) && pax > 0 ? pax : null,
      productInterest: yacht || inferDealYacht({ brand, tripType: t.tripType }),
      guestName,
      agentBooking: !!guestName && t.agentBooking === true,
      tenantId: session.user.tenantId,
    })

    logActivity({
      userId: session.user.id,
      userName: session.user.name ?? session.user.email ?? 'Unknown',
      userRole: role,
      action: 'CREATE', entity: 'Customer', entityId: id,
      detail: `New deal by hand (${guest.name}${guestName ? ` for guest ${guestName}` : ''})`,
    }, db).catch(() => {})
    emitTenantEvent(session.user.tenantId, 'chat')
    return NextResponse.json({ dealId: made.dealId, created: made.action === 'created' })
  } catch (error) {
    console.error('Error creating deal for guest:', error)
    return NextResponse.json({ error: 'Failed to create deal' }, { status: 500 })
  }
}
