import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import { PrismaClient as C } from '@prisma/central-client'
const db = new PrismaClient()
const central = new C({ datasources: { db: { url: process.env.CENTRAL_DATABASE_URL } } })
async function main() {
  const since = new Date(Date.now() - 3 * 3600e3)
  console.log('now', new Date().toISOString())
  console.log('== CF7 inquiries last 3h')
  for (const i of await db.inquiry.findMany({ where: { source: 'CF7', createdAt: { gte: since } }, orderBy: { createdAt: 'desc' }, select: { createdAt: true, url: true, leadId: true, customerId: true, rawPayload: true } }))
    console.log(i.createdAt.toISOString(), (i.rawPayload as any)?.form_id, (i.rawPayload as any)?.['your-email'] ?? (i.rawPayload as any)?.field_Email, i.url?.slice(0, 90), i.leadId ?? i.customerId)
  console.log('== Webhook failures last 3h')
  for (const f of await central.webhookFailureLog.findMany({ where: { createdAt: { gte: since } }, orderBy: { createdAt: 'desc' }, take: 20 }))
    console.log(f.createdAt.toISOString(), f.source, f.tenantSlug, f.reason, (f.detail ?? '').slice(0, 200), JSON.stringify(f.rawPayload)?.slice(0, 300))
  console.log('== Leads created last 3h')
  for (const l of await db.lead.findMany({ where: { createdAt: { gte: since } }, orderBy: { createdAt: 'desc' }, select: { createdAt: true, name: true, email: true, source: true, deletedAt: true } }))
    console.log(l.createdAt.toISOString(), l.name, l.email, l.source, l.deletedAt)
  console.log('== Otium pageviews last 60 min')
  for (const p of await db.pageView.findMany({ where: { createdAt: { gte: new Date(Date.now() - 3600e3) }, url: { contains: 'otium' } }, orderBy: { createdAt: 'desc' }, take: 25, select: { createdAt: true, url: true, visitorId: true, leadId: true } }))
    console.log(p.createdAt.toISOString(), p.visitorId.slice(0, 8), p.url.slice(0, 100), p.leadId ?? '')
}
main().finally(async () => { await db.$disconnect(); await central.$disconnect() })
