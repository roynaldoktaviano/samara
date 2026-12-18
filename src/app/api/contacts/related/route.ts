import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { requireRole } from '@/lib/auth-guard'
import { resolveContactPerson } from '@/lib/contact-person'
import { customerAccessScope } from '@/lib/customer-access'
import { leadOwnerScope } from '@/lib/lead-access'
import { bookingDealName } from '@/lib/deal-name'

/**
 * Contact profile › Related: the people this person travelled with. For every booking they're on
 * (as the booker or as a guest in the party): who got in touch for it (the Sales Pipeline lead /
 * agent behind the booking), who booked it, and everyone in the party with their cabin — plus one
 * de-duplicated list of related people. Same anchors as /api/contacts/profile.
 */
export async function GET(req: NextRequest) {
  const auth = await requireRole(['ADMIN', 'SUPER_ADMIN', 'SALES', 'MARKETING'])
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const role = (auth.session.user as { role?: string }).role
  const userId = auth.session.user.id
  const sp = req.nextUrl.searchParams
  try {
    const person = await resolveContactPerson(db, role, userId, { leadId: sp.get('leadId'), customerId: sp.get('customerId'), subscriberId: sp.get('subscriberId') })
    if (!person) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const me = person.customer?.id
    if (!me) return NextResponse.json({ trips: [], people: [] })

    const bookings = await db.booking.findMany({
      where: { OR: [{ customerId: me }, { guests: { some: { customerId: me } } }] },
      orderBy: { startDate: 'desc' },
      take: 50,
      select: {
        id: true, bookingCode: true, status: true, tripType: true, startDate: true, endDate: true, destination: true, source: true, createdAt: true,
        yacht: { select: { name: true } }, destinationRef: { select: { name: true } }, openTrip: { select: { destination: true } },
        customer: { select: { id: true, name: true } },
        agent: { select: { id: true, name: true } },
        salespersonUser: { select: { name: true } },
        guests: { select: { isLead: true, cabin: { select: { name: true } }, customer: { select: { id: true, name: true, email: true, phone: true, nationality: true, deletedAt: true } } } },
        pipelineLeads: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' }, take: 1, select: { id: true, name: true, owner: { select: { name: true } } } },
        deals: { where: { deletedAt: null, leadId: { not: null } }, orderBy: { createdAt: 'asc' }, take: 1, select: { lead: { select: { id: true, name: true, deletedAt: true, owner: { select: { name: true } } } } } },
      },
    })

    // Who got in touch for each booking: the lead the booking closed, else the lead of its deal,
    // else a lead of the booker (Lead.customerId) from before the trip was booked.
    const needBookerLead = bookings.filter(b => !b.pipelineLeads[0] && !(b.deals[0]?.lead && !b.deals[0].lead.deletedAt))
    const bookerLeads = needBookerLead.length ? await db.lead.findMany({
      where: { deletedAt: null, customerId: { in: [...new Set(needBookerLead.map(b => b.customer.id))] } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true, customerId: true, createdAt: true, owner: { select: { name: true } } },
    }) : []

    const contactOf = (b: typeof bookings[number]) => {
      const dealLead = b.deals[0]?.lead && !b.deals[0].lead.deletedAt ? b.deals[0].lead : null
      const l = b.pipelineLeads[0] ?? dealLead
        ?? bookerLeads.find(x => x.customerId === b.customer.id && x.createdAt <= b.createdAt)
        ?? bookerLeads.find(x => x.customerId === b.customer.id)
        ?? null
      return l ? { leadId: l.id, name: l.name, ownerName: l.owner?.name ?? null } : null
    }

    // Which of these people / leads the user may open (SALES: own guests / leads only)
    const peopleIds = [...new Set(bookings.flatMap(b => [b.customer.id, ...b.guests.map(g => g.customer?.id)]).filter((x): x is string => !!x))]
    const openable = new Set((await db.customer.findMany({ where: { id: { in: peopleIds }, deletedAt: null, ...customerAccessScope(role, userId) }, select: { id: true } })).map(c => c.id))
    const contactLeadIds = bookings.map(contactOf).map(c => c?.leadId).filter((x): x is string => !!x)
    const openableLeads = new Set((await db.lead.findMany({ where: { id: { in: contactLeadIds }, ...leadOwnerScope(role, userId) }, select: { id: true } })).map(l => l.id))

    const trips = bookings.map(b => {
      const contact = contactOf(b)
      const party = b.guests
        .filter(g => g.customer && !g.customer.deletedAt)
        .map(g => ({
          customerId: g.customer!.id, name: g.customer!.name, isLeadGuest: g.isLead, cabin: g.cabin?.name ?? null,
          isBooker: g.customer!.id === b.customer.id, isMe: g.customer!.id === me, canOpen: openable.has(g.customer!.id),
        }))
      // The booker isn't always in the guest list (booked for others / agent's client)
      if (!party.some(p => p.isBooker)) {
        party.unshift({ customerId: b.customer.id, name: b.customer.name, isLeadGuest: false, cabin: null, isBooker: true, isMe: b.customer.id === me, canOpen: openable.has(b.customer.id) })
      }
      party.sort((x, y) => Number(y.isBooker) - Number(x.isBooker) || Number(y.isLeadGuest) - Number(x.isLeadGuest) || x.name.localeCompare(y.name))
      return {
        bookingId: b.id, bookingCode: b.bookingCode, status: b.status, startDate: b.startDate, endDate: b.endDate,
        name: bookingDealName(b),
        role: b.customer.id === me ? 'BOOKER' : 'GUEST',
        source: b.source,
        agent: b.agent ? { id: b.agent.id, name: b.agent.name } : null,
        salesperson: b.salespersonUser?.name ?? null,
        contact: contact ? { ...contact, canOpen: openableLeads.has(contact.leadId) } : null,
        booker: { customerId: b.customer.id, name: b.customer.name, isMe: b.customer.id === me, canOpen: openable.has(b.customer.id) },
        party,
        // Guest slots on the booking with no name filled in yet (guest form not done)
        unnamedCount: b.guests.filter(g => !g.customer).length,
      }
    })

    // Everyone they travelled with, once — how they're related and how often
    const byId = new Map<string, { customerId: string; name: string; email: string | null; phone: string | null; nationality: string | null; canOpen: boolean; tripsTogether: number; lastTrip: Date; bookedForMe: number; bookedByMe: number }>()
    for (const b of bookings) {
      const iBooked = b.customer.id === me
      const people = [
        ...b.guests.filter(g => g.customer && !g.customer.deletedAt).map(g => g.customer!),
        ...(b.guests.some(g => g.customer?.id === b.customer.id) ? [] : [{ id: b.customer.id, name: b.customer.name, email: null, phone: null, nationality: null }]),
      ]
      for (const p of people) {
        if (p.id === me) continue
        const cur = byId.get(p.id) ?? { customerId: p.id, name: p.name, email: p.email ?? null, phone: p.phone ?? null, nationality: p.nationality ?? null, canOpen: openable.has(p.id), tripsTogether: 0, lastTrip: b.startDate, bookedForMe: 0, bookedByMe: 0 }
        cur.tripsTogether++
        if (b.startDate > cur.lastTrip) cur.lastTrip = b.startDate
        if (iBooked) cur.bookedByMe++
        if (p.id === b.customer.id) cur.bookedForMe++
        cur.email ??= p.email ?? null; cur.phone ??= p.phone ?? null; cur.nationality ??= p.nationality ?? null
        byId.set(p.id, cur)
      }
    }
    const people = [...byId.values()].sort((a, b) => b.tripsTogether - a.tripsTogether || b.lastTrip.getTime() - a.lastTrip.getTime())

    return NextResponse.json({ trips, people })
  } catch (error) {
    console.error('Error loading related contacts:', error)
    return NextResponse.json({ error: 'Failed to load related contacts' }, { status: 500 })
  }
}
