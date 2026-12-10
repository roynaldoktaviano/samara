import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { notifyRequester } from '@/lib/notify-purchasing'
import { sendPushToUsers } from '@/lib/push'
import { roleMatches } from '@/lib/role-utils'
import { isManagerRejected, REPLY_SELECT, storeReplyImages } from '@/lib/purchasing/prReplies'

// Conversation on a PR the manager rejected: the requester answers the rejection (text
// and/or photos), the manager replies back — or approves after all via [id]/approval.
// Identity-based like the approval itself: only the requester and the PR's assigned
// approver can write; Purchasing/Admin can read along.

const VIEW_ROLES = ['PURCHASING', 'ADMIN', 'OWNER', 'SUPER_ADMIN']

async function loadContext(id: string) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) } as const
  const db = await getDb(session)
  const pr = await db.purchaseRequest.findUnique({
    where: { id },
    select: {
      id: true, prNumber: true, status: true, approverEmployeeId: true, approvedAt: true, rejectionReason: true, rejectedById: true,
      requestedById: true, requestedByEmployee: { select: { userId: true } },
      approverEmployee: { select: { userId: true } },
    },
  })
  if (!pr) return { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) } as const
  const uid = session.user.id
  const isRequester = pr.requestedById === uid || pr.requestedByEmployee?.userId === uid
  const isApprover = !!pr.approverEmployee?.userId && pr.approverEmployee.userId === uid
  const role = (session.user as { role?: string }).role ?? ''
  return { session, db, pr, isRequester, isApprover, canView: isRequester || isApprover || roleMatches(role, VIEW_ROLES) } as const
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const ctx = await loadContext(id)
  if ('error' in ctx) return ctx.error
  if (!ctx.canView) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const replies = await ctx.db.purchaseRequestReply.findMany({ where: { requestId: id }, orderBy: { createdAt: 'asc' }, select: REPLY_SELECT })
  // viewerRole: which side's bubbles sit on the right for this viewer (null = read-along).
  const viewerRole = ctx.isRequester ? 'REQUESTER' : ctx.isApprover ? 'APPROVER' : null
  return NextResponse.json({ rejectionReason: ctx.pr.rejectionReason, canReply: isManagerRejected(ctx.pr) && (ctx.isRequester || ctx.isApprover), viewerRole, replies })
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const ctx = await loadContext(id)
  if ('error' in ctx) return ctx.error
  const { session, db, pr, isRequester, isApprover } = ctx
  if (!isRequester && !isApprover) return NextResponse.json({ error: 'Only the requester or their manager can reply' }, { status: 403 })
  if (!isManagerRejected(pr)) return NextResponse.json({ error: 'Replies are only open on a request your manager rejected' }, { status: 409 })

  const body = await req.json().catch(() => ({})) as { message?: string; images?: unknown }
  const message = typeof body.message === 'string' ? body.message.trim() : ''
  const stored = await storeReplyImages(id, body.images)
  if ('error' in stored) return NextResponse.json({ error: stored.error }, { status: 400 })
  if (!message && stored.urls.length === 0) return NextResponse.json({ error: 'Write a message or attach a photo' }, { status: 400 })
  if (message.length > 4000) return NextResponse.json({ error: 'Message is too long' }, { status: 400 })

  // Requester takes precedence if one person is somehow both (self-approver edge case).
  const authorRole = isRequester ? 'REQUESTER' : 'APPROVER'
  const reply = await db.purchaseRequestReply.create({
    data: { requestId: id, authorId: session.user.id, authorRole, message: message || null, imageKeys: stored.urls },
    select: REPLY_SELECT,
  })

  const preview = message ? (message.length > 120 ? `${message.slice(0, 117)}…` : message) : `${stored.urls.length} photo${stored.urls.length > 1 ? 's' : ''}`
  if (authorRole === 'REQUESTER') {
    // PR_APPROVAL* types open My Approvals on click (src/app/page.tsx). The manager who
    // actually rejected it hears too, should the PR's approver have changed since.
    const recipients = [...new Set([pr.approverEmployee?.userId, pr.rejectedById].filter((u): u is string => !!u && u !== session.user.id))]
    if (recipients.length) {
      const title = 'Reply on a rejected request'
      const text = `${reply.author.name ?? 'The requester'} replied on ${pr.prNumber}: ${preview}`
      await db.notification.createMany({ data: recipients.map(userId => ({ id: crypto.randomUUID(), userId, type: 'PR_APPROVAL_REPLY', title, body: text, requestId: id })) }).catch(() => {})
      sendPushToUsers(db, recipients, { title, body: text }).catch(console.error)
    }
  } else {
    await notifyRequester(db, id, {
      type: 'PR_REJECTION_REPLY',
      title: 'Your manager replied',
      body: `${reply.author.name ?? 'Your manager'} replied on ${pr.prNumber}: ${preview}`,
      skipUserId: session.user.id,
    })
  }

  emitTenantEvent(session.user.tenantId, 'purchasing-requests')
  emitTenantEvent(session.user.tenantId, 'my-approvals')
  return NextResponse.json(reply)
}
