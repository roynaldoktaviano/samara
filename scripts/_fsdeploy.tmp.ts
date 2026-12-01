import { PrismaClient } from '@prisma/client'
const db = new PrismaClient()
async function main() {
  console.log('deals total', await db.deal.count(), 'neverUpload', await db.deal.count({ where: { neverUpload: true } as any }), 'no lead', await db.deal.count({ where: { leadId: null } as any }))
  const recent = await db.leadAssignmentLog.findMany({ where: { createdAt: { gte: new Date(Date.now() - 3 * 3600e3) } }, orderBy: { createdAt: 'desc' }, take: 10, select: { createdAt: true, reason: true, method: true } as any }).catch(e => String(e).slice(0, 300))
  console.log(recent)
}
main().finally(() => db.$disconnect())
