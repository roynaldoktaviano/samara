import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { unavailableSalesUsers } from '@/lib/sales-availability'

// Sales reps a lead can be given to — the owner pickers on the Leads page (ADMIN / OWNER only; an
// OWNER's session role is ADMIN). Reps who have left (inactive / resigned) are left out: POST
// /api/leads/[id]/owner refuses them. Away / on leave stay pickable, labelled — an admin may
// deliberately park a lead with a rep who is back tomorrow.
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id || session.user.role !== 'ADMIN') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const users = await db.user.findMany({ where: { role: 'SALES' }, select: { id: true, name: true, email: true }, orderBy: { name: 'asc' } })
  const why = await unavailableSalesUsers(db, users.map(u => u.id))
  return NextResponse.json(
    users
      .filter(u => { const w = why.get(u.id); return w !== 'inactive' && w !== 'user not found' })
      .map(u => ({ id: u.id, name: u.name, email: u.email, status: (why.get(u.id) ?? null) as 'away' | 'on leave' | null })),
  )
}
