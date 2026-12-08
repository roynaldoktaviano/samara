import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { parseTodoInput, referencedAssignees, notifyNewAssignees } from '@/lib/todo'
import { dealForTasks, dealTaskName, notifyTaskOwner, DEAL_TASK_INCLUDE } from '@/lib/deal-task'
import { emitTenantEvent } from '@/lib/realtime-bus'

// Tasks on one Sales Pipeline deal (Freshsales-style "Add task"). Every task on the deal is listed
// for whoever can open the deal; each one is an ordinary My Works task of its owner.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { id } = await params
  const deal = await dealForTasks(db, session.user.role ?? '', session.user.id, id)
  if (!deal) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const tasks = await db.todo.findMany({
    where: { dealId: id },
    orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { dueDate: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
    include: DEAL_TASK_INCLUDE,
  })
  return NextResponse.json({ tasks, deal: { id: deal.id, name: dealTaskName(deal), ownerId: deal.ownerId } })
}

// Body: title*, notes, taskType, outcome, dueDate* (YYYY-MM-DD), dueAt* (ISO), ownerId (default: me),
// assigneeIds (collaborators), status ('DONE' = "Mark as completed").
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { id } = await params
  const me = session.user.id
  const deal = await dealForTasks(db, session.user.role ?? '', me, id)
  if (!deal) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const body = await req.json().catch(() => ({})) as Record<string, unknown>
  if (!body.dueDate || !body.dueAt) return NextResponse.json({ error: 'Due date and time are required' }, { status: 400 })
  const parsed = parseTodoInput({
    title: body.title, notes: body.notes, taskType: body.taskType, outcome: body.outcome,
    dueDate: body.dueDate, dueAt: body.dueAt, assigneeIds: body.assigneeIds,
    status: body.status === 'DONE' ? 'DONE' : 'TODO',
  }, me)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  if (!parsed.data.title) return NextResponse.json({ error: 'Title is required' }, { status: 400 })

  const ownerId = typeof body.ownerId === 'string' && body.ownerId ? body.ownerId : me
  const owner = await db.user.findUnique({ where: { id: ownerId }, select: { id: true } })
  if (!owner) return NextResponse.json({ error: 'Unknown owner' }, { status: 400 })
  // The owner is on the task already — keep them out of the collaborators.
  if (Array.isArray(parsed.data.assigneeIds)) parsed.data.assigneeIds = parsed.data.assigneeIds.filter(u => u !== ownerId)
  const ids = referencedAssignees(parsed.data)
  if (ids.length && await db.user.count({ where: { id: { in: ids } } }) !== ids.length) {
    return NextResponse.json({ error: 'Unknown collaborator' }, { status: 400 })
  }

  const status = (parsed.data.status as string | undefined) ?? 'TODO'
  const first = await db.todo.findFirst({ where: { userId: ownerId, status: status as never }, orderBy: { sortOrder: 'asc' }, select: { sortOrder: true } })
  const todo = await db.todo.create({
    data: {
      ...(parsed.data as object),
      title: parsed.data.title as string,
      userId: ownerId,
      dealId: id,
      type: 'Sales Pipeline',
      sortOrder: (first?.sortOrder ?? 1) - 1,
    },
    include: DEAL_TASK_INCLUDE,
  })
  const name = dealTaskName(deal)
  await notifyTaskOwner(db, session.user, todo, name)
  if (todo.assigneeIds.length) await notifyNewAssignees(db, session.user, null, todo)
  emitTenantEvent(session.user.tenantId, 'my-works')
  return NextResponse.json({ task: todo }, { status: 201 })
}
