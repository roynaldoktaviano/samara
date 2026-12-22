import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'
import { runWorkflowTest } from '@/lib/workflow-engine'
import { readSteps, workflowProblems } from '@/lib/workflow-def'

export const maxDuration = 120

/** { to, name?, branch: 'yes' | 'no' } → sends the saved workflow's emails to `to` right now. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { id } = await params
  const body = await req.json().catch(() => ({}))
  const to = typeof body.to === 'string' ? body.to.trim() : ''
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return NextResponse.json({ error: 'Fill in a valid email address' }, { status: 400 })
  const wf = await db.workflow.findUnique({ where: { id } })
  if (!wf) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const problem = workflowProblems(null, readSteps(wf.steps)).find(p => p.stepId !== 'trigger')
  if (problem) return NextResponse.json({ error: `Finish the steps first: ${problem.message.toLowerCase()}` }, { status: 400 })
  const tenantId = (session.user as { tenantId?: string }).tenantId
  if (!tenantId) return NextResponse.json({ error: 'No tenant on this session' }, { status: 400 })
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 120) : null
  return NextResponse.json({ results: await runWorkflowTest(db, tenantId, wf, { to, name, branch: body.branch === 'yes' ? 'yes' : 'no' }) })
}
