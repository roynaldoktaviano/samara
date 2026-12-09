import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'

// Lead Magnet › Sent log: every auto email (sent / failed / skipped), newest first.
export async function GET(req: NextRequest) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const page = Math.max(1, parseInt(req.nextUrl.searchParams.get('page') ?? '1') || 1)
  const status = req.nextUrl.searchParams.get('status')
  const where = status === 'SENT' || status === 'FAILED' || status === 'SKIPPED' ? { status } : status === 'REPLIED' ? { repliedAt: { not: null } } : {}
  const [rows, total] = await Promise.all([
    db.leadMagnetSend.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * 50, take: 50 }),
    db.leadMagnetSend.count({ where }),
  ])
  return NextResponse.json({ rows, total })
}
