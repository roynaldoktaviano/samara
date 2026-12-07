import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { chatRole, roleMatches } from '@/lib/role-utils'
import { updateDealFields } from '@/lib/deal-stage'

// Trip type (Private Charter / Open Trip) set straight from the Sales Pipeline deal panel —
// needed before a deal enters In Active Communication or later (parity C3). Works for deals
// without a lead too (a guest's), which have no lead Edit form.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = chatRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !roleMatches(role, ['ADMIN', 'SALES'])) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { id } = await params
  const { tripType } = await req.json().catch(() => ({})) as { tripType?: string | null }
  if (tripType !== 'PRIVATE_CHARTER' && tripType !== 'OPEN_TRIP') return NextResponse.json({ error: 'Pick Private Charter or Open Trip' }, { status: 400 })
  const db = await getDb(session)
  const r = await updateDealFields(db, { dealId: id, role, data: { tripType } })
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  logActivity({
    userId: session.user.id, userName: session.user.name ?? session.user.email ?? 'Unknown', userRole: role,
    action: 'UPDATE', entity: 'Deal', entityId: id, detail: `Deal trip type set to ${tripType === 'OPEN_TRIP' ? 'Open Trip' : 'Private Charter'}`,
  }, db).catch(() => {})
  emitTenantEvent(session.user.tenantId, 'chat')
  return NextResponse.json({ ok: true })
}
