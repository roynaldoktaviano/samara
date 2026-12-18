// Combined roles (a user who does the work of two divisions) don't get their own separate
// permission set — they're treated as satisfying every check either underlying role would.
// Add new combos here rather than sprinkling role literals through every route/component.
const ROLE_ALIASES: Record<string, string[]> = {
  SALES_MARKETING: ['SALES', 'MARKETING'],
  MARKETING_DIRECTOR: ['MARKETING'],
  FINANCE_DIRECTOR: ['PURCHASING', 'FINANCE', 'HR'],
  // This tenant's HR account also handles Purchasing day-to-day — the sidebar was
  // already opened up to every purchasing-* module via Roles & Permissions, but each
  // purchasing API route checks its own hardcoded ALLOWED list (independent of that
  // sidebar override), so HR still got 401s and every purchasing page rendered empty.
  HR: ['PURCHASING'],
  // OWNER = ADMIN + the People & HR menu (salaries, personal documents). Plain ADMIN no longer
  // gets HR — see hrAccessRole below. In the session an OWNER acts as ADMIN everywhere
  // (effectiveSessionRole), this alias only matters where the raw/HR-gate role 'OWNER' is checked.
  OWNER: ['ADMIN', 'HR', 'PURCHASING'],
}

/** True if `userRole` is directly in `allowed`, or is a combined role that includes one that is. */
export function roleMatches(userRole: string | null | undefined, allowed: readonly string[]): boolean {
  if (!userRole) return false
  if (allowed.includes(userRole)) return true
  return (ROLE_ALIASES[userRole] ?? []).some(r => allowed.includes(r))
}

/**
 * The role a session acts with. SUPER_ADMIN inside a tenant ERP (a super admin who came in via
 * Super Admin → "Open ERP", see src/lib/super-admin-enter.ts) has exactly ADMIN's access: same
 * sidebar modules (ADMIN's Roles & Permissions row), same API and button gates. Mapping it here,
 * once, covers every check in the app instead of adding SUPER_ADMIN to each list. The central
 * super admin session (isSuperAdmin, no tenant) keeps SUPER_ADMIN for the dashboard.
 */
export function effectiveSessionRole(role: string, isCentralSuperAdmin?: boolean): string {
  if (role === 'OWNER') return 'ADMIN'
  return role === 'SUPER_ADMIN' && !isCentralSuperAdmin ? 'ADMIN' : role
}

// ── People & HR confidentiality ────────────────────────────────────────────────────────────
// HR holds salaries and personal documents, so ADMIN sees every menu EXCEPT HR. Only OWNER
// accounts (and a super admin inside the ERP) plus the HR-type roles (HR, FINANCE_DIRECTOR,
// and FINANCE for Payroll/Loans) get in. An OWNER's session role is 'ADMIN' (so every other
// admin check keeps working); its account role stays on session.user.accountRole.

type SessionUserLike = { role?: string | null; accountRole?: string | null } | null | undefined

/** True for OWNER accounts and a super admin inside a tenant ERP — admins who may see HR. */
export function isOwnerAccount(user: SessionUserLike): boolean {
  const account = user?.accountRole ?? user?.role
  return account === 'OWNER' || account === 'SUPER_ADMIN'
}

/**
 * The role to check HR gates with: 'OWNER' for owner-level accounts, the session role otherwise.
 * HR gates list 'OWNER' (never 'ADMIN'), so a plain ADMIN is refused while an OWNER — who is
 * aliased to ADMIN + HR — also passes any ADMIN check further down the same route.
 */
export function hrAccessRole(user: SessionUserLike): string {
  return isOwnerAccount(user) ? 'OWNER' : (user?.role ?? '')
}

/** Default allow-list for HR screens/APIs. Deliberately no 'ADMIN' (see above). */
export const HR_ACCESS_ROLES = ['OWNER', 'HR'] as const

/** Sidebar modules that belong to People & HR (personal "My …" pages are not included). */
export function isHrModule(moduleId: string): boolean {
  return moduleId.startsWith('hr-')
}

/**
 * Roles a plain ADMIN may not hand out or manage (create/edit/delete/reset password) in Users,
 * because each of them can open HR data — otherwise an admin could promote themselves (or a
 * spare account) and read salaries anyway. Owners can manage them.
 */
export const HR_PRIVILEGED_ROLES = ['OWNER', 'HR', 'FINANCE', 'FINANCE_DIRECTOR'] as const

/**
 * For DB lookups of users by role (notification recipients, pickers): wherever ADMIN accounts
 * are meant, OWNER accounts (stored as role OWNER) are meant too.
 */
export function withOwnerRole<T extends string>(roles: readonly T[]): T[] {
  return roles.includes('ADMIN' as T) && !roles.includes('OWNER' as T) ? [...roles, 'OWNER' as T] : [...roles]
}

/**
 * The role used for the shared Chat inbox (WhatsApp / Instagram / Messenger / Email): roles
 * that oversee the whole inbox act as ADMIN there (see every chat, filter by rep, reassign),
 * everyone else keeps their own role (SALES = own + unassigned chats). The chat API routes
 * only know ADMIN/SALES, so mapping here keeps them from 401-ing those roles.
 */
const CHAT_ADMIN_ROLES = ['MARKETING_DIRECTOR']
export function chatRole(role: string | null | undefined): string {
  return role && CHAT_ADMIN_ROLES.includes(role) ? 'ADMIN' : role ?? ''
}

/**
 * chatRole for the inbox itself (chat lists, threads, send, badges): a combined Sales & Marketing
 * account (Dwi) is a sales rep there — own + unassigned chats. With plain chatRole every chat API
 * 401'd them: the Chat menu showed, the list stayed empty (Roy, 18 Dec 2026). Lead / deal routes
 * keep chatRole, where SALES_MARKETING keeps its all-leads access.
 */
const CHAT_SALES_ROLES = ['SALES_MARKETING']
export function chatInboxRole(role: string | null | undefined): string {
  return role && CHAT_SALES_ROLES.includes(role) ? 'SALES' : chatRole(role)
}
