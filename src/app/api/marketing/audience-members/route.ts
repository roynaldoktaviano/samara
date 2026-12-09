import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { leadWebsiteWhere } from '@/lib/lead-website'
import { INTERNAL_SALES_MARKETING_ROLES } from '@/lib/marketing'
import { subscriberWhere, unsubscribedEmailList } from '@/lib/subscribers'

import { roleMatches } from '@/lib/role-utils'

const ALLOWED = ['ADMIN', 'MARKETING', 'SUPER_ADMIN']
const SOURCES = ['customers', 'leads', 'subscribers', 'agents', 'agentLeads', 'internal', 'internalSalesMarketing'] as const
type Source = (typeof SOURCES)[number]

/**
 * Lists individual people within one audience source (for the campaign
 * builder's per-person include/exclude picker) — search-filtered and capped,
 * since a source like Guests can run into the thousands.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)

  const { searchParams } = new URL(req.url)
  const source = searchParams.get('source') as Source | null
  if (!source || !SOURCES.includes(source)) return NextResponse.json({ error: 'Invalid source' }, { status: 400 })
  const search = searchParams.get('search') ?? ''
  const yachtId = searchParams.get('yachtId') ?? ''
  // leads only — comma-separated Inquiry.website values, matches a lead with an inquiry from ANY of them
  const websites = (searchParams.get('websites') ?? '').split(',').map(w => w.trim()).filter(Boolean)
  const page = Math.max(1, parseInt(searchParams.get('page') ?? '1') || 1)
  const limit = Math.min(parseInt(searchParams.get('limit') ?? '50') || 50, 200)
  const skip = (page - 1) * limit

  const searchOr = (fields: string[]) => search ? { OR: fields.map(f => ({ [f]: { contains: search, mode: 'insensitive' as const } })) } : {}

  let members: { id: string; name: string | null; email: string | null }[] = []
  let total = 0

  if (source === 'customers') {
    // Only the actual lead/primary booker on a booking counts as a "Guest" subscriber —
    // companions a lead typed into the multi-guest form (see booking-form/[token]) never
    // opted in themselves, so they're excluded via BookingGuest.isLead.
    const where = {
      deletedAt: null, email: { not: null, contains: '@' },
      guestOf: { some: { isLead: true } },
      ...(yachtId && { bookings: { some: { yachtId } } }),
      ...searchOr(['name', 'email']),
    }
    ;[members, total] = await Promise.all([
      db.customer.findMany({ where, select: { id: true, name: true, email: true }, orderBy: { name: 'asc' }, skip, take: limit }),
      db.customer.count({ where }),
    ])
  } else if (source === 'leads') {
    const where = {
      deletedAt: null, email: { not: null, contains: '@' },
      ...searchOr(['name', 'email']),
      // A form lead that never agreed to marketing mail isn't in the audience (src/lib/marketing.ts)
      AND: [
        { OR: [{ marketingStatus: null }, { marketingStatus: { not: 'UNSUBSCRIBED' } }] },
        ...(websites.length > 0 ? [leadWebsiteWhere(websites)] : []),
      ],
    }
    ;[members, total] = await Promise.all([
      db.lead.findMany({ where, select: { id: true, name: true, email: true }, orderBy: { name: 'asc' }, skip, take: limit }),
      db.lead.count({ where }),
    ])
  } else if (source === 'subscribers') {
    // subscribed + not junk; ?brands=OTIUM,SAMARA &category=NEW|OLD (rolling, src/lib/subscribers.ts)
    const brands = (searchParams.get('brands') ?? '').split(',').map(b => b.trim()).filter(Boolean)
    const cat = searchParams.get('category')
    const base = subscriberWhere({ status: 'SUBSCRIBED', search, category: cat === 'NEW' || cat === 'OLD' ? cat : null }, await unsubscribedEmailList(db))
    const where = brands.length ? { AND: [base, { brand: { in: brands } }] } : base
    ;[members, total] = await Promise.all([
      db.newsletterSubscriber.findMany({ where, select: { id: true, name: true, email: true }, orderBy: { email: 'asc' }, skip, take: limit }),
      db.newsletterSubscriber.count({ where }),
    ])
  } else if (source === 'agents') {
    const where = { email: { not: null, contains: '@' }, ...searchOr(['name', 'email']) }
    ;[members, total] = await Promise.all([
      db.agent.findMany({ where, select: { id: true, name: true, email: true }, orderBy: { name: 'asc' }, skip, take: limit }),
      db.agent.count({ where }),
    ])
  } else if (source === 'agentLeads') {
    const where = { email: { not: null, contains: '@' }, ...searchOr(['name', 'email']) }
    ;[members, total] = await Promise.all([
      db.agentLeadContact.findMany({ where, select: { id: true, name: true, email: true }, orderBy: { name: 'asc' }, skip, take: limit }),
      db.agentLeadContact.count({ where }),
    ])
  } else if (source === 'internalSalesMarketing') {
    const where = { role: { in: [...INTERNAL_SALES_MARKETING_ROLES] }, ...searchOr(['name', 'email']) }
    ;[members, total] = await Promise.all([
      db.user.findMany({ where, select: { id: true, name: true, email: true }, orderBy: { name: 'asc' }, skip, take: limit }),
      db.user.count({ where }),
    ])
  } else {
    // internal — User.email is required/unique, no null/blank filtering needed.
    const where = { ...searchOr(['name', 'email']) }
    ;[members, total] = await Promise.all([
      db.user.findMany({ where, select: { id: true, name: true, email: true }, orderBy: { name: 'asc' }, skip, take: limit }),
      db.user.count({ where }),
    ])
  }

  return NextResponse.json(members, { headers: { 'X-Total-Count': String(total) } })
}
