import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
const db = new PrismaClient()
const q = (s: string) => db.$queryRawUnsafe<any[]>(s).then(r => console.log(JSON.stringify(r, (_, v) => typeof v === 'bigint' ? Number(v) : v)))
async function main() {
  await q(`SELECT count(*) n, count(fc.id) in_archive, count(l.id) has_lead, count(l.id) FILTER (WHERE l."deletedAt" IS NULL) live_lead, count(c.id) has_guest FROM "FreshchatConversation" f LEFT JOIN "FreshsalesContact" fc ON fc.id=f."contactFsId" LEFT JOIN "Lead" l ON l."freshsalesContactId"=f."contactFsId" LEFT JOIN "Customer" c ON c."freshsalesContactId"=f."contactFsId" WHERE f."leadId" IS NULL AND f."customerId" IS NULL`)
  await q(`SELECT f."contactFsId", f."userName", f."userPhone", f."channelSource", f."fcCreatedAt" FROM "FreshchatConversation" f WHERE f."leadId" IS NULL LIMIT 5`)
  // WA chats without lead: mirrored from freshchat? phone matches lead?
  await q(`SELECT count(*) n, count(*) FILTER (WHERE f.id IS NOT NULL) from_freshchat, count(*) FILTER (WHERE w."createdAt" > now() - interval '3 days') recent FROM "WhatsappConversation" w LEFT JOIN LATERAL (SELECT id FROM "FreshchatConversation" f WHERE f."erpThreadKind"='whatsapp' AND f."erpThreadId"=w.id LIMIT 1) f ON true WHERE w."leadId" IS NULL AND w.category='SALES'`)
  await q(`SELECT max("updatedAt") last_upd, count(*) FILTER (WHERE "leadId" IS NOT NULL) linked FROM "FreshchatConversation"`)
  await q(`SELECT date_trunc('day', w."createdAt")::date d, count(*) n, count(*) FILTER (WHERE w."leadId" IS NULL) no_lead FROM "WhatsappConversation" w WHERE w.category='SALES' GROUP BY 1 ORDER BY 1 DESC LIMIT 12`)
}
main().finally(() => db.$disconnect())
