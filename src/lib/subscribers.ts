import type { Prisma, PrismaClient } from '@prisma/client'
import { normalizeEmail } from '@/lib/contact-identity'

// Marketing › Subscribers (Roy + marketing brief, 9 Dec 2026). One row per email address
// (NewsletterSubscriber, unique email = no duplicates), with:
//   brand          — from the site / form the person signed up on (hidden "brand" field wins)
//   subscribedAt   — subscribe date; category New / Old is ROLLING off it (never stored):
//                    New = subscribed less than 6 months ago, Old = 6 months or more
//   source         — NEWSLETTER (sign-up form) | LEAD_MAGNET | FORM (enquiry form + updates box) | IMPORT | MANUAL
//   consent        — what they agreed to; unsubscribed = status UNSUBSCRIBED or in EmailUnsubscribe
//   isJunk         — test / disposable / malformed addresses: kept for the record, never exported / mailed

export const SUBSCRIBER_BRANDS = ['SAMARA', 'MISCHIEF', 'OTIUM', 'SILOINA', 'FLORES_RUNAWAY'] as const
export type SubscriberBrand = (typeof SUBSCRIBER_BRANDS)[number]
export const SUBSCRIBER_BRAND_LABEL: Record<SubscriberBrand, string> = {
  SAMARA: 'Samara', MISCHIEF: 'Mischief', OTIUM: 'Otium', SILOINA: 'Siloina', FLORES_RUNAWAY: 'Flores Runaway',
}

export const SUBSCRIBER_SOURCES = ['NEWSLETTER', 'LEAD_MAGNET', 'FORM', 'IMPORT', 'MANUAL'] as const
export type SubscriberSource = (typeof SUBSCRIBER_SOURCES)[number]
export const SUBSCRIBER_SOURCE_LABEL: Record<SubscriberSource, string> = {
  NEWSLETTER: 'Newsletter form', LEAD_MAGNET: 'Lead magnet', FORM: 'Enquiry form', IMPORT: 'Import', MANUAL: 'Manual',
}

export type SubscriberCategory = 'NEW' | 'OLD'
export const NEW_SUBSCRIBER_MONTHS = 6

/** Start of the "New" window: subscribed on/after this = New, before = Old. */
export function newSubscriberCutoff(now = new Date()): Date {
  const d = new Date(now)
  d.setMonth(d.getMonth() - NEW_SUBSCRIBER_MONTHS)
  return d
}

export function subscriberCategory(subscribedAt: Date, now = new Date()): SubscriberCategory {
  return subscribedAt >= newSubscriberCutoff(now) ? 'NEW' : 'OLD'
}

/** "otium" / "Flores Runaway" / "SAMARA" → a SubscriberBrand, null when it names none. */
export function parseSubscriberBrand(raw: string | null | undefined): SubscriberBrand | null {
  const t = (raw ?? '').toLowerCase().replace(/[^a-z]/g, '')
  if (!t) return null
  if (t.includes('flores') || t.includes('runaway')) return 'FLORES_RUNAWAY'
  if (t.includes('siloina')) return 'SILOINA'
  if (t.includes('otium')) return 'OTIUM'
  if (t.includes('mischief')) return 'MISCHIEF'
  if (t.includes('samara')) return 'SAMARA'
  return null
}

// Addresses that are never a real subscriber. Deliberately short: anything doubtful stays in.
const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com', 'guerrillamail.com', 'guerrillamail.net', '10minutemail.com', 'tempmail.com', 'temp-mail.org',
  'yopmail.com', 'trashmail.com', 'sharklasers.com', 'getnada.com', 'dispostable.com', 'maildrop.cc', 'throwawaymail.com',
  'fakeinbox.com', 'mailnesia.com', 'mintemail.com', 'spamgourmet.com', 'emailondeck.com', 'mohmal.com',
])
const TEST_DOMAINS = new Set(['example.com', 'example.org', 'example.net', 'test.com', 'test.test', 'email.com', 'domain.com', 'mail.test'])

/** Why an address is junk (test / disposable / malformed), or null for a usable one. */
export function subscriberJunkReason(email: string): string | null {
  const e = email.trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(e)) return 'Malformed address'
  const [local, domain] = e.split('@')
  if (DISPOSABLE_DOMAINS.has(domain)) return 'Disposable domain'
  if (TEST_DOMAINS.has(domain)) return 'Test domain'
  if (/^(test|testing|asdf|qwerty|aaa+|xxx+|abc|noreply|no-reply|donotreply)\d*$/.test(local)) return 'Test address'
  return null
}

export interface SubscribeInput {
  email: string
  name?: string | null
  brand?: SubscriberBrand | null
  source: SubscriberSource
  /** false = signed up for something else (a lead-magnet PDF) without ticking the updates box:
   * kept in the list, never mailed / exported. Default true. */
  consent?: boolean
  consentText?: string | null
  subscribedAt?: Date | null
  website?: string | null
  pageUrl?: string | null
  formId?: string | null
  rawPayload?: Prisma.InputJsonValue | null
}

/**
 * Adds (or refreshes) one subscriber. Already subscribed → only empty fields are filled; the
 * consent only ever goes up (a later sign-up without the box doesn't withdraw an earlier yes); the
 * subscribe date and source stay (so a person doesn't jump back to "New" by signing up twice).
 * A person who had unsubscribed and opts in again explicitly is subscribed again from today, and
 * their global unsubscribe (EmailUnsubscribe) is lifted. A lead with this address becomes
 * SUBSCRIBED too. Returns null for an address that isn't one.
 */
export async function upsertSubscriber(db: PrismaClient | Prisma.TransactionClient, input: SubscribeInput): Promise<{ id: string; created: boolean } | null> {
  const email = normalizeEmail(input.email)
  if (!email) return null
  const now = new Date()
  const junk = subscriberJunkReason(email)
  const name = input.name?.trim() || null
  const consent = input.consent !== false
  const existing = await db.newsletterSubscriber.findUnique({ where: { email }, select: { id: true, name: true, brand: true, status: true, consent: true, website: true, pageUrl: true, formId: true, consentText: true } })

  if (!existing) {
    const created = await db.newsletterSubscriber.create({
      data: {
        email, name, brand: input.brand ?? null, source: input.source,
        subscribedAt: input.subscribedAt ?? now, consent, consentText: input.consentText?.slice(0, 500) || null,
        website: input.website || null, pageUrl: input.pageUrl || null, formId: input.formId || null,
        isJunk: !!junk, junkReason: junk, rawPayload: input.rawPayload ?? undefined,
      },
      select: { id: true },
    })
    if (consent) {
      await db.emailUnsubscribe.deleteMany({ where: { email: { equals: email, mode: 'insensitive' } } })
      await markLeadsSubscribed(db, email, now)
    }
    return { id: created.id, created: true }
  }

  // An explicit yes from someone unsubscribed (or who never said yes) subscribes them from today.
  const resubscribe = consent && (existing.status === 'UNSUBSCRIBED' || !existing.consent)
  await db.newsletterSubscriber.update({
    where: { id: existing.id },
    data: {
      ...(!existing.name && name ? { name } : {}),
      ...(!existing.brand && input.brand ? { brand: input.brand } : {}),
      ...(!existing.website && input.website ? { website: input.website } : {}),
      ...(!existing.pageUrl && input.pageUrl ? { pageUrl: input.pageUrl } : {}),
      ...(!existing.formId && input.formId ? { formId: input.formId } : {}),
      ...((resubscribe || !existing.consentText) && input.consentText && consent ? { consentText: input.consentText.slice(0, 500) } : {}),
      ...(resubscribe ? { status: 'SUBSCRIBED', unsubscribedAt: null, subscribedAt: now, consent: true, source: input.source } : {}),
    },
  })
  if (consent) {
    await db.emailUnsubscribe.deleteMany({ where: { email: { equals: email, mode: 'insensitive' } } })
    await markLeadsSubscribed(db, email, now)
  }
  return { id: existing.id, created: false }
}

async function markLeadsSubscribed(db: PrismaClient | Prisma.TransactionClient, email: string, at: Date) {
  await db.lead.updateMany({
    where: { email: { equals: email, mode: 'insensitive' }, OR: [{ marketingStatus: null }, { marketingStatus: { not: 'SUBSCRIBED' } }] },
    data: { marketingStatus: 'SUBSCRIBED', marketingStatusAt: at },
  })
}

export interface SubscriberFilter {
  brand?: string | null       // a SubscriberBrand, or 'NONE' for no brand
  category?: SubscriberCategory | null
  source?: string | null
  /** 'SUBSCRIBED' (default for exports / audiences) | 'UNSUBSCRIBED' | 'ALL' */
  status?: 'SUBSCRIBED' | 'UNSUBSCRIBED' | 'ALL' | null
  includeJunk?: boolean
  search?: string | null
}

/**
 * Prisma filter for a subscriber list. "Unsubscribed" also covers addresses in EmailUnsubscribe
 * (a campaign's unsubscribe link), so the caller passes that list in.
 */
export function subscriberWhere(f: SubscriberFilter, unsubscribedEmails: string[], now = new Date()): Prisma.NewsletterSubscriberWhereInput {
  const and: Prisma.NewsletterSubscriberWhereInput[] = []
  if (f.brand === 'NONE') and.push({ brand: null })
  else if (f.brand) and.push({ brand: f.brand })
  if (f.category === 'NEW') and.push({ subscribedAt: { gte: newSubscriberCutoff(now) } })
  if (f.category === 'OLD') and.push({ subscribedAt: { lt: newSubscriberCutoff(now) } })
  if (f.source) and.push({ source: f.source })
  if (!f.includeJunk) and.push({ isJunk: false })
  const status = f.status ?? 'SUBSCRIBED'
  if (status === 'SUBSCRIBED') and.push({ status: 'SUBSCRIBED', consent: true, ...(unsubscribedEmails.length ? { email: { notIn: unsubscribedEmails } } : {}) })
  if (status === 'UNSUBSCRIBED') and.push({ OR: [{ status: 'UNSUBSCRIBED' }, ...(unsubscribedEmails.length ? [{ email: { in: unsubscribedEmails } }] : [])] })
  if (f.search?.trim()) {
    const q = f.search.trim()
    and.push({ OR: [{ email: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }] })
  }
  return and.length ? { AND: and } : {}
}

/** Every globally unsubscribed address, lower-cased (EmailUnsubscribe is small). */
export async function unsubscribedEmailList(db: PrismaClient): Promise<string[]> {
  const rows = await db.emailUnsubscribe.findMany({ select: { email: true } })
  return [...new Set(rows.flatMap(r => [r.email, r.email.toLowerCase()]))]
}

export function readSubscriberFilter(sp: URLSearchParams): SubscriberFilter {
  const status = sp.get('status')
  const category = sp.get('category')
  return {
    brand: sp.get('brand') || null,
    category: category === 'NEW' || category === 'OLD' ? category : null,
    source: sp.get('source') || null,
    status: status === 'UNSUBSCRIBED' || status === 'ALL' ? status : 'SUBSCRIBED',
    includeJunk: sp.get('junk') === '1',
    search: sp.get('search'),
  }
}

/** Unsubscribed anywhere (campaign link, Subscribers menu) → subscriber row + leads with the address follow. */
export async function markEmailUnsubscribed(db: PrismaClient | Prisma.TransactionClient, rawEmail: string): Promise<void> {
  const email = rawEmail.trim()
  if (!email) return
  const at = new Date()
  await db.newsletterSubscriber.updateMany({ where: { email: { equals: email, mode: 'insensitive' }, status: { not: 'UNSUBSCRIBED' } }, data: { status: 'UNSUBSCRIBED', unsubscribedAt: at } })
  await db.lead.updateMany({ where: { email: { equals: email, mode: 'insensitive' }, OR: [{ marketingStatus: null }, { marketingStatus: { not: 'UNSUBSCRIBED' } }] }, data: { marketingStatus: 'UNSUBSCRIBED', marketingStatusAt: at } })
}
