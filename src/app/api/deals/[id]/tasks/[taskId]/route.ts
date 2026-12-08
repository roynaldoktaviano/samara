import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import {
  parseTodoInput, restrictToProgress, referencedAssignees, notifyNewAssignees, notifyTaskCompleted,
  followDueDay, attachmentsOf, deleteTodoFiles,
} from '@/lib/todo'
import { dealForTasks, dealTaskName, canEditDealTask, notifyTaskOwner, DEAL_TASK_INCLUDE } from '@/lib/deal-task'
import { emitTenantEvent } from '@/lib/realtime-bus'

type Ctx = { params: Promise<{ id: string; taskId: string }> }

// Edit a deal task from the Sales Pipeline. Full edit (owner included): the task's owner, an admin
// or the deal's owner — see canEditDealTask. A collaborator only updates progress (status, due,
// outcome). Anyone else who can open the deal sees the task read-only.
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { id, taskId } = await params
  const me = session.user.id
  const role = session.user.role ?? ''
  const deal = await dealForTasks(db, role, me, id)
  if (!deal) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const existing = await db.todo.findFirst({ where: { id: taskId, dealId: id } })
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const full = canEditDealTask(role, me, existing, deal)
  if (!full && !existing.assigneeIds.includes(me)) return NextResponse.json({ error: 'Only the task owner, the deal owner or an admin can change this task' }, { status: 403 })

  const raw = await req.json().catch(() => ({})) as Record<string, unknown>
  const picked: Record<string, unknown> = {}
  for (const k of ['title', 'notes', 'taskType', 'outcome', 'dueDate', 'dueAt', 'assigneeIds', 'status']) if (k in raw) picked[k] = raw[k]
  const body = full ? picked : restrictToProgress(picked, existing, me)
  const parsed = parseTodoInput(body, me, existing)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  followDueDay(parsed.data, existing)
  if ('dueDate' in parsed.data && !parsed.data.dueDate) return NextResponse.json({ error: 'Due date is required' }, { status: 400 })

  // Owner change (full edit only)
  let ownerId = existing.userId
  if (full && typeof raw.ownerId === 'string' && raw.ownerId && raw.ownerId !== existing.userId) {
    if (!await db.user.findUnique({ where: { id: raw.ownerId }, select: { id: true } })) return NextResponse.json({ error: 'Unknown owner' }, { status: 400 })
    ownerId = raw.ownerId
    parsed.data.userId = ownerId
  }
  if (Array.isArray(parsed.data.assigneeIds)) {
    parsed.data.assigneeIds = parsed.data.assigneeIds.filter(u => u !== ownerId)
    const known = new Set(existing.assigneeIds)
    const ids = referencedAssignees(parsed.data).filter(i => !known.has(i))
    if (ids.length && await db.user.count({ where: { id: { in: ids } } }) !== ids.length) {
      return NextResponse.json({ error: 'Unknown collaborator' }, { status: 400 })
    }
  }

  const todo = await db.todo.update({ where: { id: taskId }, data: parsed.data, include: DEAL_TASK_INCLUDE })
  if (ownerId !== existing.userId) await notifyTaskOwner(db, session.user, todo, dealTaskName(deal))
  if ('assigneeIds' in parsed.data) await notifyNewAssignees(db, session.user, existing, todo)
  if (existing.status !== 'DONE' && todo.status === 'DONE') await notifyTaskCompleted(db, session.user, todo)
  emitTenantEvent(session.user.tenantId, 'my-works')
  return NextResponse.json({ task: todo })
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { id, taskId } = await params
  const me = session.user.id
  const role = session.user.role ?? ''
  const deal = await dealForTasks(db, role, me, id)
  if (!deal) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const existing = await db.todo.findFirst({ where: { id: taskId, dealId: id }, select: { userId: true, attachments: true } })
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!canEditDealTask(role, me, existing, deal)) return NextResponse.json({ error: 'Only the task owner, the deal owner or an admin can delete this task' }, { status: 403 })

  const comments = await db.todoActivity.findMany({ where: { todoId: taskId, kind: 'COMMENT' }, select: { attachments: true } })
  await db.todo.delete({ where: { id: taskId } })
  await deleteTodoFiles([...attachmentsOf(existing.attachments), ...comments.flatMap(c => attachmentsOf(c.attachments))])
  emitTenantEvent(session.user.tenantId, 'my-works')
  return NextResponse.json({ ok: true })
}
