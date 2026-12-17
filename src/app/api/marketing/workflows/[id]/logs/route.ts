import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'

const PAGE = 50

// Execution Logs: every step that ran, newest first.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { id } = await params
  const q = req.nextUrl.searchParams
  const page = Math.max(1, Number(q.get('page')) || 1), search = q.get('q')?.trim(), status = q.get('status')
  const where: Prisma.WorkflowLogWhereInput = {
    workflowId: id, ...(status && { status }),
    ...(search && { enrollment: { OR: [{ name: { contains: search, mode: 'insensitive' } }, { email: { contains: search, mode: 'insensitive' } }] } }),
  }
  const [total, rows] = await Promise.all([
    db.workflowLog.count({ where }),
    db.workflowLog.findMany({
      where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * PAGE, take: PAGE,
      select: { id: true, stepId: true, stepType: true, status: true, message: true, openedAt: true, clickedAt: true, bouncedAt: true, createdAt: true, enrollment: { select: { name: true, email: true, isTest: true } } },
    }),
  ])
  return NextResponse.json({ total, pageSize: PAGE, rows })
}
