import { NextRequest, NextResponse } from 'next/server'
import { chatInboxRole } from '@/lib/role-utils'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { emailConversationScope } from '@/lib/email-inbox'
import { ensureLeadForEmailConversation } from '@/lib/email-inbox-lead'

// The email thread's lead panel "Create lead" — links the Lead with the sender's address or
// creates one, so the rep can fill in name / phone / trip details right beside the email.
// Email never opens a deal by itself; the panel's "Create deal" does (POST /api/leads/[id]/deal).
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = chatInboxRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { id } = await params
  const db = await getDb(session)
  // SALES only see (and so only edit the Lead of) threads they own.
  const conv = await db.emailInboxConversation.findFirst({ where: { id, ...emailConversationScope(role, session.user.id) }, select: { id: true } })
  if (!conv) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const leadId = await ensureLeadForEmailConversation(db, id)
  if (!leadId) return NextResponse.json({ error: 'Could not create lead' }, { status: 500 })
  emitTenantEvent(session.user.tenantId, 'chat')
  return NextResponse.json({ leadId })
}
