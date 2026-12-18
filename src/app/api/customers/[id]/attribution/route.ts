import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { requireRole } from '@/lib/auth-guard'
import { resolveCustomerLeadIds } from '@/lib/customer-lead-link'
import { canAccessCustomer } from '@/lib/customer-access'
import { DEAL_ATTRIBUTION_SELECT } from '@/lib/deal-attribution'

// Ad attribution of each of the guest's deals (incl. the lead they enquired as) — per deal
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
  const deals = await db.deal.findMany({
    where: { deletedAt: null, OR: [{ customerId: id }, ...(leadIds.length ? [{ leadId: { in: leadIds } }] : [])] },
    orderBy: { createdAt: 'desc' },
    select: DEAL_ATTRIBUTION_SELECT,
  })
  return NextResponse.json(deals)
}
