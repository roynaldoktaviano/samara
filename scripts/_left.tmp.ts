import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
const db = new PrismaClient()
const q = (l: string, s: string) => db.$queryRawUnsafe<any[]>(s).then(r => console.log('■', l, '\n ', r.map(x => JSON.stringify(x)).join('\n  ')))
async function main() {
  await q('WA linked, phone differs', `SELECT w.phone, w."contactName", l.name, l."phoneE164", l.phone lphone FROM "WhatsappConversation" w JOIN "Lead" l ON l.id=w."leadId" WHERE l."phoneE164" IS NOT NULL AND regexp_replace(l."phoneE164",'\\D','','g') <> regexp_replace(w.phone,'\\D','','g')`)
  await q('IG no lead', `SELECT i.platform, i."igUsername", i."displayName", i."createdAt", EXISTS (SELECT 1 FROM "FreshchatConversation" f WHERE f."erpThreadKind"='instagram' AND f."erpThreadId"=i.id) fc FROM "InstagramConversation" i WHERE i."leadId" IS NULL`)
  await q('WA no lead', `SELECT w.phone, w."contactName", w.category, w."createdAt" FROM "WhatsappConversation" w WHERE w."leadId" IS NULL`)
  await q('WA → deleted lead', `SELECT w.phone, w."contactName", l.name, l."deletedAt" FROM "WhatsappConversation" w JOIN "Lead" l ON l.id=w."leadId" WHERE l."deletedAt" IS NOT NULL`)
}
main().finally(() => db.$disconnect())
