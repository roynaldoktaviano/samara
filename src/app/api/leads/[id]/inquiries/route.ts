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
  // One person = one Contact (src/lib/contact-person.ts). A submit from someone who is already a Guest
  // is stored on the Guest (src/lib/website-form-intake.ts: Guest first), so the lead alone would show
  // an empty Submissions tab. The lead's own enquiries + the ones that went into its deals + the
  // enquiries of the Guest this lead is (Lead.customerId — the lead's owner may open that guest,
  // src/lib/customer-access.ts). Not every deal's guest: an agent lead's deals are other people.
  const guestId = await resolveLeadCustomerId(db, id)
  const inquiries = await db.inquiry.findMany({
    where: { OR: [{ leadId: id }, { deal: { leadId: id } }, ...(guestId ? [{ customerId: guestId }] : [])] },
    orderBy: { createdAt: 'desc' },
  })
  return NextResponse.json(inquiries)
}
