import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import { marketingSession } from '@/lib/marketing-auth'
import { readSettings, readSteps, readTrigger, walkSteps, workflowProblems } from '@/lib/workflow-def'

type Ctx = { params: Promise<{ id: string }> }

export async function GET(_req: NextRequest, { params }: Ctx) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { id } = await params
  const w = await db.workflow.findUnique({ where: { id } })
  if (!w) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const real = { workflowId: id, enrollment: { isTest: false } }
  const [people, waiting, ran, opened, clicked] = await Promise.all([
    db.workflowEnrollment.groupBy({ by: ['status'], where: { workflowId: id, isTest: false }, _count: true }),
    db.workflowEnrollment.groupBy({ by: ['currentStepId'], where: { workflowId: id, isTest: false, status: 'ACTIVE' }, _count: true }),
    db.workflowLog.groupBy({ by: ['stepId', 'status'], where: real, _count: true }),
    db.workflowLog.groupBy({ by: ['stepId'], where: { ...real, OR: [{ openedAt: { not: null } }, { clickedAt: { not: null } }] }, _count: true }),
    db.workflowLog.groupBy({ by: ['stepId'], where: { ...real, clickedAt: { not: null } }, _count: true }),
  ])
  const steps: Record<string, { here: number; done: number; skipped: number; failed: number; opened: number; clicked: number }> = {}
  const at = (k: string) => (steps[k] ??= { here: 0, done: 0, skipped: 0, failed: 0, opened: 0, clicked: 0 })
  for (const r of waiting) if (r.currentStepId) at(r.currentStepId).here += r._count
  for (const r of ran) at(r.stepId)[r.status === 'FAILED' ? 'failed' : r.status === 'SKIPPED' ? 'skipped' : 'done'] += r._count
  for (const r of opened) at(r.stepId).opened = r._count
  for (const r of clicked) at(r.stepId).clicked = r._count
  return NextResponse.json({
    id: w.id, name: w.name, status: w.status, trigger: readTrigger(w.trigger), steps: readSteps(w.steps), settings: readSettings(w.settings), updatedAt: w.updatedAt,
    stats: {
      people: Object.fromEntries(people.map(p => [p.status, p._count])),
      steps,
    },
  })
}

// Saves the definition and / or publishes it. A published workflow must be complete: an incomplete
// save of one is refused, so people never walk into a half-built step.
export async function PUT(req: NextRequest, { params }: Ctx) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { id } = await params
  const body = await req.json().catch(() => ({}))
  const cur = await db.workflow.findUnique({ where: { id } })
  if (!cur) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (body.baseUpdatedAt && new Date(body.baseUpdatedAt).getTime() !== cur.updatedAt.getTime()) {
    return NextResponse.json({ error: 'Someone else changed this workflow in the meantime. Reload the page before saving.' }, { status: 409 })
  }

  const name = body.name === undefined ? cur.name : typeof body.name === 'string' ? body.name.trim().slice(0, 120) : ''
  if (!name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })
  const trigger = readTrigger(body.trigger === undefined ? cur.trigger : body.trigger)
  const steps = readSteps(body.steps === undefined ? cur.steps : body.steps)
  const settings = readSettings(body.settings === undefined ? cur.settings : body.settings)
  const status = body.status === 'ACTIVE' || body.status === 'DRAFT' ? body.status : cur.status

  if (status === 'ACTIVE') {
    const problems = workflowProblems(trigger, steps)
    if (problems.length) return NextResponse.json({ error: `Not ready to publish: ${problems[0].message.toLowerCase()}`, problems }, { status: 400 })
    const used = new Set<string>()
    walkSteps(steps, s => { if (s.templateId) used.add(s.templateId) })
    const found = await db.emailTemplate.count({ where: { id: { in: [...used] } } })
    if (found < used.size) return NextResponse.json({ error: 'Not ready to publish: an email uses a template that was deleted' }, { status: 400 })
  }

  // The trigger counts from the moment it goes live — or is swapped for another one
  const restart = status === 'ACTIVE' && (cur.status !== 'ACTIVE' || JSON.stringify(readTrigger(cur.trigger)) !== JSON.stringify(trigger))
  const { count } = await db.workflow.updateMany({
    where: { id, updatedAt: cur.updatedAt },
    data: {
      name, status, ...(trigger && { trigger: trigger as unknown as Prisma.InputJsonValue }),
      steps: steps as unknown as Prisma.InputJsonValue, settings: settings as unknown as Prisma.InputJsonValue,
      ...(restart && { activatedAt: new Date() }),
    },
  })
  if (!count) return NextResponse.json({ error: 'Someone else changed this workflow in the meantime. Reload the page before saving.' }, { status: 409 })
  const w = await db.workflow.findUniqueOrThrow({ where: { id }, select: { updatedAt: true, status: true } })
  logActivity({
    userId: session.user.id, userName: session.user.name ?? session.user.email ?? 'Unknown', userRole: (session.user as { role?: string }).role ?? '',
    action: 'UPDATE', entity: 'Workflow', entityId: id,
    detail: `${status !== cur.status ? (status === 'ACTIVE' ? 'Publish' : 'Unpublish') : 'Update'} workflow: ${name}`,
  }, db).catch(() => {})
  return NextResponse.json(w)
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { id } = await params
  const w = await db.workflow.delete({ where: { id }, select: { name: true } }).catch(() => null)
  if (!w) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  logActivity({ userId: session.user.id, userName: session.user.name ?? session.user.email ?? 'Unknown', userRole: (session.user as { role?: string }).role ?? '', action: 'DELETE', entity: 'Workflow', entityId: id, detail: `Delete workflow: ${w.name}` }, db).catch(() => {})
  return NextResponse.json({ ok: true })
}
