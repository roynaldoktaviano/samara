/** Leads moved to Helena today by the old prod sync (Helena ← X) that should keep X. dry | apply */
import { PrismaClient } from '@prisma/client'
import { recordLeadOwner } from '../src/lib/whatsapp-lead'
const db = new PrismaClient()
const HELENA = 'cmx44p0ci0000oex6s491c3dd'
async function main() {
  const apply = process.argv[2] === 'apply'
  const logs = await db.leadAssignmentLog.findMany({ where: { toUserId: HELENA, createdAt: { gte: new Date('2026-11-30T16:00:00Z') }, fromUserId: { not: null } }, orderBy: { createdAt: 'desc' }, select: { leadId: true, fromUserId: true, createdAt: true, reason: true } })
  const latest = new Map<string, typeof logs[number]>()
  for (const l of logs) if (l.fromUserId !== HELENA && !latest.has(l.leadId)) latest.set(l.leadId, l)
  const leads = await db.lead.findMany({ where: { id: { in: [...latest.keys()] } }, select: { id: true, name: true, ownerId: true, deletedAt: true } })
  const users = new Map((await db.user.findMany({ select: { id: true, name: true } })).map(u => [u.id, u.name]))
  let n = 0
  for (const l of leads) {
    const want = latest.get(l.id)!.fromUserId!
    if (l.ownerId !== HELENA) { console.log('skip (now', users.get(l.ownerId ?? ''), ')', l.name); continue }
    n++; console.log(`${apply ? 'restore' : 'would restore'} ${l.name} → ${users.get(want)} ${l.deletedAt ? '(deleted)' : ''}`)
    if (apply) {
      await recordLeadOwner(db, l.id, want, 'MANUAL' as any)
      await db.whatsappConversation.updateMany({ where: { leadId: l.id, assignedToId: HELENA }, data: { assignedToId: want } })
      await db.instagramConversation.updateMany({ where: { leadId: l.id, assignedToId: HELENA }, data: { assignedToId: want } })
    }
  }
  console.log('candidates', latest.size, 'to restore', n)
}
main().finally(() => db.$disconnect())
