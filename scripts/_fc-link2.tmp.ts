import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
const db = new PrismaClient()
const q = (l: string, s: string) => db.$queryRawUnsafe<any[]>(s).then(r => console.log('■', l, '\n ', r.map(x => JSON.stringify(x, (_, v) => typeof v === 'bigint' ? Number(v) : v)).join('\n  ')))
async function main() {
  const base = `FROM "FreshsalesContact" c WHERE NOT c."isDeleted" AND c."leadId" IS NULL AND c."customerId" IS NULL AND EXISTS (SELECT 1 FROM "FreshchatConversation" f WHERE f."contactFsId"=c.id)`
  await q('FS contacts w/ Freshchat but no Lead/Guest', `SELECT count(*) n, count(*) FILTER (WHERE c.phone IS NOT NULL) phone, count(*) FILTER (WHERE c.email IS NOT NULL) email, count(*) FILTER (WHERE c."ownerFsId" IS NOT NULL) owner, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "FreshsalesDeal" d WHERE c.id=ANY(d."contactFsIds") AND NOT d."isDeleted")) has_deal ${base}`)
  await q('… by first channel', `SELECT (SELECT "channelSource" FROM "FreshchatConversation" f WHERE f."contactFsId"=c.id ORDER BY "fcCreatedAt" LIMIT 1) ch, count(*) ${base} GROUP BY 1`)
  await q('… phone matches a live ERP Lead (E164 digits)', `SELECT count(*) n ${base} AND EXISTS (SELECT 1 FROM "Lead" l WHERE l."deletedAt" IS NULL AND l."phoneE164" IS NOT NULL AND regexp_replace(l."phoneE164",'\\D','','g')=regexp_replace(c.phone,'\\D','','g'))`)
  await q('… phone matches a live Guest', `SELECT count(*) n ${base} AND EXISTS (SELECT 1 FROM "Customer" g WHERE g."deletedAt" IS NULL AND g."phoneE164" IS NOT NULL AND regexp_replace(g."phoneE164",'\\D','','g')=regexp_replace(c.phone,'\\D','','g'))`)
  await q('… soft-deleted ERP lead exists for this FS contact', `SELECT count(*) n ${base} AND EXISTS (SELECT 1 FROM "Lead" l WHERE l."freshsalesContactId"=c.id)`)
  await q('… last chat by month', `SELECT to_char(m,'YYYY-MM') mo, count(*) FROM (SELECT (SELECT max("lastMessageAt") FROM "FreshchatConversation" f WHERE f."contactFsId"=c.id) m ${base}) x GROUP BY 1 ORDER BY 1 DESC LIMIT 8`)
  await q('… FS timeline has a deal/lead-ish event?', `SELECT count(*) n ${base} AND c."lastContactedAt" IS NOT NULL`)
  await q('IG/Messenger ERP chats without lead: from Freshchat?', `SELECT count(*) n, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "FreshchatConversation" f WHERE f."erpThreadKind"='instagram' AND f."erpThreadId"=i.id)) from_fc FROM "InstagramConversation" i WHERE i."leadId" IS NULL`)
  await q('Freshchat not mirrored (WA/IG/FB) — why', `SELECT "channelSource", count(*), count(*) FILTER (WHERE "messageCount"=0) no_msgs, count(*) FILTER (WHERE "lastError" IS NOT NULL) err FROM "FreshchatConversation" WHERE "erpThreadId" IS NULL GROUP BY 1`)
}
main().finally(() => db.$disconnect())
