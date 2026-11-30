import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

const ROLES = ['ADMIN', 'SUPER_ADMIN', 'MARKETING', 'MARKETING_DIRECTOR']

// One run of the Sheet Sync Log with every row it wrote (src/lib/sheet-sync-log.ts).
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !ROLES.includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { id } = await params
  const db = await getDb(session)
  const run = await db.sheetSyncRun.findUnique({
    where: { id },
    include: { rows: { orderBy: [{ tab: 'asc' }, { conversionTime: 'asc' }] } },
  })
  if (!run) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json(run)
}
