import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import { processExpiredHoldsAndPromote } from '@/lib/waiting-list'
import { scheduleTripSheetSync } from '@/lib/google-sheets'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { roleMatches } from '@/lib/role-utils'
import { canManageCollaboration, normalizeBudgetCurrency, parseBudgetItems, type BudgetItemInput } from '@/lib/collaboration-budget'
import { parseContractUrls } from '@/lib/collaboration-contracts-server'
import { resolveClawbackRatePerNight } from '@/lib/agent-clawback'
import { renumberTripYear } from '@/lib/openTripNumbering'
import { linkBookingDeals, linkBookingDealAfterCreate } from '@/lib/deal-booking'
import { CONVERSATION_STAGES } from '@/lib/lead-pipeline'
import type { Prisma } from '@prisma/client'

/* ── helpers ─────────────────────────────────────────────────────────── */

/** Compute payment status from amounts (never overrides 'completed' or 'cancelled'). */
function paymentStatus(depositPaid: number, totalPrice: number): 'pending' | 'partially_paid' | 'fully_paid' {
  if (depositPaid <= 0)          return 'pending'
  if (depositPaid >= totalPrice) return 'fully_paid'
  return 'partially_paid'
}

/** Map yacht name to booking code initial. */
function yachtInitial(name: string | null | undefined): string {
  if (!name) return 'UNK'
  const n = name.trim()
  if (/samara\s*ii/i.test(n))  return 'SL2'
  if (/samara\s*i\b/i.test(n)) return 'SL1'
  if (/mischief/i.test(n))     return 'MC'
  if (/otium/i.test(n))        return 'OT'
  return n.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase()
}

/* ── GET ─────────────────────────────────────────────────────────────── */
export async function GET(request: NextRequest) {
  const session  = await getServerSession(authOptions)
  const userRole = (session?.user as { role?: string })?.role ?? ''
  const userId   = session?.user?.id ?? ''
  const db = await getDb(session)
  try {

    const { searchParams } = new URL(request.url)
    const status      = searchParams.get('status')
    const yachtId     = searchParams.get('yachtId')
    const customerId  = searchParams.get('customerId')
    const source      = searchParams.get('source')
    const tripType    = searchParams.get('tripType')
    const openTripId  = searchParams.get('openTripId')
    const view        = searchParams.get('view')  // 'calendar' = show all + isOwnBooking flag

    // Background: auto-cancel pending bookings past deposit deadline & expired holds.
    // A booking Finance has already generated an invoice for is never auto-cancelled — it just
    // shows DP overdue (red date) and Sales gets a DEPOSIT_OVERDUE reminder (notifications/
    // reminders); cancelling it is Sales' call.
    const todayStart = new Date()
    todayStart.setHours(0, 0, 0, 0)
    ;(async () => {
      const autoCancelWhere: Prisma.BookingWhereInput = {
        status: 'pending',
        depositDueDate: { lt: todayStart },
        payments: { none: { invoiceGeneratedAt: { not: null }, status: { notIn: ['cancelled', 'rejected'] } } },
      }
      const overdue = await db.booking.findMany({
        where: { ...autoCancelWhere, tripType: 'PRIVATE_CHARTER' },
        select: { yachtId: true, endDate: true },
      })
      await db.booking.updateMany({
        where: autoCancelWhere,
        data: { status: 'cancelled' },
      })
      const pairs = new Set(overdue.filter(b => b.yachtId).map(b => `${b.yachtId}|${b.endDate.getFullYear()}`))
      for (const key of pairs) {
        const [yachtId, year] = key.split('|')
        await renumberTripYear(db, yachtId, Number(year))
      }
      await processExpiredHoldsAndPromote(db)
    })().catch(e => console.error('[bookings] background housekeeping failed:', e))

    const where: Record<string, unknown> = {}
    if (status)     where.status     = status
    if (yachtId)    where.yachtId    = yachtId
    if (customerId) where.customerId = customerId
    if (source)     where.source     = source
    if (tripType)   where.tripType   = tripType
    if (openTripId) where.openTripId = openTripId

    // SALES: kalender tampilkan semua booking tapi dengan flag isOwnBooking.
    // Untuk request lain (list, detail), tetap filter ke booking sendiri saja.
    const isCalendarView = view === 'calendar'
    if (roleMatches(userRole, ['SALES']) && userId && !isCalendarView) {
      where.salespersonId = userId
    }

    const bookings = await db.booking.findMany({
      where,
      select: {
        id: true, bookingCode: true, source: true, tripType: true, tripNumber: true,
        startDate: true, endDate: true, status: true,
        totalPrice: true, depositPaid: true, discount: true, discountType: true, discountValue: true, showDiscountOnInvoice: true, vatType: true, vatValue: true, vatOnServices: true, basePriceOverride: true,
        depositDueDate: true, finalDueDate: true, holdUntil: true,
        guestCount: true, destination: true, destinationId: true, notes: true, salesperson: true, salespersonId: true, cancelReason: true,
        refundStatus: true, refundDecision: true, refundReason: true, refundProof: true, refundConfirmedAt: true, refundConfirmedBy: true,
        currency: true, exchangeRate: true, createdAt: true, hasDiving: true, hasSurfing: true, hasPhotoPackage: true,
        useB2BCommission: true, isComplimentary: true, complimentaryReason: true,
        isCollaboration: true, budgetCurrency: true, collaborationContracts: true,
        budgetItems: { select: { id: true, name: true, amount: true }, orderBy: { sortOrder: 'asc' } },
        salespersonUser: { select: { name: true } },
        createdBy:       { select: { name: true } },
        yacht:     { select: { id: true, name: true, model: true, canDiving: true, canSurfing: true, capacity: true } },
        customer:  { select: { id: true, name: true, email: true, phone: true } },
        agent:        { select: { id: true, name: true, commissionOpenTrip: true, commissionPrivateCharter: true, commissionB2B: true } },
        agentContact: { select: { id: true, name: true, email: true, whatsapp: true } },
        openTrip:  { select: { id: true, title: true, destination: true } },
        guests: {
          select: {
            id: true, isLead: true, customerId: true,
            arrivalPickupTime: true, arrivalHotel: true, arrivalFlight: true,
            departurePickupTime: true, departureHotel: true, departureFlight: true,
            customer: { select: { name: true } },
            cabin:    { select: { id: true, name: true } },
          },
        },
        services: { select: { id: true, name: true, price: true, quantity: true } },
        clawbackEntries: { select: { id: true, amount: true, bookingId: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 500,
    })

    // For calendar view, SALES can see all bookings but non-owned ones are masked
    if (isCalendarView && roleMatches(userRole, ['SALES']) && userId) {
      const masked = bookings.map(b => {
        const isOwn = b.salespersonId === userId
        if (isOwn) return { ...b, isOwnBooking: true }
        // Non-owned: hide customer details, keep only schedule info
        return {
          id: b.id,
          bookingCode: null,
          source: b.source,
          tripType: b.tripType,
          startDate: b.startDate,
          endDate: b.endDate,
          status: b.status,
          isComplimentary: b.isComplimentary,
          isCollaboration: b.isCollaboration,
          totalPrice: null,
          depositPaid: null,
          discount: null,
          depositDueDate: null,
          finalDueDate: null,
          holdUntil: null,
          guestCount: b.guestCount,
          destination: null,
          destinationId: null,
          notes: null,
          salesperson: b.salesperson,
          salespersonUser: b.salespersonUser,
          currency: b.currency,
          exchangeRate: null,
          createdAt: b.createdAt,
          hasDiving: null,
          yacht: b.yacht,
          customer: null,
          agent: null,
          openTrip: b.openTrip,
          guests: [],
          services: [],
          isOwnBooking: false,
        }
      })
      return NextResponse.json(masked)
    }

    return NextResponse.json(bookings)
  } catch (error) {
    console.error('Error fetching bookings:', error)
    return NextResponse.json({ error: 'Failed to fetch bookings' }, { status: 500 })
  }
}

/* ── POST ────────────────────────────────────────────────────────────── */
export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const tripSheetId = await getTenantSecret((session.user as { tenantId?: string }).tenantId ?? '', 'tripSheetGoogleSheetId')
  try {
    const body = await request.json()
    const {
      tripType, source, agentId, agentContactId, useB2BCommission, yachtId, openTripId,
      dealId,              // Sales Pipeline deal picked in the wizard ('none' = don't link; empty = auto)
      startDate, endDate, destination, destinationId,
      totalPrice, depositPaid, discount, discountType, discountValue, vatType, vatValue, voucherCode,
      currency, exchangeRate,
      depositDueDate, finalDueDate,
      crewRequired, hasDiving, hasSurfing, hasPhotoPackage, notes,
      guests,              // Array<{ customerId, cabinId?, isLead }>
      services,            // Array<{ name, price }>
      confirmCloseOpenTrips, // boolean: user confirmed closing conflicting open trips
      isOnHold,            // boolean: save as on_hold status
      holdCustomerId,      // existing customer id (skips find/create)
      holdCabinId,         // cabin id for open trip on-hold
      holdGuest,           // { name, phone } for on-hold bookings (no prior customer needed)
      holdUntil,           // ISO datetime string: hold expiry deadline
      isComplimentary,     // boolean: free booking from Internal Event — no pricing/payment
      complimentaryReason,
      picId,               // complimentary only: Sales user who owns (is PIC of) the booking
      isCollaboration,     // boolean: Collaboration Book (Marketing) — complimentary + internal budget structure
      budgetCurrency,      // collaboration only: 'IDR' | 'USD'
      budgetItems,         // collaboration only: Array<{ name, amount }>
      collaborationContracts, // collaboration only: string[] R2 URLs (image/PDF, max 3)
    } = body

    // Collaboration Book = a complimentary booking raised by Marketing, carrying a budget structure.
    const collab = !!isCollaboration && !isOnHold
    // Complimentary bookings are created from the Internal Event menu, which is Admin-only.
    const comp = (!!isComplimentary || collab) && !isOnHold
    const sessionRole = (session.user as { role?: string }).role ?? ''
    let collabBudget: BudgetItemInput[] = []
    let collabContracts: string[] = []
    if (collab) {
      if (!canManageCollaboration(sessionRole)) {
        return NextResponse.json({ error: 'Only Marketing or Admin can create a collaboration book' }, { status: 403 })
      }
      if (!String(complimentaryReason ?? '').trim()) {
        return NextResponse.json({ error: 'Collaboration purpose is required' }, { status: 400 })
      }
      const parsed = parseBudgetItems(budgetItems)
      if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
      collabBudget = parsed.items
      const contracts = parseContractUrls(collaborationContracts)
      if ('error' in contracts) return NextResponse.json({ error: contracts.error }, { status: 400 })
      collabContracts = contracts.urls
    } else if (comp) {
      if (!roleMatches(sessionRole, ['ADMIN', 'SUPER_ADMIN'])) {
        return NextResponse.json({ error: 'Only Admin can create a complimentary booking' }, { status: 403 })
      }
      if (!String(complimentaryReason ?? '').trim()) {
        return NextResponse.json({ error: 'Complimentary reason is required' }, { status: 400 })
      }
    }
    // PIC of a complimentary booking must be a Sales user — the Admin stays recorded as creator.
    // A collaboration book is owned by the Marketing user who raised it (salesperson = creator).
    let pic: { id: string; name: string | null } | null = null
    if (comp && !collab) {
      const u = picId ? await db.user.findUnique({ where: { id: String(picId) }, select: { id: true, name: true, email: true, role: true } }) : null
      if (!u || !roleMatches(u.role, ['SALES'])) {
        return NextResponse.json({ error: 'Choose a Sales user as PIC' }, { status: 400 })
      }
      pic = { id: u.id, name: u.name ?? u.email }
    }

    if (isOnHold) {
      // On-hold: only need trip info + guest name (or existing customer id)
      if (!startDate || !endDate) {
        return NextResponse.json({ error: 'Missing trip dates' }, { status: 400 })
      }
      if (!holdCustomerId && !holdGuest?.name?.trim()) {
        return NextResponse.json({ error: 'Guest name is required for on-hold booking' }, { status: 400 })
      }
    } else if (!startDate || !endDate || !guests?.length) {
      const missing = [!startDate && 'startDate', !endDate && 'endDate', !guests?.length && 'guests'].filter(Boolean)
      console.error('POST /api/bookings 400 — missing:', missing, '| tripType:', tripType, '| openTripId:', openTripId)
      return NextResponse.json({ error: `Missing required fields: ${missing.join(', ')}` }, { status: 400 })
    }

    // Guests picked from Leads (not yet real Guests) get resolved to a Customer here —
    // reusing an existing Guest if this Lead's contact info already matches one, else
    // creating a new one now (the wizard's own quick-add flow already creates a Customer
    // immediately when staff types a brand-new guest, so this is consistent with existing
    // behavior, not a new risk). The Lead itself is only archived AFTER the booking below
    // is confirmed created (see convertedLeads / archival step near the end of this
    // handler) — a failed booking must never leave a Lead silently converted with no
    // booking behind it.
    const convertedLeads: { leadId: string; customerId: string }[] = []
    const resolvedGuests: { customerId: string | null; cabinId?: string; isLead?: boolean }[] = []
    if (!isOnHold) {
      for (const g of guests as { customerId?: string; leadId?: string; cabinId?: string; isLead?: boolean; isPlaceholder?: boolean }[]) {
        if (g.customerId) { resolvedGuests.push({ customerId: g.customerId, cabinId: g.cabinId, isLead: g.isLead }); continue }
        // A placeholder pax: cabin is reserved, name is not known yet — sales fills it in
        // later via PATCH /api/guests/[id]. Never eligible to be the booking's lead guest.
        if (g.isPlaceholder) { resolvedGuests.push({ customerId: null, cabinId: g.cabinId, isLead: false }); continue }
        if (!g.leadId) {
          return NextResponse.json({ error: 'Each guest needs either a customerId or a leadId' }, { status: 400 })
        }
        const crmLead = await db.lead.findUnique({ where: { id: g.leadId } })
        if (!crmLead || crmLead.deletedAt) {
          return NextResponse.json({ error: 'Selected lead is no longer available' }, { status: 400 })
        }

        let customer = crmLead.email
          ? await db.customer.findFirst({ where: { email: crmLead.email, deletedAt: null } })
          : null
        if (!customer && crmLead.phone) {
          customer = await db.customer.findFirst({ where: { phone: crmLead.phone, deletedAt: null } })
        }

        if (customer && crmLead.notes) {
          customer = await db.customer.update({
            where: { id: customer.id },
            data: { operationalNotes: customer.operationalNotes ? `${customer.operationalNotes}\n\n${crmLead.notes}` : crmLead.notes },
          })
        } else if (!customer) {
          customer = await db.customer.create({
            data: {
              name: crmLead.name, firstName: crmLead.firstName, lastName: crmLead.lastName,
              email: crmLead.email, phone: crmLead.phone, nationality: crmLead.nationality,
              operationalNotes: crmLead.notes || null,
            },
          })
        }

        convertedLeads.push({ leadId: crmLead.id, customerId: customer.id })
        resolvedGuests.push({ customerId: customer.id, cabinId: g.cabinId, isLead: g.isLead })
      }
    }

    // Fall back to the first *named* guest, never a placeholder — a placeholder has no
    // customerId to hang the booking's own customerId/lead off of.
    const lead  = isOnHold ? null : (resolvedGuests.find(g => g.isLead && g.customerId) ?? resolvedGuests.find(g => g.customerId))
    if (!isOnHold && !lead) {
      return NextResponse.json({ error: 'At least one named guest is required' }, { status: 400 })
    }
    const paid  = isFinite(parseFloat(depositPaid)) ? Math.max(0, parseFloat(depositPaid)) : 0
    const total = isFinite(parseFloat(totalPrice))  ? Math.max(0, parseFloat(totalPrice))  : 0

    // ── Conflict check: only for Private Charter ──
    // Open Trip bookings share the same yacht; capacity is managed by the open trip status (open/full/closed).
    if (yachtId && tripType === 'PRIVATE_CHARTER') {
      const start = new Date(startDate)
      const end   = new Date(endDate)

      // Check PC vs existing bookings (PC or OT) on same yacht
      const overlappingBooking = await db.booking.findFirst({
        where: {
          yachtId,
          status: { not: 'cancelled' },
          startDate: { lt: end },
          endDate:   { gt: start },
        },
        select: { bookingCode: true, startDate: true, endDate: true, tripType: true },
      })
      if (overlappingBooking) {
        return NextResponse.json(
          {
            error: 'Yacht is already booked on these dates',
            conflict: true,
            existing: overlappingBooking,
          },
          { status: 409 }
        )
      }

      // Check PC vs internal events (docking/crossing/overhaul, or any company-wide
      // event) on this yacht — a docked/crossing/overhauling yacht can't be booked.
      // Inclusive bounds: unlike a booking's checkout day, an event's endDate is a full
      // day it's unavailable, not a half-day handover.
      const conflictingEvent = await db.internalEvent.findFirst({
        where: {
          OR: [{ yachtId }, { yachtId: null }],
          startDate: { lte: end },
          endDate:   { gte: start },
        },
        select: { type: true, title: true, startDate: true, endDate: true },
      })
      if (conflictingEvent) {
        const typeLabel = { DOCKING: 'Docking', CROSSING: 'Crossing', OVERHAUL: 'Overhaul', COMPANY_NEED: 'Company Need' }[conflictingEvent.type] ?? conflictingEvent.type
        return NextResponse.json(
          {
            error: `Yacht is unavailable on these dates — ${typeLabel}: ${conflictingEvent.title}`,
            conflict: true,
          },
          { status: 409 }
        )
      }

      // Check PC vs open trips on same yacht
      if (tripType === 'PRIVATE_CHARTER') {
        const conflictingOpenTrips = await db.openTrip.findMany({
          where: {
            yachtId,
            status: { in: ['open', 'full'] },
            startDate: { lt: end },
            endDate:   { gt: start },
          },
          select: { id: true, title: true, startDate: true, endDate: true },
        })
        if (conflictingOpenTrips.length > 0 && !confirmCloseOpenTrips) {
          return NextResponse.json(
            { conflict: true, openTrips: conflictingOpenTrips },
            { status: 409 }
          )
        }
      }
    }

    // Resolve yacht name for booking code
    let yachtName: string | null = null
    if (yachtId) {
      const yacht = await db.yacht.findUnique({ where: { id: yachtId }, select: { name: true } })
      yachtName = yacht?.name ?? null
    } else if (openTripId) {
      const trip = await db.openTrip.findUnique({
        where: { id: openTripId },
        include: { yacht: { select: { name: true } } },
      })
      yachtName = trip?.yacht?.name ?? null
    }

    const yInit  = yachtInitial(yachtName)
    const tInit  = (tripType === 'OPEN_TRIP') ? 'ST' : 'PC'
    const prefix = `${yInit}-${tInit}-`

    const { nextVal } = await import('@/lib/counter')
    // Retry up to 5 times in case counter is behind existing codes
    const generateCode = async (): Promise<string> => {
      for (let i = 0; i < 5; i++) {
        const num  = await nextVal(`booking:${prefix}`, db)
        const code = `${prefix}${String(num).padStart(4, '0')}`
        const exists = await db.booking.findUnique({ where: { bookingCode: code }, select: { id: true } })
        if (!exists) return code
      }
      throw new Error('Failed to generate unique booking code after retries')
    }
    const bookingCode = await generateCode()

    // For on-hold: use provided customer id, or find/create by phone+name
    let leadCustomerId: string
    if (isOnHold) {
      if (holdCustomerId) {
        leadCustomerId = holdCustomerId
      } else {
        const existingCust = holdGuest.phone
          ? await db.customer.findFirst({ where: { phone: holdGuest.phone } })
          : null
        if (existingCust) {
          leadCustomerId = existingCust.id
        } else {
          const newCust = await db.customer.create({
            data: {
              name:  holdGuest.name.trim(),
              phone: holdGuest.phone?.trim() || null,
              email: holdGuest.email?.trim() || null,
            },
            select: { id: true },
          })
          leadCustomerId = newCust.id
        }
      }
    } else {
      // Guarded above: !isOnHold implies lead is non-null and named (has a customerId) here.
      leadCustomerId = lead!.customerId!
    }

    const booking = await db.booking.create({
      data: {
        bookingCode,
        customerId:    leadCustomerId,
        agentId:        comp ? null : (agentId        || null),
        agentContactId: comp ? null : (agentContactId || null),
        useB2BCommission: agentId && !comp ? !!useB2BCommission : false,
        openTripId:    openTripId || null,
        source:        comp ? 'DIRECT' : (source || 'DIRECT'),
        tripType:      tripType || 'PRIVATE_CHARTER',
        yachtId:       yachtId || null,
        startDate:     new Date(startDate),
        endDate:       new Date(endDate),
        destination:   destination || null,
        destinationId: destinationId || null,
        totalPrice:    isOnHold || comp ? 0 : total,
        depositPaid:   isOnHold || comp ? 0 : paid,
        discount:      comp ? 0 : (parseFloat(discount) || 0),
        discountType:  comp ? null : (discountType === 'PERCENT' ? 'PERCENT' : null),
        discountValue: comp ? 0 : (parseFloat(discountValue) || 0),
        vatType:       comp ? null : (vatType || null),
        vatValue:      comp ? 0 : (parseFloat(vatValue) || 0),
        vatOnServices: true, // new rule: % VAT on (base − discount) + services — src/lib/booking-vat.ts
        depositDueDate: depositDueDate && !comp ? new Date(depositDueDate) : null,
        finalDueDate:   finalDueDate   && !comp ? new Date(finalDueDate)   : null,
        holdUntil:      isOnHold && holdUntil ? new Date(holdUntil) : null,
        status:         isOnHold ? 'on_hold' : comp ? 'confirmed' : paymentStatus(paid, total),
        isComplimentary:     comp,
        complimentaryReason: comp ? String(complimentaryReason).trim() : null,
        isCollaboration:     collab,
        budgetCurrency:      collab ? normalizeBudgetCurrency(budgetCurrency) : null,
        collaborationContracts: collab ? collabContracts : [],
        budgetItems:         collab
          ? { create: collabBudget.map((b, i) => ({ name: b.name, amount: b.amount, sortOrder: i })) }
          : undefined,
        guestCount:     isOnHold ? 1 : resolvedGuests.length,
        crewRequired:   crewRequired ?? false,
        hasDiving:      hasDiving ?? false,
        hasSurfing:     hasSurfing ?? false,
        hasPhotoPackage: hasPhotoPackage ?? false,
        notes:          notes || null,
        voucherCode:    comp ? null : (voucherCode || null),
        currency:       currency || 'USD',
        exchangeRate:   (currency && currency !== 'USD' && exchangeRate) ? parseFloat(exchangeRate) : null,
        salesperson:    pic ? pic.name : (session?.user?.name || null),
        salespersonId:  pic ? pic.id   : (session?.user?.id   || null),
        createdById:    session?.user?.id   || null,
        guests: {
          create: isOnHold
            ? [{ customerId: leadCustomerId, isLead: true, cabinId: holdCabinId || null }]
            : resolvedGuests.map(g => ({
                customerId: g.customerId,
                cabinId:    g.cabinId || null,
                isLead:     g.isLead ?? false,
              })),
        },
        services: !isOnHold && !comp && (services ?? []).filter((s: { name?: string }) => s.name?.trim()).length > 0
          ? {
              create: (services as { name: string; price: number | string; qty?: number }[])
                .filter(s => s.name?.trim())
                .map(s => ({ name: s.name, price: parseFloat(String(s.price)) || 0, quantity: s.qty ?? 1 })),
            }
          : undefined,
      },
      select: { id: true, bookingCode: true, status: true },
    })

    // Booking is confirmed created — now safe to archive any Leads that were
    // converted into Guests above (never do this before booking.create succeeds).
    // Best-effort: the booking itself is already secured, so a failure here is
    // logged rather than surfaced as a failed booking creation.
    // The lead guest may already have been a Guest while their enquiry still sits in the Sales
    // Pipeline as a Lead (same email / phone) — that open lead belongs to this booking too.
    if (lead?.customerId) {
      try {
        const c = await db.customer.findUnique({ where: { id: lead.customerId }, select: { email: true, phone: true } })
        const match: Prisma.LeadWhereInput[] = []
        if (c?.email?.trim()) match.push({ email: { equals: c.email.trim(), mode: 'insensitive' } })
        if (c?.phone?.trim()) match.push({ phone: c.phone.trim() })
        if (match.length > 0) {
          const open = await db.lead.findMany({
            where: { deletedAt: null, stage: { in: [...CONVERSATION_STAGES] }, OR: match, id: { notIn: convertedLeads.map(l => l.leadId) } },
            select: { id: true },
          })
          for (const l of open) convertedLeads.push({ leadId: l.id, customerId: lead.customerId })
        }
      } catch (err) {
        console.error('[bookings] Failed to match open pipeline lead(s):', err)
      }
    }
    if (convertedLeads.length > 0) {
      await Promise.all(convertedLeads.map(({ leadId, customerId }) => Promise.all([
        db.inquiry.updateMany({ where: { leadId }, data: { leadId: null, customerId } }),
        // Archived from the Leads list but linked to the booking — its deal stays on the Sales
        // Pipeline in Send Booking Confirmation → Send Invoice 1 → Won as payments come in.
        db.lead.update({ where: { id: leadId }, data: { deletedAt: new Date(), bookingId: booking.id } }),
      ])))
        .catch(err => console.error('[bookings] Failed to archive converted lead(s):', err))
    }
    // The person's open deal takes this booking (a Won/Lost deal is read-only → a new deal at
    // Send Booking Confirmation) — src/lib/deal-booking.ts. Also a returning guest's open deal.
    if (!isOnHold && (convertedLeads.length > 0 || lead?.customerId)) {
      const people = [
        ...convertedLeads.map(c => ({ leadId: c.leadId as string | null, customerId: c.customerId })),
        ...(lead?.customerId && !convertedLeads.some(c => c.customerId === lead.customerId) ? [{ leadId: null, customerId: lead.customerId }] : []),
      ]
      await linkBookingDeals(db, booking.id, people, session.user.id)
        .catch(err => console.error('[bookings] Failed to link deal(s):', err))
    }
    // Booked under another name than the enquirer (agent's guest, repeat guest under a new name):
    // the deal picked in the wizard, else the single open deal of the same agent / guest + trip.
    if (!isOnHold) {
      await linkBookingDealAfterCreate(db, booking.id, typeof dealId === 'string' ? dealId : null, session.user.id)
        .catch(err => console.error('[bookings] Failed to match a deal:', err))
    }

    // Close any conflicting open trips (private charter override), then recompute the
    // combined trip-number sequence for every yacht+year this booking touches — its own
    // slot, plus each open trip it just bumped out of the sequence.
    if (tripType === 'PRIVATE_CHARTER' && yachtId) {
      const years = new Set<number>([new Date(endDate).getFullYear()])

      if (confirmCloseOpenTrips) {
        const start = new Date(startDate)
        const end   = new Date(endDate)
        const closingWhere = {
          yachtId,
          status: { in: ['open', 'full'] as ('open' | 'full')[] },
          startDate: { lt: end },
          endDate:   { gt: start },
        }
        const affected = await db.openTrip.findMany({ where: closingWhere, select: { endDate: true } })
        if (affected.length) {
          await db.openTrip.updateMany({
            where: closingWhere,
            data: {
              status: 'closed',
              closedReason: `Dialihkan ke Private Charter ${booking.bookingCode}`,
            },
          })
          affected.forEach(t => years.add(t.endDate.getFullYear()))
        }
      }

      for (const year of years) await renumberTripYear(db, yachtId, year)
    }

    // Increment voucher usage atomically — only if still under maxUses
    if (voucherCode && !comp) {
      const code = String(voucherCode).toUpperCase().trim()
      await db.$executeRaw`
        UPDATE vouchers
        SET "usedCount" = "usedCount" + 1
        WHERE code = ${code}
          AND ("maxUses" IS NULL OR "usedCount" < "maxUses")
      `.catch(e => console.error('voucher increment failed:', e))
    }

    // Auto-deduct the agent's clawback (debt) for this booking, capped at what's actually
    // still owed — best-effort like the side effects above, so a failure here never fails
    // the booking itself. See src/app/api/finance/agent-clawback/** for how Finance sets
    // rates/reviews the ledger, and src/lib/agent-clawback.ts for how the applicable rate
    // (possibly scoped to this yacht/trip type) is resolved.
    if (!isOnHold && !comp && agentId) {
      resolveClawbackRatePerNight(db, agentId, yachtId || null, tripType || 'PRIVATE_CHARTER')
        .then(async ratePerNight => {
          if (ratePerNight <= 0) return
          const nights = Math.max(1, Math.round((new Date(endDate).getTime() - new Date(startDate).getTime()) / 86400000))
          const sum = await db.agentClawbackEntry.aggregate({ where: { agentId }, _sum: { amount: true } })
          const outstanding = sum._sum.amount ?? 0
          if (outstanding <= 0) return
          const deduction = Math.min(outstanding, ratePerNight * nights)
          if (deduction <= 0) return
          await db.agentClawbackEntry.create({
            data: {
              agentId, bookingId: booking.id, amount: -deduction,
              note: `Auto-deducted for booking ${booking.bookingCode} (${nights} night${nights > 1 ? 's' : ''})`,
            },
          })
        }).catch(err => console.error('[bookings] Failed to auto-deduct agent clawback:', err))
    }

    const userId   = session?.user?.id   ?? ''
    const userName = session?.user?.name ?? session?.user?.email ?? 'Unknown'
    const userRole = (session?.user as { role?: string })?.role ?? ''
    logActivity({
      userId, userName, userRole,
      action: 'CREATE', entity: 'Booking', entityId: booking.id,
      detail: collab
        ? `New collaboration book ${booking.bookingCode} — ${collabBudget.length} budget item(s)`
        : comp
        ? `New complimentary booking ${booking.bookingCode} — PIC: ${pic?.name ?? '-'}`
        : `New booking ${booking.bookingCode}`,
    }, db).catch(() => {})

    scheduleTripSheetSync(db, tripSheetId)
    return NextResponse.json(booking, { status: 201 })
  } catch (error) {
    console.error('Error creating booking:', error)
    return NextResponse.json({ error: 'Failed to create booking' }, { status: 500 })
  }
}
