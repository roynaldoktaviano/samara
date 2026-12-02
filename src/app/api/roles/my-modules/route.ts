import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { modulesForSessionUser } from '@/lib/role-permissions'

// Used by the sidebar (src/app/page.tsx) to filter which modules the logged-in user's
// role can see — reads live from the DB rather than the session/JWT so a permission
// change an admin just saved shows up on the next page load, not after token refresh.
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!session.user.role) return NextResponse.json({ modules: [] })

  const db = await getDb(session)
  // OWNER accounts act as ADMIN + all of People & HR (see modulesForSessionUser).
  const modules = await modulesForSessionUser(db, session.user)
  return NextResponse.json({ modules })
}
