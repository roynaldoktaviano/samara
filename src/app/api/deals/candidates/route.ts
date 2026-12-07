import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { dealCandidatesForBooking, pickAutoLinkDeal } from '@/lib/deal-booking'

// Booking wizard: open Sales Pipeline deals this booking may belong to — matched by who enquired
// (agent email / WhatsApp, guest email / phone) and the trip (type, date, pax), not the guest name.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const q = req.nextUrl.searchParams
  const startDate = q.get('startDate') ? new Date(q.get('startDate')!) : null
  const guestCount = Number(q.get('guestCount')) || null
  const salespersonId = q.get('salespersonId') || session.user.id
  const db = await getDb(session)
  const candidates = await dealCandidatesForBooking(db, {
    agentId: q.get('agentId') || null,
    customerIds: (q.get('customerIds') ?? '').split(',').map(s => s.trim()).filter(Boolean),
    tripType: q.get('tripType') || null,
    startDate: startDate && !isNaN(+startDate) ? startDate : null,
    guestCount, salespersonId,
  })
  return NextResponse.json({ candidates: candidates.slice(0, 10), autoId: pickAutoLinkDeal(candidates, salespersonId)?.id ?? null })
}
