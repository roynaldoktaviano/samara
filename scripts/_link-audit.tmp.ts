/** READ-ONLY audit: Lead ↔ Deal ↔ Guest ↔ FS contact ↔ WhatsApp/IG chat connections */
import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
const db = new PrismaClient()
const Q: [string, string][] = [
  // ── WhatsApp ↔ Lead
  ['WA chats total / by category', `SELECT category::text k, count(*) n, count(*) FILTER (WHERE "leadId" IS NULL) no_lead FROM "WhatsappConversation" GROUP BY 1 ORDER BY 1`],
  ['WA chat → lead that is soft-deleted', `SELECT count(*) n FROM "WhatsappConversation" w JOIN "Lead" l ON l.id=w."leadId" WHERE l."deletedAt" IS NOT NULL`],
  ['WA chat with NO lead but a live Lead has the same phone', `SELECT w.category::text k, count(*) n FROM "WhatsappConversation" w WHERE w."leadId" IS NULL AND EXISTS (SELECT 1 FROM "Lead" l WHERE l."deletedAt" IS NULL AND l."phoneE164" IS NOT NULL AND regexp_replace(l."phoneE164",'\\D','','g') = regexp_replace(w.phone,'\\D','','g')) GROUP BY 1`],
  ['WA chat linked to a lead whose phone is DIFFERENT (lead has phone)', `SELECT count(*) n FROM "WhatsappConversation" w JOIN "Lead" l ON l.id=w."leadId" WHERE l."phoneE164" IS NOT NULL AND regexp_replace(l."phoneE164",'\\D','','g') <> regexp_replace(w.phone,'\\D','','g')`],
  ['WA chat linked to a lead with NO phone', `SELECT count(*) n FROM "WhatsappConversation" w JOIN "Lead" l ON l.id=w."leadId" WHERE l."phoneE164" IS NULL AND l.phone IS NULL`],
  ['WA SALES chat whose lead has NO deal (no pipeline card)', `SELECT count(*) n FROM "WhatsappConversation" w JOIN "Lead" l ON l.id=w."leadId" WHERE w.category='SALES' AND l."deletedAt" IS NULL AND NOT EXISTS (SELECT 1 FROM "Deal" d WHERE d."leadId"=l.id AND d."deletedAt" IS NULL)`],
  ['WA chat assignee ≠ lead owner (both set)', `SELECT count(*) n, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "FreshchatConversation" f WHERE f."erpThreadKind"='whatsapp' AND f."erpThreadId"=w.id)) from_freshchat FROM "WhatsappConversation" w JOIN "Lead" l ON l.id=w."leadId" WHERE w."assignedToId" IS NOT NULL AND l."ownerId" IS NOT NULL AND w."assignedToId"<>l."ownerId"`],
  // ── IG/Messenger ↔ Lead
  ['IG/Messenger chats: total / no lead / lead deleted', `SELECT count(*) n, count(*) FILTER (WHERE i."leadId" IS NULL) no_lead, count(*) FILTER (WHERE l."deletedAt" IS NOT NULL) lead_deleted FROM "InstagramConversation" i LEFT JOIN "Lead" l ON l.id=i."leadId"`],
  // ── Freshchat history ↔ ERP
  ['Freshchat convs: no lead & no guest / not mirrored into ERP chat', `SELECT count(*) n, count(*) FILTER (WHERE "leadId" IS NULL AND "customerId" IS NULL) no_person, count(*) FILTER (WHERE "contactFsId" IS NULL) no_fs_contact, count(*) FILTER (WHERE "erpThreadId" IS NULL) not_mirrored, count(*) FILTER (WHERE "erpThreadId" IS NULL AND "channelSource" IN ('WHATSAPP','INSTA','FB_NATIVE')) not_mirrored_wa_ig_fb FROM "FreshchatConversation"`],
  ['Freshchat conv lead ≠ the lead of its mirrored WA chat', `SELECT count(*) n FROM "FreshchatConversation" f JOIN "WhatsappConversation" w ON f."erpThreadKind"='whatsapp' AND w.id=f."erpThreadId" WHERE f."leadId" IS NOT NULL AND w."leadId" IS DISTINCT FROM f."leadId"`],
  // ── Lead ↔ Deal
  ['Leads live: total / with FS contact / with ≥1 deal', `SELECT count(*) n, count(*) FILTER (WHERE "freshsalesContactId" IS NOT NULL) fs, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "Deal" d WHERE d."leadId"=l.id AND d."deletedAt" IS NULL)) with_deal FROM "Lead" l WHERE "deletedAt" IS NULL`],
  ['Lead.freshsalesDealId set but no live Deal with that FS id', `SELECT count(*) n FROM "Lead" l WHERE l."deletedAt" IS NULL AND l."freshsalesDealId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Deal" d WHERE d."freshsalesDealId"=l."freshsalesDealId" AND d."deletedAt" IS NULL)`],
  ['Lead.freshsalesDealId → Deal that belongs to ANOTHER lead', `SELECT count(*) n FROM "Lead" l JOIN "Deal" d ON d."freshsalesDealId"=l."freshsalesDealId" AND d."deletedAt" IS NULL WHERE l."deletedAt" IS NULL AND d."leadId" IS DISTINCT FROM l.id`],
  ['FS contact has (guest-pipeline) deals but its Lead has no Deal', `SELECT count(*) n FROM "Lead" l WHERE l."deletedAt" IS NULL AND l."freshsalesContactId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Deal" d WHERE d."leadId"=l.id AND d."deletedAt" IS NULL) AND EXISTS (SELECT 1 FROM "FreshsalesDeal" fd JOIN "FreshsalesLookup" p ON p.kind='DEAL_PIPELINE' AND p."fsId"=fd."pipelineFsId" WHERE NOT fd."isDeleted" AND l."freshsalesContactId"=ANY(fd."contactFsIds") AND p.name NOT IN ('Agent Outreach Pipeline','Old Pipeline'))`],
  ['Deals live: total / no lead & no guest / lead soft-deleted', `SELECT count(*) n, count(*) FILTER (WHERE d."leadId" IS NULL AND d."customerId" IS NULL) orphan, count(*) FILTER (WHERE d."leadId" IS NULL AND d."customerId" IS NULL AND d."stage" NOT IN ('CLOSED_WON','CLOSED_LOST')) orphan_open, count(*) FILTER (WHERE l."deletedAt" IS NOT NULL) lead_deleted, count(*) FILTER (WHERE l."deletedAt" IS NOT NULL AND d.stage NOT IN ('CLOSED_WON','CLOSED_LOST')) lead_deleted_open FROM "Deal" d LEFT JOIN "Lead" l ON l.id=d."leadId" WHERE d."deletedAt" IS NULL`],
  ['Open deal owner ≠ its lead owner', `SELECT count(*) n FROM "Deal" d JOIN "Lead" l ON l.id=d."leadId" WHERE d."deletedAt" IS NULL AND d.stage NOT IN ('CLOSED_WON','CLOSED_LOST') AND d."ownerId" IS NOT NULL AND l."ownerId" IS NOT NULL AND d."ownerId"<>l."ownerId"`],
  ['Lead stage ≠ its primary deal stage (trigger mirror)', `SELECT count(*) n FROM "Lead" l JOIN LATERAL (SELECT d.stage FROM "Deal" d WHERE d."leadId"=l.id AND d."deletedAt" IS NULL ORDER BY (d.stage NOT IN ('CLOSED_WON','CLOSED_LOST')) DESC, d."createdAt" DESC LIMIT 1) p ON true WHERE l."deletedAt" IS NULL AND l.stage<>p.stage`],
  // ── Contact (FS) ↔ Lead / Guest
  ['FS contacts (live) → Lead / Guest link', `SELECT count(*) n, count(*) FILTER (WHERE "leadId" IS NOT NULL) lead, count(*) FILTER (WHERE "customerId" IS NOT NULL) guest, count(*) FILTER (WHERE "leadId" IS NULL AND "customerId" IS NULL) neither FROM "FreshsalesContact" WHERE NOT "isDeleted"`],
  ['FreshsalesContact.leadId stale (Lead.freshsalesContactId points elsewhere/none)', `SELECT count(*) n FROM "FreshsalesContact" fc LEFT JOIN "Lead" l ON l."freshsalesContactId"=fc.id WHERE fc."leadId" IS DISTINCT FROM l.id`],
  ['Guest with deals (Deal.customerId) but deal has no lead', `SELECT count(*) n FROM "Deal" d WHERE d."deletedAt" IS NULL AND d."customerId" IS NOT NULL AND d."leadId" IS NULL`],
  ['Lead & Guest same person (email/phone) — Lead has no FS id but Guest has, or vice versa', `SELECT count(*) n FROM "Lead" l JOIN "Customer" c ON c."deletedAt" IS NULL AND ((l.email IS NOT NULL AND lower(c.email)=lower(l.email)) OR (l."phoneE164" IS NOT NULL AND c."phoneE164"=l."phoneE164")) WHERE l."deletedAt" IS NULL AND (l."freshsalesContactId" IS NULL) <> (c."freshsalesContactId" IS NULL)`],
  ['Lead & Guest matched by email/phone but linked to DIFFERENT FS contacts', `SELECT count(*) n FROM "Lead" l JOIN "Customer" c ON c."deletedAt" IS NULL AND ((l.email IS NOT NULL AND lower(c.email)=lower(l.email)) OR (l."phoneE164" IS NOT NULL AND c."phoneE164"=l."phoneE164")) WHERE l."deletedAt" IS NULL AND l."freshsalesContactId" IS NOT NULL AND c."freshsalesContactId" IS NOT NULL AND l."freshsalesContactId"<>c."freshsalesContactId"`],
  // ── Duplicates (split data)
  ['Duplicate live leads by phone (groups / leads)', `SELECT count(*) groups, sum(n) leads FROM (SELECT "phoneE164", count(*) n FROM "Lead" WHERE "deletedAt" IS NULL AND "phoneE164" IS NOT NULL GROUP BY 1 HAVING count(*)>1) x`],
  ['Duplicate live leads by email (groups / leads)', `SELECT count(*) groups, sum(n) leads FROM (SELECT lower(email), count(*) n FROM "Lead" WHERE "deletedAt" IS NULL AND email IS NOT NULL AND email<>'' GROUP BY 1 HAVING count(*)>1) x`],
  ['Dup-phone groups where chat sits on one lead and deal on another', `SELECT count(*) n FROM (SELECT "phoneE164" FROM "Lead" l WHERE "deletedAt" IS NULL AND "phoneE164" IS NOT NULL GROUP BY 1 HAVING count(*)>1 AND bool_or(EXISTS (SELECT 1 FROM "WhatsappConversation" w WHERE w."leadId"=l.id) AND NOT EXISTS (SELECT 1 FROM "Deal" d WHERE d."leadId"=l.id AND d."deletedAt" IS NULL)) AND bool_or(EXISTS (SELECT 1 FROM "Deal" d WHERE d."leadId"=l.id AND d."deletedAt" IS NULL) AND NOT EXISTS (SELECT 1 FROM "WhatsappConversation" w WHERE w."leadId"=l.id))) x`],
]
async function main() {
  for (const [label, sql] of Q) {
    try { const r = await db.$queryRawUnsafe<any[]>(sql); console.log(`\n■ ${label}\n  ${r.map(x => JSON.stringify(x, (_, v) => typeof v === 'bigint' ? Number(v) : v)).join('\n  ')}`) }
    catch (e: any) { console.log(`\n■ ${label}\n  ERROR ${e.message.slice(0, 200)}`) }
  }
}
main().finally(() => db.$disconnect())
