import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import { leadOwnerScope } from '@/lib/lead-access'
import { chatRole, roleMatches } from '@/lib/role-utils'
import { emitTenantEvent } from '@/lib/realtime-bus'

// "Qualified lead" tick in the chat lead panel — the kind of lead we want more of, even when it ends
// Lost. Body: { dealId, qualified: boolean }. Allowed on Won / Lost deals too (that's the point).
// Ticked deals go to Google as QL_PC / QL_OT (offline sheets, daily) and to Meta as QualifiedLead
// (live) — src/lib/ad-offline-feed.ts. Un-ticking stops future sends only: a row already written to the
// sheet / an event Meta accepted is never retracted.
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const role = chatRole((session.user as { role?: string }).role)
  if (!roleMatches(role, ['ADMIN', 'SALES'])) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const db = await getDb(session)
  try {
    const { id } = await params
    const body = await request.json().catch(() => ({})) as { dealId?: unknown; qualified?: unknown }
    if (typeof body.dealId !== 'string' || typeof body.qualified !== 'boolean') return NextResponse.json({ error: 'dealId and qualified are required' }, { status: 400 })

    // A lead archived because it became a booking keeps its deal — that deal can still be ticked
    const lead = await db.lead.findFirst({ where: { id, OR: [{ deletedAt: null }, { bookingId: { not: null } }], ...leadOwnerScope(role, session.user.id) }, select: { id: true, name: true } })
    if (!lead) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const deal = await db.deal.findFirst({ where: { id: body.dealId, leadId: id, deletedAt: null }, select: { id: true, qualifiedLeadAt: true } })
    if (!deal) return NextResponse.json({ error: 'Deal not found on this lead' }, { status: 404 })

    // Re-ticking keeps the first tick's time — the conversion time Google / Meta already got.
    if (body.qualified === !!deal.qualifiedLeadAt) return NextResponse.json({ qualifiedLeadAt: deal.qualifiedLeadAt })
    const updated = await db.deal.update({
      where: { id: deal.id },
      data: body.qualified ? { qualifiedLeadAt: new Date(), qualifiedLeadById: session.user.id } : { qualifiedLeadAt: null, qualifiedLeadById: null },
      select: { qualifiedLeadAt: true },
    })

    logActivity({
      userId: session.user.id,
      userName: session.user.name ?? session.user.email ?? 'Unknown',
      userRole: role,
      action: 'UPDATE', entity: 'Lead', entityId: id,
      detail: `${body.qualified ? 'Marked' : 'Unmarked'} qualified lead (${lead.name})`,
    }, db).catch(() => {})
    emitTenantEvent(session.user.tenantId, 'chat')
    return NextResponse.json({ qualifiedLeadAt: updated.qualifiedLeadAt })
  } catch (error) {
    console.error('Error setting qualified lead:', error)
    return NextResponse.json({ error: 'Failed to update' }, { status: 500 })
  }
}
