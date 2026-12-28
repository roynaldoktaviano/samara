// Who may change bookings and their guests (status, deposit, discount, VAT, dates, guest PII,
// guest-form links). Mirrors the UI: Bookings and the Trip Calendar only offer edit controls to
// ADMIN and SALES (CalendarViewFixed canEdit). Goes through requireModuleAccess so a role an
// admin grants the Bookings or Deals module in Roles & Permissions is let in too.
import type { Session } from 'next-auth'
import type { Role } from '@prisma/client'
import { requireModuleAccess } from '@/lib/module-access'
import { getEffectiveModules } from '@/lib/role-permissions'
import { hrAccessRole, roleMatches } from '@/lib/role-utils'
import type { getDb } from '@/lib/get-db'

type Db = Awaited<ReturnType<typeof getDb>>

export const BOOKING_EDIT_MODULES = ['bookings', 'sales-pipeline']
export const BOOKING_EDIT_ROLES = ['ADMIN', 'SUPER_ADMIN', 'SALES']

export function requireBookingEditor() {
  return requireModuleAccess(BOOKING_EDIT_MODULES, BOOKING_EDIT_ROLES)
}

/**
 * Same rule as requireBookingEditor, as a yes/no for read routes that everyone may call but
 * that carry guest passport data (booking detail for the Trip Calendar, guest/customer reads).
 */
export async function hasBookingAccess(session: Session, db: Db): Promise<boolean> {
  const role = (session.user as { role?: string } | undefined)?.role ?? ''
  if (!role) return false
  if (roleMatches(hrAccessRole(session.user), BOOKING_EDIT_ROLES)) return true
  const modules = await getEffectiveModules(db as unknown as Parameters<typeof getEffectiveModules>[0], role as Role)
  return BOOKING_EDIT_MODULES.some(m => modules.includes(m))
}

/** Guest passport fields: hidden from, and never written by, roles without booking access. */
export const PASSPORT_FIELDS = ['passport', 'passportExpiry', 'passportImage'] as const

export function stripPassport<T extends object>(row: T): T {
  const copy = { ...row } as Record<string, unknown>
  for (const f of PASSPORT_FIELDS) delete copy[f]
  return copy as T
}
