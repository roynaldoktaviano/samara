import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { leadDealName } from '@/lib/deal-name'
import { dealAccessScope } from '@/lib/deal-stage'

// Agent profile opened from a contact / deal (Marc, 19 Dec 2026: "the connection between the deals,
// the leads / clients and the agents"): who the agent is + every deal that came through them.
// Explicit select: never the portal password hash / calendar token. SALES see only their own deals
// (same scope as the Sales Pipeline); `hiddenDeals` counts the rest so the total stays honest.
export async function GET(_: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const role = (session.user as { role?: string }).role ?? ''
  const { id } = await params
  try {
    const agent = await db.agent.findUnique({
      where: { id },
      select: {
        id: true, name: true, agentType: true, isActive: true, country: true, email: true, whatsapp: true, website: true, instagram: true,
        commissionOpenTrip: true, commissionPrivateCharter: true, commissionB2B: true, createdAt: true,
        salesperson: { select: { name: true } },
        contacts: { orderBy: { name: 'asc' }, select: { id: true, name: true, jobTitle: true, email: true, whatsapp: true } },
        _count: { select: { bookings: true } },
      },
    })
    if (!agent) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const base = { agentId: id, deletedAt: null }
    const scope = dealAccessScope(role, session.user.id)
    const [rows, totalDeals] = await Promise.all([
      db.deal.findMany({
        where: { ...base, ...scope },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: {
          id: true, stage: true, createdAt: true, amount: true, currency: true, amountUsd: true,
          tripType: true, productInterest: true, travelStartDate: true, travelEndDate: true, guestName: true, customName: true,
          leadId: true, customerId: true,
          owner: { select: { name: true } },
          lead: { select: { name: true, destination: { select: { name: true } } } },
          customer: { select: { name: true } },
          booking: { select: { tripType: true, startDate: true, endDate: true, destination: true, yacht: { select: { name: true } }, destinationRef: { select: { name: true } }, openTrip: { select: { destination: true } }, customer: { select: { name: true } } } },
        },
      }),
      db.deal.count({ where: base }),
    ])

    const deals = rows.map(d => {
      const person = d.lead?.name ?? d.customer?.name ?? ''
      return {
        id: d.id,
        name: leadDealName({
          name: person, customName: d.customName, guestName: d.guestName, tripType: d.tripType, productInterest: d.productInterest,
          travelStartDate: d.travelStartDate, travelEndDate: d.travelEndDate, destination: d.lead?.destination ?? null, booking: d.booking,
        }),
        stage: d.stage, createdAt: d.createdAt, amount: d.amount, currency: d.currency, amountUsd: d.amountUsd,
        ownerName: d.owner?.name ?? null,
        // The guest it's for (typed on agent deals), else the person on the deal
        guest: d.guestName?.trim() || person || null,
        // Who enquired, when that isn't the guest (the agent's own contact)
        enquiredBy: d.guestName?.trim() && person && person.trim().toLowerCase() !== d.guestName.trim().toLowerCase() ? person : null,
      }
    })

    const { _count, salesperson, ...rest } = agent
    return NextResponse.json({
      agent: { ...rest, bookings: _count.bookings, salespersonName: salesperson?.name ?? null },
      deals,
      hiddenDeals: Math.max(0, totalDeals - deals.length),
    })
  } catch (error) {
    console.error('Error fetching agent profile:', error)
    return NextResponse.json({ error: 'Failed to load agent' }, { status: 500 })
  }
}
