/**
 * One-off fix (2026-12-03): email threads were round-robined to a random rep before email routing
 * switched to "owner = the rep the guest wrote to". For every thread, re-reads each inbound email's
 * To / received_for from Resend and moves the thread to the rep whose address it was sent to
 * (latest inbound wins). Threads that only ever reached the shared inquiry@ address are left alone.
 * Leads / deals are NOT touched (lead owner = Freshsales).
 *
 *   RESEND_API_KEY=re_... npx tsx scripts/fix-email-thread-owners.ts          # dry run
 *   RESEND_API_KEY=re_... npx tsx scripts/fix-email-thread-owners.ts --apply
 *
 * RESEND_API_KEY must be the prod key (server .env) — falls back to the tenant secret.
 */
import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import { Resend } from 'resend'
import { centralDb } from '@/lib/central-db'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { repEmailForInboundAddress } from '@/lib/email-inbox'

const APPLY = process.argv.includes('--apply')
const SLUG = process.argv.find(a => a.startsWith('--tenant='))?.split('=')[1] ?? 'samara'
const db = new PrismaClient()

;(async () => {
  const t = await centralDb.tenant.findFirst({ where: { slug: SLUG }, select: { id: true } })
  if (!t) throw new Error(`tenant ${SLUG} not found`)
  const [from, replyTo] = await Promise.all([getTenantSecret(t.id, 'emailInboxFromAddress'), getTenantSecret(t.id, 'emailInboxReplyToAddress')])
  const key = process.env.RESEND_API_KEY || await getTenantSecret(t.id, 'resendApiKey')
  if (!key) throw new Error('no Resend key')
  const resend = new Resend(key)

  const users = await db.user.findMany({ select: { id: true, name: true, email: true } })
  const byEmail = new Map(users.map(u => [u.email.toLowerCase(), u]))
  const nameOf = (id: string | null) => users.find(u => u.id === id)?.name ?? '-'

  const convs = await db.emailInboxConversation.findMany({
    orderBy: { createdAt: 'asc' },
    select: { id: true, fromEmail: true, assignedToId: true,
      messages: { where: { direction: 'IN', providerMessageId: { not: null } }, orderBy: { createdAt: 'asc' }, select: { providerMessageId: true } } },
  })

  let moved = 0, ok = 0, shared = 0, failed = 0
  for (const c of convs) {
    let target: { id: string; name: string | null } | null = null
    let sawRep: string | null = null
    for (const m of c.messages) {
      const { data, error } = await resend.emails.receiving.get(m.providerMessageId!)
      await new Promise(r => setTimeout(r, 200))
      if (error || !data) { console.log(`  ! ${c.fromEmail}: ${error?.message}`); failed++; continue }
      const rep = repEmailForInboundAddress([...(data.to ?? []), ...((data as { received_for?: string[] }).received_for ?? [])], from, replyTo)
      if (!rep) continue
      sawRep = rep
      const u = byEmail.get(rep.toLowerCase())
      if (u) target = u
    }
    if (!target) {
      shared++
      console.log(`= ${c.fromEmail} — ${sawRep ? `rep ${sawRep} has no ERP user` : 'shared inbox only'}, keep ${nameOf(c.assignedToId)}`)
      continue
    }
    if (target.id === c.assignedToId) { ok++; continue }
    moved++
    console.log(`→ ${c.fromEmail}: ${nameOf(c.assignedToId)} → ${target.name}`)
    if (APPLY) await db.emailInboxConversation.update({ where: { id: c.id }, data: { assignedToId: target.id } })
  }
  console.log(`\nthreads ${convs.length}: move ${moved}, already right ${ok}, kept (shared/unknown) ${shared}, fetch errors ${failed}${APPLY ? ' — APPLIED' : ' — dry run, add --apply'}`)
})().finally(async () => { await db.$disconnect(); await centralDb.$disconnect() })
