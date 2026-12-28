import type { PrismaClient } from '@prisma/client'
import { isOwnLeadsOnly } from './lead-access'
import { CONTACT_TAGS, type ContactTag } from './contact-tags'
import { emailKeySql, nameKeySql } from './contact-dedupe'

/**
 * Contacts (Roy, 18 Dec 2026): one list of people instead of Leads / Guests / Subscribers / Lead Magnet.
 * One row per person:
 *  - a Guest (Customer) together with every Lead linked to it (Lead.customerId)
 *  - a Lead that isn't a guest (yet)
 *  - a NewsletterSubscriber with no lead / guest under the same email (not shown to SALES)
 *  - a Facebook / Instagram commenter (SocialComment with no live lead) — one row per brand + name (not shown to SALES)
 * Duplicate rows of one person (same email / phone — rules in src/lib/contact-dedupe.ts) fold into one.
 * Tags (src/lib/contact-tags.ts): LEAD_FORM, INCOMPLETE_LEAD, LEAD, IMPORTED, LEAD_MAGNET, GUEST, SUBSCRIBER, COMMENTER — a row carries all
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
// Incomplete Lead (src/lib/contact-tags.ts): a lead MADE by a website form the site refused (CF7) — rescued
// from the browser copy, or handed over from Freshsales. A refused form that only joined a lead which already
// existed (Marta Schrader 28 Dec 2026: WhatsApp lead first, her spam-flagged form rescued onto it 10 min later)
// doesn't count — Roy, 28 Dec 2026. "Made by":
//  - rescued: the lead was created when the capture was processed (the rescue claims it, then creates the lead), 1 min slack;
//  - Freshsales hand-off: the lead was created with that enquiry (1 min slack), or it IS the Freshsales contact that
//    refused form created (fs_event 'contact:<id>' = the lead's freshsalesContactId) — the old create-only sync often
//    made that lead minutes or a day before the hand-off attached the form (21 Dec 2026 batch, Tiarna 9 Dec).
//    A 'deal:<id>' event (a returning contact's new form) is a form joining a lead that already existed.
// Also used for one person's profile (src/lib/contact-person.ts) — keep both on this rule.
// One uncorrelated id list (Postgres hashes it once): a correlated EXISTS per lead re-scanned FormCapture
// (no leadId index) for each of ~34k leads, +1.3 s on every Contacts page.
export const incompleteLeadSql = (l: string) => `${l}.id IN (
  SELECT f."leadId" FROM "FormCapture" f JOIN "Lead" x ON x.id = f."leadId"
   WHERE f.outcome = 'rescued' AND x."createdAt" >= f."processedAt" - interval '1 minute'
  UNION
  SELECT i."leadId" FROM "Inquiry" i JOIN "Lead" x ON x.id = i."leadId"
   WHERE i."rawPayload"->>'erp_via' = 'freshsales'
     AND (x."createdAt" >= i."createdAt" - interval '1 minute' OR i."rawPayload"->>'fs_event' = 'contact:' || x."freshsalesContactId"))`

type Row = {
  key: string; customerId: string | null; leadId: string | null; subscriberId: string | null; commenter: string | null
  name: string; email: string | null; phone: string | null; ownerId: string | null; sortAt: Date
  guestOk: boolean; emails: string[]; leadIds: string[]; customerIds: string[]
  t_lead_form: boolean; t_incomplete: boolean; t_lead: boolean; t_imported: boolean; t_lead_magnet: boolean; t_guest: boolean; t_subscriber: boolean; t_commenter: boolean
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
  // The row a person's contact shows: a guest this user may open (the oldest), else a lead with an open deal (the newest)
  const REP = `"guestOk" DESC, ("customerId" IS NOT NULL) DESC, CASE WHEN "customerId" IS NOT NULL THEN "createdAt" END ASC, "hasOpen" DESC, "sortAt" DESC`

  // Several rows of one person (Freshsales duplicates, a second enquiry…) become one contact:
  // same-person rules of src/lib/contact-dedupe.ts, as chains of window functions (keep in step).
  const leadOpen = `EXISTS (SELECT 1 FROM "Deal" d WHERE d."leadId" = l.id AND d."deletedAt" IS NULL AND d.stage::text NOT IN ('CLOSED_WON', 'CLOSED_LOST'))`
  const base = `
    WITH gs AS (
      SELECT c.id, c.name, c.email, c.phone, c."createdAt", c."phoneE164" AS ph,
        ${emailKeySql('c.email')} AS ek, ${nameKeySql('c.name')} AS nk,
        coalesce(c."ownerId", (SELECT l."ownerId" FROM "Lead" l WHERE l."customerId" = c.id AND l."deletedAt" IS NULL ORDER BY l."createdAt" DESC LIMIT 1)) AS "ownerId",
        GREATEST(c."createdAt", (SELECT max(l."createdAt") FROM "Lead" l WHERE l."customerId" = c.id AND l."deletedAt" IS NULL)) AS "sortAt",
        ${guestOk} AS "guestOk",
        ARRAY(SELECT DISTINCT ${emailIs('e')} FROM unnest(ARRAY[c.email] || ARRAY(SELECT l.email FROM "Lead" l WHERE l."customerId" = c.id AND l."deletedAt" IS NULL)) e WHERE coalesce(trim(e), '') <> '') AS emails,
        EXISTS (SELECT 1 FROM "Lead" l WHERE l."customerId" = c.id AND l."deletedAt" IS NULL AND ${FORM_LEAD}) AS lf,
        EXISTS (SELECT 1 FROM "Lead" l WHERE l."customerId" = c.id AND l."deletedAt" IS NULL AND ${OTHER_LEAD}) AS lo,
        EXISTS (SELECT 1 FROM "Lead" l WHERE l."customerId" = c.id AND l."deletedAt" IS NULL AND ${IMPORTED_LEAD}) AS li,
        EXISTS (SELECT 1 FROM "Lead" l WHERE l."customerId" = c.id AND l."deletedAt" IS NULL AND ${incompleteLeadSql('l')}) AS ic,
        EXISTS (SELECT 1 FROM "SocialComment" sc JOIN "Lead" l ON l.id = sc."leadId" WHERE l."customerId" = c.id AND l."deletedAt" IS NULL) AS cm
      FROM "Customer" c
      WHERE c."deletedAt" IS NULL ${guestScope}
    ),
    -- Guests: same name + same email, or same name + same phone (families share both)
    g1 AS (SELECT gs.*, CASE WHEN ek IS NOT NULL AND nk <> '' THEN ek || '|' || nk ELSE id END AS ke,
             CASE WHEN ph IS NOT NULL AND nk <> '' THEN ph || '|' || nk ELSE id END AS kp FROM gs),
    g2 AS (SELECT g1.*, min(id) OVER (PARTITION BY ke) AS a FROM g1),
    g3 AS (SELECT g2.*, min(a) OVER (PARTITION BY kp) AS b FROM g2),
    g4 AS (SELECT g3.*, min(b) OVER (PARTITION BY ke) AS pk FROM g3),
    ls AS (
      SELECT l.id, l.name, l.email, l.phone, l."ownerId", l."createdAt", l."phoneE164" AS ph,
        ${emailKeySql('l.email')} AS ek, ${nameKeySql('l.name')} AS nk, ${leadOpen} AS "hasOpen",
        ${FORM_LEAD} AS lf, ${OTHER_LEAD} AS lo, ${IMPORTED_LEAD} AS li, ${incompleteLeadSql('l')} AS ic,
        EXISTS (SELECT 1 FROM "SocialComment" sc WHERE sc."leadId" = l.id) AS cm
      FROM "Lead" l
      WHERE l."deletedAt" IS NULL AND l."customerId" IS NULL ${own ? 'AND l."ownerId" = $1' : ''}
    ),
    -- Leads: same email; same phone + same name; a lead without email joins the person with its phone
    l1 AS (SELECT ls.*, coalesce('e:' || ek, 'p:' || ph, 'l:' || id) AS k0 FROM ls),
    l2 AS (SELECT l1.*, CASE WHEN ph IS NOT NULL AND nk <> '' THEN min(k0) OVER (PARTITION BY ph, nk) ELSE k0 END AS k1 FROM l1),
    l3 AS (SELECT l2.*, min(k1) OVER (PARTITION BY k0) AS k2 FROM l2),
    l4 AS (SELECT l3.*, CASE WHEN ek IS NULL AND ph IS NOT NULL
             THEN coalesce(min(k2) FILTER (WHERE ek IS NOT NULL) OVER (PARTITION BY ph), k2) ELSE k2 END AS pk FROM l3),
    base AS (
      SELECT 'g:' || pk AS pk, id AS "customerId", NULL::text AS "leadId", NULL::text AS "subscriberId", NULL::text AS commenter,
        name, email, phone, "ownerId", "sortAt", "createdAt", "guestOk", FALSE AS "hasOpen", emails, lf, lo, li, TRUE AS gu, ic, cm
      FROM g4
      UNION ALL
      SELECT 'l:' || pk, NULL, id, NULL, NULL, name, email, phone, "ownerId", "createdAt", "createdAt", TRUE, "hasOpen",
        CASE WHEN coalesce(trim(email), '') <> '' THEN ARRAY[${emailIs('email')}] ELSE ARRAY[]::text[] END,
        lf, lo, li, FALSE, ic, cm
      FROM l4
      ${own ? '' : `
      UNION ALL
      SELECT 's:' || s.id, NULL, NULL, s.id, NULL, coalesce(nullif(trim(s.name), ''), s.email), s.email, NULL, NULL, s."subscribedAt", s."subscribedAt", TRUE, FALSE,
        ARRAY[${emailIs('s.email')}], FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
      FROM "NewsletterSubscriber" s
      WHERE NOT EXISTS (SELECT 1 FROM "Lead" l WHERE l."deletedAt" IS NULL AND ${emailIs('l.email')} = ${emailIs('s.email')})
        AND NOT EXISTS (SELECT 1 FROM "Customer" c WHERE c."deletedAt" IS NULL AND ${emailIs('c.email')} = ${emailIs('s.email')})
      UNION ALL
      -- Facebook / Instagram commenters who aren't leads: one row per brand + name, no owner (Marketing's)
      SELECT 'k:' || coalesce(sc.brand::text, '') || ':' || lower(sc."authorName"), NULL, NULL, NULL, min(sc."authorName"), min(sc."authorName"),
        NULL, NULL, NULL, max(sc."commentedAt"), min(sc."commentedAt"), TRUE, FALSE,
        ARRAY[]::text[], FALSE, FALSE, FALSE, FALSE, FALSE, TRUE
      FROM "SocialComment" sc
      -- no live lead: a comment whose lead was deleted (by hand or as a comment-only lead) still shows here
      WHERE (sc."leadId" IS NULL OR NOT EXISTS (SELECT 1 FROM "Lead" l WHERE l.id = sc."leadId" AND l."deletedAt" IS NULL))
        AND coalesce(trim(sc."authorName"), '') <> ''
      GROUP BY sc.brand, lower(sc."authorName")`}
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
    rowtags AS (
      SELECT b.*,
        (b.emails && mk.lm_emails OR b."leadId" = ANY(mk.lm_leads) OR b."customerId" = ANY(mk.lm_customers)) IS TRUE AS lm,
        (b.emails && mk.sub_emails) AS sub,
        ($2::text = '%%' OR lower(b.name) LIKE $2 OR lower(coalesce(b.phone, '')) LIKE $2
          OR EXISTS (SELECT 1 FROM unnest(b.emails) e WHERE e LIKE $2)) AS hit
      FROM base b CROSS JOIN mk
    ),
    -- One row per person; its face is the guest this user may open (oldest), else the lead with an
    -- open deal (newest)
    tagged AS (
      SELECT pk AS key,
        (array_agg("customerId" ORDER BY ${REP}))[1] AS "customerId",
        (array_agg("leadId" ORDER BY ${REP}))[1] AS "leadId",
        (array_agg("subscriberId" ORDER BY ${REP}))[1] AS "subscriberId",
        (array_agg(commenter ORDER BY ${REP}))[1] AS commenter,
        (array_agg(name ORDER BY ${REP}))[1] AS name,
        (array_agg(email ORDER BY ${REP}) FILTER (WHERE coalesce(trim(email), '') <> ''))[1] AS email,
        (array_agg(phone ORDER BY ${REP}) FILTER (WHERE coalesce(trim(phone), '') <> ''))[1] AS phone,
        (array_agg("ownerId" ORDER BY ${REP}) FILTER (WHERE "ownerId" IS NOT NULL))[1] AS "ownerId",
        (array_agg("guestOk" ORDER BY ${REP}))[1] AS "guestOk",
        max("sortAt") AS "sortAt",
        coalesce(string_to_array(nullif(string_agg(nullif(array_to_string(emails, ','), ''), ','), ''), ','), ARRAY[]::text[]) AS emails,
        coalesce(array_agg("leadId") FILTER (WHERE "leadId" IS NOT NULL), ARRAY[]::text[]) AS "leadIds",
        coalesce(array_agg("customerId") FILTER (WHERE "customerId" IS NOT NULL), ARRAY[]::text[]) AS "customerIds",
        bool_or(lf) AS t_lead_form, bool_or(ic) AS t_incomplete, bool_or(lo) AS t_lead, bool_or(li) AS t_imported, bool_or(gu) AS t_guest,
        bool_or(lm) AS t_lead_magnet, bool_or(sub) AS t_subscriber, bool_or(cm) AS t_commenter
      FROM rowtags
      GROUP BY pk
      -- $1 is referenced here too, so the statement always uses it (Postgres can't type an unused param)
      HAVING $1::text IS NOT NULL AND bool_or(hit)
    )`
  const tagCol: Record<ContactTag, string> = { LEAD_FORM: 't_lead_form', INCOMPLETE_LEAD: 't_incomplete', LEAD: 't_lead', IMPORTED: 't_imported', LEAD_MAGNET: 't_lead_magnet', GUEST: 't_guest', SUBSCRIBER: 't_subscriber', COMMENTER: 't_commenter' }
  const tagWhere = tags.length ? `WHERE ${tags.map(t => tagCol[t]).join(' AND ')}` : ''

  // One statement: the grouping is the expensive part, so it runs once for both the counts and the page
  const [res] = await db.$queryRawUnsafe<{ counts: Record<string, number>; rows: (Omit<Row, 'sortAt'> & { sortAt: string })[] | null }[]>(`${base},
    page AS (
      SELECT key, "customerId", "leadId", "subscriberId", commenter, name, email, phone, "ownerId", "sortAt", "guestOk", emails, "leadIds", "customerIds",
        t_lead_form, t_incomplete, t_lead, t_imported, t_lead_magnet, t_guest, t_subscriber, t_commenter
      FROM tagged ${tagWhere}
      ORDER BY "sortAt" DESC, key
      LIMIT ${limit} OFFSET ${(page - 1) * limit}
    )
    SELECT
      (SELECT json_build_object('all', count(*),
        'filtered', count(*) FILTER (WHERE ${tags.length ? tags.map(t => tagCol[t]).join(' AND ') : 'TRUE'}),
        ${CONTACT_TAGS.map(t => `'${t}', count(*) FILTER (WHERE ${tagCol[t]})`).join(', ')}) FROM tagged) AS counts,
      (SELECT json_agg(p ORDER BY p."sortAt" DESC, p.key) FROM page p) AS rows`, ...params)
  const countRow = res.counts
  const rows: Row[] = (res.rows ?? []).map(r => ({ ...r, sortAt: new Date(r.sortAt) }))

  // Enrich the page: owner names, the guest's primary lead (stage), trips
  const customerIds = [...new Set(rows.flatMap(r => r.customerIds))]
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
      ? db.$queryRawUnsafe<{ id: string; b: string[] }[]>(
        `SELECT c.id, ARRAY(SELECT DISTINCT b.id FROM "Booking" b LEFT JOIN "BookingGuest" g ON g."bookingId" = b.id
           WHERE b."customerId" = c.id OR g."customerId" = c.id) AS b
         FROM unnest($1::text[]) AS c(id)`, customerIds)
      : Promise.resolve([] as { id: string; b: string[] }[]),
  ])
  const ownerName = new Map(owners.map(o => [o.id, o.name]))
  const bookingsOf = new Map(trips.map(t => [t.id, t.b]))
  // A person's trips across all their guest profiles (a booking both are on counts once)
  const tripsOf = (ids: string[]) => new Set(ids.flatMap(id => bookingsOf.get(id) ?? [])).size
  const stageOf = new Map(leadStages.map(l => [l.id, l.stage]))

  return {
    total: Number(countRow.filtered),
    all: Number(countRow.all),
    counts: Object.fromEntries(CONTACT_TAGS.map(t => [t, Number(countRow[t])])),
    rows: rows.map(r => {
      // The guest's lead with an open deal, else its newest lead
      const mineLeads = r.customerId ? guestLeads.filter(l => r.customerIds.includes(l.customerId!)) : []
      const primary = mineLeads.find(l => l.deals.length) ?? mineLeads[0] ?? null
      const leadId = r.leadId ?? primary?.id ?? null
      const tagsOf = CONTACT_TAGS.filter(t => r[tagCol[t] as keyof Row])
      return {
        key: r.key,
        customerId: r.customerId, leadId, subscriberId: r.subscriberId,
        // What the Contact profile opens with: the guest when this user may open it, else their lead
        open: r.customerId && r.guestOk ? { customerId: r.customerId } : leadId ? { leadId } : r.subscriberId ? { subscriberId: r.subscriberId } : r.commenter ? { commenter: r.commenter } : { customerId: r.customerId },
        name: r.name, email: r.email ?? r.emails[0] ?? null, phone: r.phone,
        tags: tagsOf,
        owner: r.ownerId ? { id: r.ownerId, name: ownerName.get(r.ownerId) ?? null } : null,
        stage: r.leadId ? stageOf.get(r.leadId) ?? null : primary?.stage ?? null,
        leadCount: r.customerId ? mineLeads.length : r.leadIds.length,
        // Records of this person folded into the one row (duplicate leads / guest profiles)
        records: r.customerIds.length + (r.customerId ? 0 : r.leadIds.length),
        trips: r.customerId ? tripsOf(r.customerIds) : 0,
        sortAt: r.sortAt,
      }
    }),
  }
}
