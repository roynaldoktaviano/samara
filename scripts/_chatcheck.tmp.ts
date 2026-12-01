import { PrismaClient } from '@prisma/client'
import { freshchatAgentResolver } from '../src/lib/lead-chat-owner'
const db = new PrismaClient()
async function main() {
  const agent = await freshchatAgentResolver(db)
  const users = new Map((await db.user.findMany({ select: { id: true, name: true } })).map(u => [u.id, u.name]))
  const fc = await db.$queryRawUnsafe<{ kind: string; tid: string; ag: string | null }[]>(`
    SELECT DISTINCT ON (f."erpThreadKind", f."erpThreadId") f."erpThreadKind" kind, f."erpThreadId" tid, f."assignedAgentName" ag
      FROM "FreshchatConversation" f WHERE f."erpThreadId" IS NOT NULL AND f."assignedAgentName" IS NOT NULL
     ORDER BY f."erpThreadKind", f."erpThreadId", f."lastMessageAt" DESC NULLS LAST, f."fcUpdatedAt" DESC NULLS LAST`)
  const fcOf = new Map(fc.map(r => [`${r.kind}:${r.tid}`, r.ag]))
  const mirrored = new Set((await db.freshchatConversation.findMany({ where: { erpThreadId: { not: null } }, select: { erpThreadKind: true, erpThreadId: true } })).map(m => `${m.erpThreadKind}:${m.erpThreadId}`))
  const leadOwner = new Map((await db.lead.findMany({ where: { deletedAt: null }, select: { id: true, ownerId: true } })).map(l => [l.id, l.ownerId]))
  const since = Date.now() - 30 * 86400e3
  const wa = (await db.whatsappConversation.findMany({ select: { id: true, brand: true, contactName: true, phone: true, assignedToId: true, leadId: true, lastMessageAt: true } }))
    .map(c => ({ key: `whatsapp:${c.id}`, label: `WA ${c.brand}`, who: c.contactName ?? c.phone, ...c }))
  const ig = (await db.instagramConversation.findMany({ select: { id: true, platform: true, brand: true, displayName: true, igUsername: true, assignedToId: true, leadId: true, lastMessageAt: true } }))
    .map(c => ({ key: `instagram:${c.id}`, label: `${c.platform === 'INSTAGRAM' ? 'IG' : 'Messenger'} ${c.brand ?? ''}`, who: c.displayName ?? c.igUsername, ...c }))
  const tally = new Map<string, number>(); const bad: string[] = []
  for (const c of [...wa, ...ig]) {
    let status: string
    if (fcOf.has(c.key)) {
      const want = agent(fcOf.get(c.key))
      status = !want ? 'Freshchat agent unknown' : want === c.assignedToId ? 'OK = Freshchat' : 'DIFF vs Freshchat'
      if (status.startsWith('DIFF')) bad.push(`${c.label} | ${c.who} | ERP ${users.get(c.assignedToId ?? '') ?? '-'} | Freshchat ${fcOf.get(c.key)} | last ${c.lastMessageAt.toISOString().slice(0, 10)}`)
    } else if (mirrored.has(c.key)) status = 'Freshchat unassigned'
    else if (!c.leadId || !leadOwner.has(c.leadId)) status = 'ERP-only, no lead'
    else {
      const lo = leadOwner.get(c.leadId) ?? null
      status = lo === c.assignedToId ? 'ERP-only OK = lead owner' : 'ERP-only DIFF vs lead owner'
      if (status.includes('DIFF')) bad.push(`${c.label} | ${c.who} | ERP chat ${users.get(c.assignedToId ?? '') ?? '-'} | lead owner ${users.get(lo ?? '') ?? '-'} | last ${c.lastMessageAt.toISOString().slice(0, 10)}`)
    }
    const k = `${c.label.split(' ')[0].padEnd(10)} ${status}${+c.lastMessageAt >= since ? ' (active 30d)' : ''}`
    tally.set(k, (tally.get(k) ?? 0) + 1)
  }
  for (const [k, v] of [...tally].sort()) console.log(k.padEnd(60), v)
  console.log('\nDIFF rows:'); bad.forEach(b => console.log(' ', b))
}
main().finally(() => db.$disconnect())
