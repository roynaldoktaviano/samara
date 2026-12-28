import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import { withRetry } from '@/lib/db'
import type { Prisma } from '@prisma/client'
import { bookingDealName, leadDealName } from '@/lib/deal-name'
import { canAccessCustomer, isOwnGuestsOnly } from '@/lib/customer-access'
import { hasBookingAccess, stripPassport } from '@/lib/booking-access'
import { resolveCustomerLeadIds } from '@/lib/customer-lead-link'

// Booking-history rows carry the deal name (src/lib/deal-name.ts) and the Sales Pipeline lead the
// booking closed, so Guest ↔ Booking ↔ Lead read as one deal.
const BOOKING_HISTORY_INCLUDE = {
  yacht: { select: { name: true } },
  openTrip: { select: { title: true, destination: true } },
  destinationRef: { select: { name: true } },
  customer: { select: { id: true, name: true } },
  pipelineLeads: {
    orderBy: { createdAt: 'asc' as const },
    take: 1,
    select: { id: true, name: true, stage: true, owner: { select: { name: true } } },
  },
} satisfies Prisma.BookingInclude

function dealFields(b: Prisma.BookingGetPayload<{ include: typeof BOOKING_HISTORY_INCLUDE }>) {
  const lead = b.pipelineLeads[0]
  return {
    dealName: bookingDealName(b),
    currency: b.currency,
    bookerName: b.customer.name,
    pipelineLead: lead ? { id: lead.id, stage: lead.stage, ownerName: lead.owner?.name ?? null } : null,
  }
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  try {
    const { id } = await params
    const role = (session.user as { role?: string }).role
    if (!(await canAccessCustomer(db, role, session.user.id, id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    // withRetry: a serverless Postgres compute (Neon) that's been idle can take a moment to
    // wake up on the next query, transiently failing the first attempt — retry once instead
    // of surfacing that as a false "customer not found"/500 to the person viewing this page.
    const customer = await withRetry(db, () => db.customer.findUnique({
      where: { id },
      include: {
        owner: { select: { id: true, name: true } },
        bookings: {
          include: BOOKING_HISTORY_INCLUDE,
          orderBy: { startDate: 'desc' },
        },
        guestOf: {
          include: {
            booking: { include: BOOKING_HISTORY_INCLUDE },
            cabin: { select: { name: true } },
          },
          orderBy: { id: 'desc' },
        },
        waitingListItems: {
          include: {
            booking:  { select: { bookingCode: true, tripType: true, destination: true, yachtId: true } },
            yacht:    { select: { name: true } },
            openTrip: { select: { title: true, destination: true } },
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    }))

    if (!customer) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    // Merge bookings as lead + bookings as guest into unified trip history
    const asLead = customer.bookings.map(b => ({
      ...dealFields(b),
      id: b.id,
      bookingCode: b.bookingCode,
      tripType: b.tripType,
      startDate: b.startDate,
      endDate: b.endDate,
      destination: b.destination ?? '',
      status: b.status,
      totalPrice: b.totalPrice,
      yachtName: b.yacht?.name ?? '',
      tripTitle: b.openTrip?.title ?? '',
      isLead: true,
      cabin: '',
    }))

    const asGuest = customer.guestOf.map(g => ({
      ...dealFields(g.booking),
      id: g.booking.id,
      bookingCode: g.booking.bookingCode,
      tripType: g.booking.tripType,
      startDate: g.booking.startDate,
      endDate: g.booking.endDate,
      destination: g.booking.destination ?? '',
      status: g.booking.status,
      totalPrice: g.booking.totalPrice,
      yachtName: g.booking.yacht?.name ?? '',
      tripTitle: g.booking.openTrip?.title ?? '',
      isLead: g.isLead,
      cabin: g.cabin?.name ?? '',
    }))

    const asWaitingList = customer.waitingListItems.map(w => ({
      id: `wl-${w.id}`,
      bookingCode: w.booking?.bookingCode ?? `WL-${w.id.slice(-6).toUpperCase()}`,
      tripType: w.openTripId ? 'OPEN_TRIP' : (w.booking?.tripType ?? 'PRIVATE_CHARTER'),
      startDate: w.startDate,
      endDate: w.endDate,
      destination: w.openTrip?.destination ?? w.booking?.destination ?? '',
      status: w.status,
      totalPrice: 0,
      yachtName: w.yacht?.name ?? '',
      tripTitle: w.openTrip?.title ?? '',
      isLead: false,
      cabin: '',
      isWaitingList: true,
      wlStatus: w.status,
      dealName: null, currency: 'USD', pipelineLead: null,
    }))

    // Deduplicate (guest can appear in both as lead booking and guestOf)
    const seen = new Set<string>()
    const tripHistory = [...asLead, ...asGuest, ...asWaitingList]
      .filter(t => { if (seen.has(t.id)) return false; seen.add(t.id); return true })
      .sort((a, b) => new Date(b.startDate).getTime() - new Date(a.startDate).getTime())

    // Sales Pipeline leads for this guest: the ones their bookings closed, plus every lead linked to
    // this guest (Lead.customerId, src/lib/customer-lead-link.ts).
    const linkedLeadIds = await resolveCustomerLeadIds(db, id)
    const pipelineLeads = await db.lead.findMany({
      where: { OR: [
        { bookingId: { in: customer.bookings.map(b => b.id) } },
        { id: { in: linkedLeadIds } },
      ] },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true, name: true, stage: true, createdAt: true, tripType: true, productInterest: true,
        travelStartDate: true, travelEndDate: true, owner: { select: { name: true } }, destination: { select: { name: true } },
        booking: { select: { tripType: true, startDate: true, endDate: true, destination: true, yacht: { select: { name: true } }, destinationRef: { select: { name: true } }, openTrip: { select: { destination: true } }, customer: { select: { name: true } } } },
      },
    })
    // One row per Deal of this person (src/lib/deal-maker.ts), named from the deal + its lead / booking
    // in the one deal format (src/lib/deal-name.ts). Leads from before the Deal model fall back to the lead.
    const leadById = new Map(pipelineLeads.map(l => [l.id, l]))
    const deals = await db.deal.findMany({
      where: { deletedAt: null, OR: [{ customerId: id }, ...(pipelineLeads.length ? [{ leadId: { in: pipelineLeads.map(l => l.id) } }] : [])] },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: {
        id: true, leadId: true, stage: true, createdAt: true, tripType: true, productInterest: true, travelStartDate: true, travelEndDate: true, guestName: true, customName: true,
        owner: { select: { name: true } }, agent: { select: { id: true, name: true } },
        booking: { select: { tripType: true, startDate: true, endDate: true, destination: true, yacht: { select: { name: true } }, destinationRef: { select: { name: true } }, openTrip: { select: { destination: true } }, customer: { select: { name: true } } } },
      },
    })
    const dealLeadIds = new Set(deals.map(d => d.leadId).filter(Boolean))
    const leads = [
      ...deals.map(d => {
        const l = d.leadId ? leadById.get(d.leadId) : undefined
        return {
          id: d.id,
          dealName: leadDealName({
            name: l?.name ?? customer.name, customName: d.customName, guestName: d.guestName, tripType: d.tripType, productInterest: d.productInterest ?? l?.productInterest,
            travelStartDate: d.travelStartDate ?? l?.travelStartDate, travelEndDate: d.travelEndDate ?? l?.travelEndDate,
            destination: l?.destination ?? null, booking: d.booking,
          }),
          stage: d.stage, ownerName: d.owner?.name ?? null, createdAt: d.createdAt,
          // A real Deal (opens on the Sales Pipeline), not a pre-Deal lead row
          isDeal: true, guestName: d.guestName, agent: d.agent,
        }
      }),
      ...pipelineLeads.filter(l => !dealLeadIds.has(l.id))
        .map(l => ({ id: l.id, dealName: leadDealName(l), stage: l.stage, ownerName: l.owner?.name ?? null, createdAt: l.createdAt, isDeal: false })),
    ]

    // Guest passport (number, expiry, scan) is for booking roles only — src/lib/booking-access.ts.
    const body = { ...customer, tripHistory, pipelineLeads: leads }
    return NextResponse.json((await hasBookingAccess(session, db)) ? body : stripPassport(body))
  } catch (error) {
    console.error('Error fetching customer:', error)
    return NextResponse.json({ error: 'Failed to fetch customer' }, { status: 500 })
  }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if ((session?.user as { role?: string })?.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const db = await getDb(session)
  try {
    const { id } = await params
    const bookingCount = await db.booking.count({ where: { customerId: id } })
    if (bookingCount > 0) {
      return NextResponse.json(
        { error: `Cannot delete: ${bookingCount} booking(s) reference this customer` },
        { status: 409 }
      )
    }
    const existing = await db.customer.findUnique({ where: { id }, select: { name: true } })
    await db.customer.update({ where: { id }, data: { deletedAt: new Date() } })

    logActivity({
      userId:   session?.user?.id   ?? '',
      userName: session?.user?.name ?? session?.user?.email ?? 'Unknown',
      userRole: (session?.user as { role?: string })?.role ?? '',
      action: 'DELETE', entity: 'Customer', entityId: id,
      detail: `Hapus guest: ${existing?.name ?? id}`,
    }, db).catch(() => {})

    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error('Error deleting customer:', error)
    return NextResponse.json({ error: 'Failed to delete customer' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  try {
    const { id } = await params
    const role = (session.user as { role?: string }).role
    if (!(await canAccessCustomer(db, role, session.user.id, id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const body = await request.json()
    const {
      firstName, lastName, gender, email, phone,
      passport, dateOfBirth, address,
      dietaryRequirements, allergies, equipmentSizes, operationalNotes,
      nationality, passportExpiry, emergencyContact, drinkPreferences,
      medicalData, foodData, drinksData, divingData, surfingData,
      passportImage, ownerId,
    } = body

    const name = [firstName, lastName].filter(Boolean).join(' ') || body.name
    if (!name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })

    // Roles without booking access never see the passport fields (GET strips them), so whatever
    // their form sends back for them is blank, not a real edit. Leave them untouched instead of
    // wiping the guest's passport number, expiry and scan.
    const seesPassport = await hasBookingAccess(session, db)

    const parsedDob = dateOfBirth ? new Date(dateOfBirth) : null
    const isChild = parsedDob
      ? Math.floor((Date.now() - parsedDob.getTime()) / (365.25 * 24 * 60 * 60 * 1000)) < 12
      : undefined

    const customer = await db.customer.update({
      where: { id },
      data: {
        name, firstName, lastName, gender, email, phone,
        ...(seesPassport && { passport }),
        address, dietaryRequirements, allergies,
        equipmentSizes, operationalNotes,
        nationality, emergencyContact, drinkPreferences,
        dateOfBirth: parsedDob,
        ...(seesPassport && { passportExpiry: passportExpiry ? new Date(passportExpiry) : null }),
        ...(isChild !== undefined && { isChild }),
        ...(medicalData   !== undefined && { medicalData }),
        ...(foodData      !== undefined && { foodData }),
        ...(drinksData    !== undefined && { drinksData }),
        ...(divingData    !== undefined && { divingData }),
        ...(surfingData   !== undefined && { surfingData }),
        ...(seesPassport && passportImage !== undefined && { passportImage: passportImage || null }),
        // Only roles that see every guest may reassign the owner (SALES can't hand a guest over).
        ...(ownerId !== undefined && !isOwnGuestsOnly(role) && { ownerId: ownerId || null }),
      },
      include: { owner: { select: { id: true, name: true } } },
    })

    logActivity({
      userId:   session?.user?.id   ?? '',
      userName: session?.user?.name ?? session?.user?.email ?? 'Unknown',
      userRole: (session?.user as { role?: string })?.role ?? '',
      action: 'UPDATE', entity: 'Customer', entityId: id,
      detail: `Update guest: ${customer.name}`,
    }, db).catch(() => {})

    return NextResponse.json(seesPassport ? customer : stripPassport(customer))
  } catch (error) {
    console.error('Error updating customer:', error)
    return NextResponse.json({ error: 'Failed to update customer' }, { status: 500 })
  }
}
