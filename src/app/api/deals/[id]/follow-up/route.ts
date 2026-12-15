import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { chatRole, roleMatches } from '@/lib/role-utils'

const FOLLOW_UP_CHANNELS = ['WHATSAPP', 'EMAIL', 'PHONE', 'OTHER'] as const
type FollowUpChannel = (typeof FOLLOW_UP_CHANNELS)[number]
const CHANNEL_LABEL: Record<FollowUpChannel, string> = { WHATSAPP: 'WhatsApp', EMAIL: 'email', PHONE: 'phone call', OTHER: 'another channel' }

// "Log follow-up" from the Sales Pipeline deal panel: sales chased the customer outside the ERP
// (own WhatsApp, WhatsApp Business app, phone call) so no message reached the inbox. Counts as
// a message we sent — Lead.lastOutboundAt moves to now, which clears "Follow-up due" for another
// FOLLOW_UP_DUE_DAYS. Unlike an ERP message it never moves the stage on its own: sales choose
// "Move deal to …" in the same popup, sent separately through PATCH /api/deals/[id]/stage so its
// rules apply. A FOLLOW_UP note keeps it on the deal timeline.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = chatRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !roleMatches(role, ['ADMIN', 'SALES'])) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { id } = await params
  const { channel, note } = await req.json().catch(() => ({})) as { channel?: string; note?: string | null }
  if (!FOLLOW_UP_CHANNELS.includes(channel as FollowUpChannel)) return NextResponse.json({ error: 'Pick how you followed up' }, { status: 400 })
  const text = (note ?? '').trim().slice(0, 1000)

  const db = await getDb(session)
  const deal = await db.deal.findUnique({ where: { id }, select: { leadId: true, stage: true } })
  if (!deal) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (deal.stage === 'CLOSED_WON' || deal.stage === 'CLOSED_LOST') return NextResponse.json({ error: 'This deal is closed.' }, { status: 409 })
  if (!deal.leadId) return NextResponse.json({ error: 'This deal has no lead to follow up.' }, { status: 400 })

  const body = `Followed up by ${CHANNEL_LABEL[channel as FollowUpChannel]} (outside the ERP)${text ? ` — ${text}` : ''}`
  await db.dealNote.create({ data: { dealId: id, kind: 'FOLLOW_UP', body, createdById: session.user.id } })
  // Only ever forward — a later real message already counts
  await db.lead.updateMany({
    where: { id: deal.leadId, OR: [{ lastOutboundAt: null }, { lastOutboundAt: { lt: new Date() } }] },
    data: { lastOutboundAt: new Date() },
  })

  logActivity({
    userId: session.user.id, userName: session.user.name ?? session.user.email ?? 'Unknown', userRole: role,
    action: 'UPDATE', entity: 'Deal', entityId: id, detail: body,
  }, db).catch(() => {})
  emitTenantEvent(session.user.tenantId, 'chat')
  return NextResponse.json({ ok: true })
}
