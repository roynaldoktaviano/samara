import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { chatRole, roleMatches } from '@/lib/role-utils'
import { CLOSED_READ_ONLY_MSG, dealAccessScope } from '@/lib/deal-stage'
import { isClosedDealStage } from '@/lib/deal-maker'

const MAX_NAME = 300

// Deal name typed by sales over the automatic "PC/Yacht/Trip/Guest" one (src/lib/deal-name.ts).
// `name` empty / null → back to the automatic name. Won / Lost deals: admin only (read-only lock).
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = chatRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !roleMatches(role, ['ADMIN', 'SALES'])) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { id } = await params
  const body = await req.json().catch(() => ({})) as { name?: unknown }
  if (body.name !== null && body.name !== undefined && typeof body.name !== 'string') return NextResponse.json({ error: 'Invalid name' }, { status: 400 })
  const name = typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() || null : null
  if (name && name.length > MAX_NAME) return NextResponse.json({ error: `Deal name is too long (max ${MAX_NAME} characters)` }, { status: 400 })

  const db = await getDb(session)
  const isAdmin = roleMatches(role, ['ADMIN'])
  const deal = await db.deal.findFirst({
    where: { AND: [{ id, deletedAt: null }, isAdmin ? {} : dealAccessScope(role, session.user.id)] },
    select: { stage: true, customName: true },
  })
  if (!deal) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if ((deal.customName ?? null) === name) return NextResponse.json({ ok: true, customName: name })
  if (isClosedDealStage(deal.stage) && !isAdmin) return NextResponse.json({ error: CLOSED_READ_ONLY_MSG }, { status: 409 })

  await db.deal.update({ where: { id }, data: { customName: name } })
  logActivity({
    userId: session.user.id, userName: session.user.name ?? session.user.email ?? 'Unknown', userRole: role,
    action: 'UPDATE', entity: 'Deal', entityId: id,
    detail: name ? `Deal renamed to "${name}"` : 'Deal name reset to automatic',
  }, db).catch(() => {})
  emitTenantEvent(session.user.tenantId, 'chat')
  return NextResponse.json({ ok: true, customName: name })
}
