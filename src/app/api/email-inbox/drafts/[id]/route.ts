import { NextRequest, NextResponse } from 'next/server'
import { chatInboxRole } from '@/lib/role-utils'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

// Discard a draft — only its author can.
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = chatInboxRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { id } = await params
  const db = await getDb(session)
  await db.emailDraft.deleteMany({ where: { id, userId: session.user.id } })
  return NextResponse.json({ ok: true })
}
