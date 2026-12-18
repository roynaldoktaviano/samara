import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { requireRole } from '@/lib/auth-guard'
import { logActivity } from '@/lib/activity'
import { canAccessLead } from '@/lib/lead-access'
import { canAccessCustomer } from '@/lib/customer-access'
import { setLeadCustomerManual } from '@/lib/customer-lead-link'

/**
 * Link this lead to a guest by hand (Contact profile › Link guest), or unlink it (`customerId: null`).
 * A manual choice sticks: auto-linking (src/lib/customer-lead-link.ts) never overrides it.
 */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireRole(['ADMIN', 'SUPER_ADMIN', 'SALES', 'MARKETING'])
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const role = (auth.session.user as { role?: string }).role
  const userId = auth.session.user.id
  const { id } = await params
  if (!(await canAccessLead(db, role, userId, id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const body = await req.json().catch(() => ({}))
  const customerId = typeof body?.customerId === 'string' && body.customerId ? body.customerId : null
  if (body?.customerId !== null && !customerId) return NextResponse.json({ error: 'customerId (or null to unlink) required' }, { status: 400 })

  try {
    const lead = await db.lead.findUnique({ where: { id }, select: { name: true, customer: { select: { name: true } } } })
    let guestName: string | null = null
    if (customerId) {
      if (!(await canAccessCustomer(db, role, userId, customerId))) return NextResponse.json({ error: 'Guest not found' }, { status: 404 })
      const guest = await db.customer.findFirst({ where: { id: customerId, deletedAt: null }, select: { name: true } })
      if (!guest) return NextResponse.json({ error: 'Guest not found' }, { status: 404 })
      guestName = guest.name
    }
    await setLeadCustomerManual(db, id, customerId)

    logActivity({
      userId,
      userName: auth.session.user.name ?? auth.session.user.email ?? 'Unknown',
      userRole: role ?? '',
      action: 'UPDATE', entity: 'Lead', entityId: id,
      detail: customerId
        ? `Link lead ${lead?.name ?? id} → guest ${guestName}`
        : `Unlink lead ${lead?.name ?? id} from guest ${lead?.customer?.name ?? '—'}`,
    }, db).catch(() => {})

    return NextResponse.json({ ok: true, customerId })
  } catch (error) {
    console.error('Error linking lead to guest:', error)
    return NextResponse.json({ error: 'Failed to update the linked guest' }, { status: 500 })
  }
}
