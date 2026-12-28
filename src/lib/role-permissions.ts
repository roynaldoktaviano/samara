import { navigationItems } from '@/lib/nav-items'
import { isHrModule, isOwnerAccount, roleMatches } from '@/lib/role-utils'
import type { Role } from '@prisma/client'

// Every assignable value of the Role enum (prisma/schema.prisma). Kept as a plain literal
// list (not read off the enum at runtime) so this file has no dependency on Prisma Client
// generation order.
export const ALL_ROLES: Role[] = [
  'SUPER_ADMIN', 'ADMIN', 'SALES', 'FINANCE', 'MARKETING', 'PURCHASING', 'WAREHOUSE', 'HR',
  'SALES_MARKETING', 'MARKETING_DIRECTOR', 'FINANCE_DIRECTOR', 'CREW', 'BOAT_CAPTAIN', 'CRUISE_DIRECTOR',
]
// OWNER is not in ALL_ROLES either: its session role is ADMIN, so ADMIN's row governs it, plus
// every People & HR module on top (modulesForSessionUser below).
// BOT is deliberately NOT in ALL_ROLES: it has no sidebar modules to toggle — its access is the
// fixed read-only whitelist in src/lib/bot-access.ts, enforced in middleware — so it stays off
// the Roles & Permissions screen where ticking modules for it would do nothing.

// ADMIN/SUPER_ADMIN can never lose access to these two modules, no matter what an override
// row says — otherwise an admin could accidentally lock every admin out of Roles &
// Permissions itself with no UI left to undo it.
const ALWAYS_ON: Partial<Record<Role, string[]>> = {
  ADMIN: ['users', 'roles'],
  SUPER_ADMIN: ['users', 'roles'],
  // How a Cruise Director asks Sales to bill an onboard extra — part of the job, never toggled off.
  CRUISE_DIRECTOR: ['my-service-requests'],
}

// Personal modules every login account gets regardless of role or admin override — e.g.
// "My Works" is a private to-do list, so there's nothing to restrict. "Recruitment Request"
// is gated by identity instead (only employees with direct reports see it in the sidebar).
// "Work Calendar" is company-wide (office working days, holidays, birthdays). "Loan Request"
// only ever touches the caller's own Employee record. "Drive" is each account's own file store.
const ALWAYS_ON_EVERY_ROLE = ['my-works', 'my-recruitment', 'my-purchase-requests', 'my-loans', 'work-calendar', 'my-drive']

/** Modules a role can never have unchecked (used to grey out those checkboxes client-side too). */
export function getForcedModules(role: Role): string[] {
  return [...ALWAYS_ON_EVERY_ROLE, ...(ALWAYS_ON[role] ?? [])]
}

/** The hardcoded fallback access list for a role — what it had before any admin override. */
export function defaultModulesForRole(role: string): string[] {
  return navigationItems.filter(item => roleMatches(role, item.roles)).map(item => item.id)
}

// People & HR (salaries, personal documents) is OWNER-only among admins: ADMIN's row can never
// carry an HR module, whatever an older override row saved.
const NEVER_ON: Partial<Record<Role, (moduleId: string) => boolean>> = {
  ADMIN: isHrModule,
  SUPER_ADMIN: isHrModule,
}

/** DB override (if any) merged with the always-on set, else the hardcoded default. */
// Menus merged into Contacts (Roy, 18 Dec 2026): an override row saved before then that ticks any
// of them gets Contacts, so no role loses access. The ids stay in the row (views inside Contacts).
export const CONTACTS_LEGACY_MODULES = ['leads', 'customers', 'marketing-subscribers', 'marketing-lead-magnet']

export function effectiveModulesFromOverride(role: Role, overrideModules: string[] | null): string[] {
  const saved = overrideModules ?? defaultModulesForRole(role)
  const withContacts = saved.some(m => CONTACTS_LEGACY_MODULES.includes(m)) ? [...saved, 'contacts'] : saved
  // Flywire Links is part of the Payments workflow (its button lives in Generate Invoice) —
  // whoever can open Payments gets it, so saved overrides from before it existed still show it.
  const withFlywire = withContacts.includes('payments') ? [...withContacts, 'finance-flywire'] : withContacts
  // Service Invoices (28 Dec 2026) belong to the booking/payment workflow — whoever can open
  // Bookings or Payments gets it, so override rows saved before it existed still show it.
  // Finance handles Additional Services invoices inside Payments (own tab) — the page is Sales'.
  const withServiceInvoices = withFlywire.includes('bookings') ? [...withFlywire, 'service-invoices'] : withFlywire
  const modules = withServiceInvoices
  const forced = getForcedModules(role)
  const blocked = NEVER_ON[role]
  return Array.from(new Set([...modules, ...forced])).filter(m => !blocked?.(m))
}

/** Every People & HR sidebar module. */
export function hrModuleIds(): string[] {
  return navigationItems.filter(item => isHrModule(item.id)).map(item => item.id)
}

/**
 * The sidebar modules for a logged-in user: their session role's modules, plus all of
 * People & HR for an OWNER account (or super admin in the ERP), whose session role is ADMIN.
 */
export async function modulesForSessionUser(
  db: ModuleAccessDb,
  user: { role?: string | null; accountRole?: string | null },
): Promise<string[]> {
  const modules = await getEffectiveModules(db, (user.role ?? '') as Role)
  return isOwnerAccount(user) ? Array.from(new Set([...modules, ...hrModuleIds()])) : modules
}

type ModuleAccessDb = {
  roleModuleAccess: {
    findUnique: (args: { where: { role: Role } }) => Promise<{ modules: string[] } | null>
  }
}

export async function getEffectiveModules(db: ModuleAccessDb, role: Role): Promise<string[]> {
  const row = await db.roleModuleAccess.findUnique({ where: { role } })
  return effectiveModulesFromOverride(role, row?.modules ?? null)
}
