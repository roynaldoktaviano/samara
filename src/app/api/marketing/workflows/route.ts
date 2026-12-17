import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { getDb } from '@/lib/get-db'
import { logActivity } from '@/lib/activity'
import { marketingSession } from '@/lib/marketing-auth'
import { readSettings, readSteps, readTrigger, countSteps } from '@/lib/workflow-def'

// Marketing › Workflows: the list, and creating one (always as a draft — publishing is PUT [id]).
export async function GET() {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const [workflows, people, emails] = await Promise.all([
    db.workflow.findMany({ orderBy: { updatedAt: 'desc' } }),
    db.workflowEnrollment.groupBy({ by: ['workflowId', 'status'], where: { isTest: false }, _count: true }),
    db.workflowLog.groupBy({ by: ['workflowId'], where: { stepType: 'EMAIL', status: 'SENT', enrollment: { isTest: false } }, _count: true }),
  ])
  return NextResponse.json(workflows.map(w => {
    const mine = people.filter(p => p.workflowId === w.id)
    return {
      id: w.id, name: w.name, status: w.status, trigger: readTrigger(w.trigger), stepCount: countSteps(readSteps(w.steps)),
      createdByName: w.createdByName, updatedAt: w.updatedAt,
      enrolled: mine.reduce((n, p) => n + p._count, 0), inside: mine.find(p => p.status === 'ACTIVE')?._count ?? 0,
      emailsSent: emails.find(e => e.workflowId === w.id)?._count ?? 0,
    }
  }))
}

export async function POST(req: NextRequest) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const body = await req.json().catch(() => ({}))
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : ''
  if (!name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })
  const trigger = readTrigger(body.trigger)
  const by = session.user.name ?? session.user.email ?? 'Unknown'
  const w = await db.workflow.create({
    data: {
      name, createdById: session.user.id, createdByName: by,
      ...(trigger && { trigger: trigger as unknown as Prisma.InputJsonValue }),
      steps: readSteps(body.steps) as unknown as Prisma.InputJsonValue,
      settings: readSettings(body.settings) as unknown as Prisma.InputJsonValue,
    },
    select: { id: true },
  })
  logActivity({ userId: session.user.id, userName: by, userRole: (session.user as { role?: string }).role ?? '', action: 'CREATE', entity: 'Workflow', entityId: w.id, detail: `Create workflow: ${name}` }, db).catch(() => {})
  return NextResponse.json(w, { status: 201 })
}
