import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { requireRole } from '@/lib/auth-guard'
import { canAccessLead } from '@/lib/lead-access'
import { resolveLeadCustomerId } from '@/lib/customer-lead-link'

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireRole(['ADMIN', 'SUPER_ADMIN', 'SALES', 'MARKETING'])
  if (!auth.ok) return auth.response
  const db = await getDb(auth.session)
  const { id } = await params
  if (!(await canAccessLead(db, (auth.session.user as { role?: string }).role, auth.session.user.id, id))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  // One person = one Contact, same rule as ../inquiries: a returning Guest's form claims its browsing
  // onto the Guest (src/lib/website-form-intake.ts), so the Guest this lead is joins the journey.
  const guestId = await resolveLeadCustomerId(db, id)
  const pageViews = await db.pageView.findMany({
    where: guestId ? { OR: [{ leadId: id }, { customerId: guestId }] } : { leadId: id },
    orderBy: { occurredAt: 'desc' },
  })
  return NextResponse.json(pageViews)
}
