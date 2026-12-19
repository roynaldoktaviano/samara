import type { PrismaClient } from '@prisma/client'
import { normalizeEmail } from './contact-identity'

/**
 * One person, one Contact (Roy, 19 Dec 2026). Freshsales holds duplicate contacts (the same email
 * imported two or three times) and a person can reach us twice before anyone notices, so the ERP
 * keeps several Lead / Customer rows of one person. They are NOT merged in the database — the
 * Freshsales sync re-creates its contact ↔ lead pairs — but shown as one person: one row in
 * Contacts (src/lib/contacts-list.ts mirrors these rules in SQL — change both together) and every
 * record on the Contact profile (src/lib/contact-person.ts).
 *
 * Leads (people who enquired):
 *  - the same real email → the same person (whatever the name: it's the address they wrote from)
 *  - the same E.164 phone → the same person when the names match, or when one of them has no
 *    real email (the identity rule of src/lib/contact-identity.ts: email first, else phone)
 * Guests (Customer) share an email / phone with family and travel companions (a booker's address
 * is copied onto every passenger), so a guest is only the same person with the same email or phone
 * AND the same name.
 */

// Addresses sales type when a person has none — never an identity.
const PLACEHOLDER_EMAIL = /@(nohaveemail|noemail|example)\.com$/
export const PLACEHOLDER_EMAIL_SQL = `'@(nohaveemail|noemail|example)\\.com$'`

/** Normalised email, or null for a missing / invalid / placeholder address. */
export function personEmailKey(raw: string | null | undefined): string | null {
  const e = normalizeEmail(raw)
  return e && !PLACEHOLDER_EMAIL.test(e) ? e : null
}

/** Letters of the name, lowercase, words sorted — "Ben hareth Ilhem" = "ilhem ben hareth". */
export function personNameKey(name: string | null | undefined): string {
  return (name ?? '').toLowerCase().replace(/[^\p{L}\s]/gu, '').split(/\s+/).filter(Boolean).sort().join(' ')
}

/** SQL twins of the two keys above, for a column expression. */
export const emailKeySql = (col: string) =>
  `(CASE WHEN lower(trim(${col})) ~ '^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$' AND lower(trim(${col})) !~ ${PLACEHOLDER_EMAIL_SQL} THEN lower(trim(${col})) END)`
export const nameKeySql = (col: string) =>
  `array_to_string(ARRAY(SELECT t FROM unnest(regexp_split_to_array(lower(regexp_replace(coalesce(${col}, ''), '[^[:alpha:][:space:]]', '', 'g')), '\\s+')) t WHERE t <> '' ORDER BY t), ' ')`

type PersonRow = { id: string; name: string; email: string | null; phoneE164: string | null }

const sameLead = (a: PersonRow, b: PersonRow) => {
  const ea = personEmailKey(a.email), eb = personEmailKey(b.email)
  if (ea && ea === eb) return true
  if (!a.phoneE164 || a.phoneE164 !== b.phoneE164) return false
  const na = personNameKey(a.name)
  return !ea || !eb || (!!na && na === personNameKey(b.name))
}

const sameGuest = (a: PersonRow, b: PersonRow) => {
  const na = personNameKey(a.name)
  if (!na || na !== personNameKey(b.name)) return false
  const ea = personEmailKey(a.email)
  return (!!ea && ea === personEmailKey(b.email)) || (!!a.phoneE164 && a.phoneE164 === b.phoneE164)
}

/** Grow the group of `start` over rows linked by `same` (two hops of lookups are plenty). */
async function grow(start: PersonRow, same: (a: PersonRow, b: PersonRow) => boolean, fetch: (emails: string[], phones: string[]) => Promise<PersonRow[]>) {
  const group = new Map([[start.id, start]])
  const seenE = new Set<string>(), seenP = new Set<string>()
  for (let hop = 0; hop < 3; hop++) {
    const emails = [...group.values()].map(r => personEmailKey(r.email)).filter((e): e is string => !!e && !seenE.has(e))
    const phones = [...group.values()].map(r => r.phoneE164).filter((p): p is string => !!p && !seenP.has(p))
    if (!emails.length && !phones.length) break
    emails.forEach(e => seenE.add(e)); phones.forEach(p => seenP.add(p))
    const found = await fetch(emails, phones)
    let added = true
    while (added) {
      added = false
      for (const r of found) {
        if (group.has(r.id)) continue
        if ([...group.values()].some(g => same(g, r))) { group.set(r.id, r); added = true }
      }
    }
  }
  group.delete(start.id)
  return [...group.values()]
}

const byEmailOrPhone = (emails: string[], phones: string[]) => [
  ...emails.map(e => ({ email: { equals: e, mode: 'insensitive' as const } })),
  ...(phones.length ? [{ phoneE164: { in: phones } }] : []),
]

/** Other live leads of the same person that aren't tied to a guest (the guest groups those itself). */
export async function sameLeadPerson(db: PrismaClient, lead: PersonRow): Promise<string[]> {
  const rows = await grow(lead, sameLead, (emails, phones) => db.lead.findMany({
    where: { deletedAt: null, customerId: null, OR: byEmailOrPhone(emails, phones) },
    select: { id: true, name: true, email: true, phoneE164: true },
    take: 50,
  }))
  return rows.map(r => r.id)
}

/** Other live guest profiles of the same person (same name + same email / phone). */
export async function sameGuestPerson(db: PrismaClient, guest: PersonRow): Promise<string[]> {
  const rows = await grow(guest, sameGuest, (emails, phones) => db.customer.findMany({
    where: { deletedAt: null, OR: byEmailOrPhone(emails, phones) },
    select: { id: true, name: true, email: true, phoneE164: true },
    take: 50,
  }))
  return rows.map(r => r.id)
}
