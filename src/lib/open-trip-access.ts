import { getServerSession, type Session } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { roleMatches } from '@/lib/role-utils'

// Roles that manage the Open Trip schedule (add / edit / delete / CSV import). Sales plan
// their own open trip dates, Marketing publishes them — both get the full module, same as
// ADMIN. Combined roles (SALES_MARKETING, MARKETING_DIRECTOR) pass via roleMatches aliases.
// Keep in sync with the 'open-trips' entry in src/lib/nav-items.ts.
export const OPEN_TRIP_EDITOR_ROLES = ['ADMIN', 'SALES', 'MARKETING'] as const

export function canEditOpenTrips(session: Session | null): boolean {
  const user = session?.user as { id?: string; role?: string; isSuperAdmin?: boolean } | undefined
  if (!user?.id) return false
  if (user.isSuperAdmin === true) return true
  return roleMatches(user.role, OPEN_TRIP_EDITOR_ROLES)
}

/** The session when it may change the Open Trip schedule, else null (→ 403). */
export async function requireOpenTripEditor(): Promise<Session | null> {
  const session = await getServerSession(authOptions)
  return canEditOpenTrips(session) ? session : null
}

/** ActivityLog fields for the acting user. */
export function activityActor(session: Session) {
  const u = session.user as { id: string; name?: string | null; email?: string | null; role?: string }
  return { userId: u.id, userName: u.name || u.email || 'Unknown', userRole: u.role ?? '' }
}
