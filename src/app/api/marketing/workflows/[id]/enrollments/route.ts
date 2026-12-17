import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'

type Ctx = { params: Promise<{ id: string }> }
const PAGE = 50

// Enrollment History: who went in, where they are, why they left.
export async function GET(req: NextRequest, { params }: Ctx) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { id } = await params
  const q = req.nextUrl.searchParams
  const page = Math.max(1, Number(q.get('page')) || 1), search = q.get('q')?.trim(), status = q.get('status')
  const where: Prisma.WorkflowEnrollmentWhereInput = {
    workflowId: id, ...(status && { status }),
    ...(search && { OR: [{ name: { contains: search, mode: 'insensitive' } }, { email: { contains: search, mode: 'insensitive' } }] }),
  }
  const [total, rows] = await Promise.all([
    db.workflowEnrollment.count({ where }),
    db.workflowEnrollment.findMany({
      where, orderBy: { startedAt: 'desc' }, skip: (page - 1) * PAGE, take: PAGE,
      select: { id: true, name: true, email: true, isTest: true, status: true, stopReason: true, currentStepId: true, waitingStepId: true, nextRunAt: true, startedAt: true, finishedAt: true },
    }),
  ])
  return NextResponse.json({ total, pageSize: PAGE, rows })
}

/** { id } → takes one person out; they get nothing more from this workflow. */
export async function POST(req: NextRequest, { params }: Ctx) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { id } = await params
  const { id: enrollmentId } = await req.json().catch(() => ({}))
  if (typeof enrollmentId !== 'string') return NextResponse.json({ error: 'Missing id' }, { status: 400 })
  const { count } = await db.workflowEnrollment.updateMany({
    where: { id: enrollmentId, workflowId: id, status: 'ACTIVE' },
    data: { status: 'STOPPED', stopReason: `Removed by ${session.user.name ?? 'staff'}`, finishedAt: new Date(), wakeOnReply: false },
  })
  return count ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'They already left this workflow' }, { status: 409 })
}
