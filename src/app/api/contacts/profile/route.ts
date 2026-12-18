import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { requireRole } from '@/lib/auth-guard'
import { resolveContactPerson } from '@/lib/contact-person'

/**
 * Contact profile (Freshsales-style "one person, everything about them"): which Lead(s), Guest and
 * marketing subscriber a person is, opened from any side — `?leadId=` (Leads, Pipeline, Chat),
 * `?customerId=` (Guests) or `?subscriberId=` (Marketing › Subscribers). The page then loads each
 * section from the existing per-lead / per-guest endpoints and /api/contacts/marketing.
 */
export async function GET(req: NextRequest) {
  const auth = await requireRole(['ADMIN', 'SUPER_ADMIN', 'SALES', 'MARKETING'])
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const sp = req.nextUrl.searchParams
  const anchor = { leadId: sp.get('leadId'), customerId: sp.get('customerId'), subscriberId: sp.get('subscriberId') }
  if (!anchor.leadId && !anchor.customerId && !anchor.subscriberId) {
    return NextResponse.json({ error: 'leadId, customerId or subscriberId required' }, { status: 400 })
  }
  try {
    const person = await resolveContactPerson(db, (auth.session.user as { role?: string }).role, auth.session.user.id, anchor)
    if (!person) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json(person)
  } catch (error) {
    console.error('Error resolving contact profile:', error)
    return NextResponse.json({ error: 'Failed to load contact' }, { status: 500 })
  }
}
