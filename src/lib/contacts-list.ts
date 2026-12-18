import type { PrismaClient } from '@prisma/client'
import { isOwnLeadsOnly } from './lead-access'
import { CONTACT_TAGS, type ContactTag } from './contact-tags'

/**
 * Contacts (Roy, 18 Dec 2026): one list of people instead of Leads / Guests / Subscribers / Lead Magnet.
 * One row per person:
 *  - a Guest (Customer) together with every Lead linked to it (Lead.customerId)
 *  - a Lead that isn't a guest (yet)
 *  - a NewsletterSubscriber with no lead / guest under the same email (not shown to SALES)
 * Tags (src/lib/contact-tags.ts): LEAD_FORM, LEAD, IMPORTED, LEAD_MAGNET, GUEST, SUBSCRIBER — a row carries all
 * that apply. `?tags=` keeps rows having every listed tag. SALES: own leads + guests they may open
 * (customer-access rule) or whose linked lead they own.
 *
 * Used by GET /api/contacts (?search=&tags=GUEST,SUBSCRIBER&page=1&limit=50).
 */

// A lead from a form (website enquiry / Meta instant form); every other lead is a plain "Lead".
// coalesce: a NULL entrySource / leadTag must count as "not a form", never as unknown
const FORM_LEAD = `coalesce(l."entrySource"::text IN ('WEBSITE_FORM', 'INSTANT_FORM') OR l."leadTag"::text = 'FORM_LEAD', FALSE)`
// Brought over from Freshsales with no channel found (entrySource OTHER / not classified yet).
// A lead added by hand in the ERP (OTHER, no Freshsales id) stays a plain "Lead".
const IMPORTED_LEAD = `(NOT ${FORM_LEAD} AND coalesce(l."entrySource", 'OTHER') = 'OTHER'
  AND (l."freshsalesContactId" IS NOT NULL OR l."freshsalesDealId" IS NOT NULL))`
const OTHER_LEAD = `(NOT ${FORM_LEAD} AND NOT ${IMPORTED_LEAD})`

type Row = {
  key: string; customerId: string | null; leadId: string | null; subscriberId: string | null
  name: string; email: string | null; phone: string | null; ownerId: string | null; sortAt: Date
  guestOk: boolean; emails: string[]
  t_lead_form: boolean; t_lead: boolean; t_imported: boolean; t_lead_magnet: boolean; t_guest: boolean; t_subscriber: boolean
}

export async function listContacts(db: PrismaClient, opts: {
  role: string | null | undefined; userId: string; search: string; tags: ContactTag[]; page: number; limit: number
}) {
  const { role, search, tags, page, limit } = opts
  const me = opts.userId
  const own = isOwnLeadsOnly(role)

  // $1 = current user (SALES scope), $2 = search pattern
  const params: unknown[] = [me, `%${search.toLowerCase()}%`]
  const mine = (alias: string) => `(${alias}."salespersonId" = $1 OR ${alias}."createdById" = $1)`
  const guestOk = own
    ? `(c."ownerId" = $1
        OR EXISTS (SELECT 1 FROM "Booking" b WHERE b."customerId" = c.id AND ${mine('b')})
        OR EXISTS (SELECT 1 FROM "BookingGuest" g JOIN "Booking" b ON b.id = g."bookingId" WHERE g."customerId" = c.id AND ${mine('b')}))`
    : 'TRUE'
  const guestScope = own
    ? `AND (${guestOk} OR EXISTS (SELECT 1 FROM "Lead" l WHERE l."customerId" = c.id AND l."deletedAt" IS NULL AND l."ownerId" = $1))`
    : ''
  const emailIs = (col: string) => `lower(trim(${col}))`

  const base = `
    WITH base AS (
      SELECT 'g:' || c.id AS key, c.id AS "customerId", NULL::text AS "leadId", NULL::text AS "subscriberId",
        c.name, c.email, c.phone,
        coalesce(c."ownerId", (SELECT l."ownerId" FROM "Lead" l WHERE l."customerId" = c.id AND l."deletedAt" IS NULL ORDER BY l."createdAt" DESC LIMIT 1)) AS "ownerId",
        GREATEST(c."createdAt", (SELECT max(l."createdAt") FROM "Lead" l WHERE l."customerId" = c.id AND l."deletedAt" IS NULL)) AS "sortAt",
        ${guestOk} AS "guestOk",
        ARRAY(SELECT DISTINCT ${emailIs('e')} FROM unnest(ARRAY[c.email] || ARRAY(SELECT l.email FROM "Lead" l WHERE l."customerId" = c.id AND l."deletedAt" IS NULL)) e WHERE coalesce(trim(e), '') <> '') AS emails,
        EXISTS (SELECT 1 FROM "Lead" l WHERE l."customerId" = c.id AND l."deletedAt" IS NULL AND ${FORM_LEAD}) AS lf,
        EXISTS (SELECT 1 FROM "Lead" l WHERE l."customerId" = c.id AND l."deletedAt" IS NULL AND ${OTHER_LEAD}) AS lo,
        EXISTS (SELECT 1 FROM "Lead" l WHERE l."customerId" = c.id AND l."deletedAt" IS NULL AND ${IMPORTED_LEAD}) AS li,
        TRUE AS gu
      FROM "Customer" c
      WHERE c."deletedAt" IS NULL ${guestScope}
      UNION ALL
      SELECT 'l:' || l.id, NULL, l.id, NULL, l.name, l.email, l.phone, l."ownerId", l."createdAt", TRUE,
        CASE WHEN coalesce(trim(l.email), '') <> '' THEN ARRAY[${emailIs('l.email')}] ELSE ARRAY[]::text[] END,
        ${FORM_LEAD}, ${OTHER_LEAD}, ${IMPORTED_LEAD}, FALSE
      FROM "Lead" l
      WHERE l."deletedAt" IS NULL AND l."customerId" IS NULL ${own ? 'AND l."ownerId" = $1' : ''}
      ${own ? '' : `
      UNION ALL
      SELECT 's:' || s.id, NULL, NULL, s.id, coalesce(nullif(trim(s.name), ''), s.email), s.email, NULL, NULL, s."subscribedAt", TRUE,
        ARRAY[${emailIs('s.email')}], FALSE, FALSE, FALSE, FALSE
      FROM "NewsletterSubscriber" s
      WHERE NOT EXISTS (SELECT 1 FROM "Lead" l WHERE l."deletedAt" IS NULL AND ${emailIs('l.email')} = ${emailIs('s.email')})
        AND NOT EXISTS (SELECT 1 FROM "Customer" c WHERE c."deletedAt" IS NULL AND ${emailIs('c.email')} = ${emailIs('s.email')})`}
    ),
    -- Small marketing tables, gathered once instead of probed per row
    mk AS (
      SELECT
        coalesce((SELECT array_agg(DISTINCT ${emailIs('m.email')}) FROM "LeadMagnetSend" m), ARRAY[]::text[])
          || coalesce((SELECT array_agg(DISTINCT ${emailIs('ns.email')}) FROM "NewsletterSubscriber" ns WHERE ns.source = 'LEAD_MAGNET'), ARRAY[]::text[]) AS lm_emails,
        coalesce((SELECT array_agg(DISTINCT m."leadId") FROM "LeadMagnetSend" m WHERE m."leadId" IS NOT NULL), ARRAY[]::text[]) AS lm_leads,
        coalesce((SELECT array_agg(DISTINCT m."customerId") FROM "LeadMagnetSend" m WHERE m."customerId" IS NOT NULL), ARRAY[]::text[]) AS lm_customers,
        coalesce((SELECT array_agg(DISTINCT ${emailIs('ns.email')}) FROM "NewsletterSubscriber" ns WHERE ns.status = 'SUBSCRIBED' AND NOT ns."isJunk"), ARRAY[]::text[]) AS sub_emails
    ),
    tagged AS (
      SELECT b.*,
        b.lf AS t_lead_form,
        b.lo AS t_lead,
        b.li AS t_imported,
        b.gu AS t_guest,
        (b.emails && mk.lm_emails OR b."leadId" = ANY(mk.lm_leads) OR b."customerId" = ANY(mk.lm_customers)) IS TRUE AS t_lead_magnet,
        (b.emails && mk.sub_emails) AS t_subscriber
      FROM base b CROSS JOIN mk
      -- $1 is referenced here too, so the statement always uses it (Postgres can't type an unused param)
      WHERE $1::text IS NOT NULL AND ($2::text = '%%'
        OR lower(b.name) LIKE $2 OR lower(coalesce(b.phone, '')) LIKE $2
        OR EXISTS (SELECT 1 FROM unnest(b.emails) e WHERE e LIKE $2))
    )`
  const tagCol: Record<ContactTag, string> = { LEAD_FORM: 't_lead_form', LEAD: 't_lead', IMPORTED: 't_imported', LEAD_MAGNET: 't_lead_magnet', GUEST: 't_guest', SUBSCRIBER: 't_subscriber' }
  const tagWhere = tags.length ? `WHERE ${tags.map(t => tagCol[t]).join(' AND ')}` : ''

  const [countRow] = await db.$queryRawUnsafe<Record<string, bigint>[]>(`${base}
    SELECT count(*) AS "all",
      count(*) FILTER (WHERE ${tags.length ? tags.map(t => tagCol[t]).join(' AND ') : 'TRUE'}) AS "filtered",
      ${CONTACT_TAGS.map(t => `count(*) FILTER (WHERE ${tagCol[t]}) AS "${t}"`).join(', ')}
    FROM tagged`, ...params)
  const rows = await db.$queryRawUnsafe<Row[]>(`${base}
    SELECT key, "customerId", "leadId", "subscriberId", name, email, phone, "ownerId", "sortAt", "guestOk", emails,
      t_lead_form, t_lead, t_imported, t_lead_magnet, t_guest, t_subscriber
    FROM tagged ${tagWhere}
    ORDER BY "sortAt" DESC, key
    LIMIT ${limit} OFFSET ${(page - 1) * limit}`, ...params)

  // Enrich the page: owner names, the guest's primary lead (stage), trips
  const customerIds = rows.map(r => r.customerId).filter((x): x is string => !!x)
  const ownerIds = [...new Set(rows.map(r => r.ownerId).filter((x): x is string => !!x))]
  const pageLeadIds = rows.map(r => r.leadId).filter((x): x is string => !!x)
  const [owners, guestLeads, leadStages, trips] = await Promise.all([
    db.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, name: true } }),
    db.lead.findMany({
      where: { customerId: { in: customerIds }, deletedAt: null, ...(own && { ownerId: me }) },
      orderBy: { createdAt: 'desc' },
      select: { id: true, customerId: true, stage: true, deals: { where: { deletedAt: null, stage: { notIn: ['CLOSED_WON', 'CLOSED_LOST'] } }, select: { id: true }, take: 1 } },
    }),
    db.lead.findMany({ where: { id: { in: pageLeadIds } }, select: { id: true, stage: true } }),
    customerIds.length
      ? db.$queryRawUnsafe<{ id: string; n: bigint }[]>(
        `SELECT c.id, (SELECT count(DISTINCT b.id) FROM "Booking" b LEFT JOIN "BookingGuest" g ON g."bookingId" = b.id
           WHERE b."customerId" = c.id OR g."customerId" = c.id) AS n
         FROM unnest($1::text[]) AS c(id)`, customerIds)
      : Promise.resolve([] as { id: string; n: bigint }[]),
  ])
  const ownerName = new Map(owners.map(o => [o.id, o.name]))
  const tripCount = new Map(trips.map(t => [t.id, Number(t.n)]))
  const stageOf = new Map(leadStages.map(l => [l.id, l.stage]))

  return {
    total: Number(countRow.filtered),
    all: Number(countRow.all),
    counts: Object.fromEntries(CONTACT_TAGS.map(t => [t, Number(countRow[t])])),
    rows: rows.map(r => {
      // The guest's lead with an open deal, else its newest lead
      const mineLeads = r.customerId ? guestLeads.filter(l => l.customerId === r.customerId) : []
      const primary = mineLeads.find(l => l.deals.length) ?? mineLeads[0] ?? null
      const leadId = r.leadId ?? primary?.id ?? null
      const tagsOf = CONTACT_TAGS.filter(t => r[tagCol[t] as keyof Row])
      return {
        key: r.key,
        customerId: r.customerId, leadId, subscriberId: r.subscriberId,
        // What the Contact profile opens with: the guest when this user may open it, else their lead
        open: r.customerId && r.guestOk ? { customerId: r.customerId } : leadId ? { leadId } : r.subscriberId ? { subscriberId: r.subscriberId } : { customerId: r.customerId },
        name: r.name, email: r.email ?? r.emails[0] ?? null, phone: r.phone,
        tags: tagsOf,
        owner: r.ownerId ? { id: r.ownerId, name: ownerName.get(r.ownerId) ?? null } : null,
        stage: r.leadId ? stageOf.get(r.leadId) ?? null : primary?.stage ?? null,
        leadCount: r.customerId ? mineLeads.length : r.leadId ? 1 : 0,
        trips: r.customerId ? tripCount.get(r.customerId) ?? 0 : 0,
        sortAt: r.sortAt,
      }
    }),
  }
}
