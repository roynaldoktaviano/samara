import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { sendPushToUser } from '@/lib/push'
import { leadLink, leadPushUrl } from '@/lib/chat-link'
import { chatRole, roleMatches } from '@/lib/role-utils'
import { setLeadOwner } from '@/lib/whatsapp-lead'
import { isSalesUserStillEmployed } from '@/lib/sales-availability'

// Changes who owns a Lead (and, with it, its WhatsApp / Instagram chats — see setLeadOwner — and its
// open deals, via the lead_owner_to_open_deals DB trigger).
//   ADMIN / OWNER: `{ ownerId: <SALES user id> }` to assign, `{ ownerId: null }` to release.
//   SALES: `{ ownerId: <own id> }` only, and only while the lead has no owner (claim).
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = chatRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !roleMatches(role, ['ADMIN', 'SALES'])) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params
  const { ownerId } = await req.json() as { ownerId?: string | null }
  const db = await getDb(session)
  const lead = await db.lead.findUnique({ where: { id }, select: { name: true, ownerId: true, deletedAt: true, owner: { select: { id: true, name: true } } } })
  if (!lead || lead.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  // Reassign / release = the real session role ADMIN (OWNER and an in-tenant super admin are mapped
  // to ADMIN by effectiveSessionRole). Not chatRole: that also turns MARKETING_DIRECTOR into ADMIN
  // for the chat inbox, and only Owner / Admin may move a lead between reps.
  if (session.user.role !== 'ADMIN') {
    if (!roleMatches(session.user.role, ['SALES'])) return NextResponse.json({ error: 'Only an Owner or Admin can change a lead’s sales owner' }, { status: 403 })
    if (ownerId !== session.user.id) return NextResponse.json({ error: 'Sales can only claim a lead for themselves' }, { status: 403 })
    if (!(await setLeadOwner(db, id, session.user.id, 'CLAIM', true))) {
      return NextResponse.json({ error: 'This lead was just taken by another sales rep' }, { status: 409 })
    }
  } else {
    // Reassigning / releasing: ADMIN only — an OWNER account acts as ADMIN in the session
    // (effectiveSessionRole), so Owner and Admin can both do it, sales can't.
    if (ownerId === undefined) return NextResponse.json({ error: 'ownerId is required' }, { status: 400 })
    if (ownerId !== null) {
      if (typeof ownerId !== 'string') return NextResponse.json({ error: 'ownerId is required' }, { status: 400 })
      const target = await db.user.findFirst({ where: { id: ownerId, role: 'SALES' }, select: { id: true } })
      if (!target) return NextResponse.json({ error: 'Selected user is not a sales rep' }, { status: 400 })
      // A rep who has left would hold the lead and its chats with nobody answering.
      if (ownerId !== lead.ownerId && !(await isSalesUserStillEmployed(db, ownerId))) {
        return NextResponse.json({ error: 'This sales rep is marked inactive / resigned — pick someone else' }, { status: 400 })
      }
    }
    if (ownerId === lead.ownerId) return NextResponse.json({ ok: true, owner: lead.owner })
    await setLeadOwner(db, id, ownerId, 'MANUAL')
    const by = session.user.name ?? session.user.email ?? 'Admin'
    const told: Promise<unknown>[] = []
    if (ownerId && ownerId !== session.user.id) {
      const title = `Lead assigned to you: ${lead.name}`
      const body = `Assigned by ${by}`
      told.push(db.notification.create({ data: { userId: ownerId, type: 'LEAD_ASSIGNED', title, body, link: leadLink(id) } }).catch(() => {}))
      sendPushToUser(db, ownerId, { title, body, url: leadPushUrl(id) }).catch(() => {})
    }
    // The previous owner hears it too (bell only), so they stop working a lead that is no longer theirs.
    if (lead.ownerId && lead.ownerId !== session.user.id) {
      told.push(db.notification.create({ data: {
        userId: lead.ownerId, type: 'LEAD_REASSIGNED',
        title: `Lead moved away from you: ${lead.name}`,
        body: `${by} gave it to ${ownerId ? 'another sales rep' : 'nobody (unassigned)'}`,
        link: null,
      } }).catch(() => {}))
    }
    await Promise.all(told)
  }

  const fresh = await db.lead.findUnique({ where: { id }, select: { owner: { select: { id: true, name: true } } } })
  logActivity({
    userId: session.user.id,
    userName: session.user.name ?? session.user.email ?? 'Unknown',
    userRole: role,
    action: 'UPDATE', entity: 'Lead', entityId: id,
    detail: `Lead owner changed (${lead.name}): ${lead.owner?.name ?? 'unassigned'} → ${fresh?.owner?.name ?? 'unassigned'}`,
  }, db).catch(() => {})
  // 'chat' moves the chat lists, 'leads' refreshes the Leads page / pipeline and every bell.
  emitTenantEvent(session.user.tenantId, 'chat')
  emitTenantEvent(session.user.tenantId, 'leads')
  return NextResponse.json({ ok: true, owner: fresh?.owner ?? null })
}
