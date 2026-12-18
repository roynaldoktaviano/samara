import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { requireRole } from '@/lib/auth-guard'
import { resolveCustomerLeadIds } from '@/lib/customer-lead-link'
import { canAccessCustomer } from '@/lib/customer-access'

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireRole(['ADMIN', 'SUPER_ADMIN', 'SALES', 'MARKETING'])
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const { id } = await params
  if (!(await canAccessCustomer(db, (auth.session.user as { role?: string }).role, auth.session.user.id, id))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  // Every lead this guest is (Lead.customerId) — their enquiries / visits / deals as a lead count too.
  const leadIds = await resolveCustomerLeadIds(db, id)

  const pageViews = await db.pageView.findMany({
    // A customer who first browsed/inquired as a Lead has those page views
    // attached to that Lead, not to this Customer — pull those in too.
    where: leadIds.length ? { OR: [{ customerId: id }, { leadId: { in: leadIds } }] } : { customerId: id },
    orderBy: { occurredAt: 'desc' },
  })
  return NextResponse.json(pageViews)
}
