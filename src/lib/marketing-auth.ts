import { getServerSession, type Session } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { roleMatches } from '@/lib/role-utils'

export const MARKETING_ROLES = ['ADMIN', 'MARKETING', 'SUPER_ADMIN'] as const

/** Session of an Admin / Marketing user, else null (same gate as the other Marketing APIs). */
export async function marketingSession(): Promise<Session | null> {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  return session?.user?.id && roleMatches(role, MARKETING_ROLES) ? session : null
}
