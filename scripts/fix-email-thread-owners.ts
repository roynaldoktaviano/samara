/**
 * One-off fix (2026-12-03): email threads were round-robined to a random rep before email routing
 * switched to "owner = the rep the guest wrote to". For every thread, re-reads each inbound email's
 * recipients from Resend and moves the thread to the ERP user it was forwarded / sent to — same
 * matching as the live webhook (matchRepUserForRecipients), latest inbound wins.
 * No inbound match (shared inquiry@ only, or the email is gone from Resend) → the rep who last SENT
 * an email in the thread (OUT sentByUserId — they're clearly the one handling this guest) → else
 * FALLBACK_EMAIL — this one-off only (Roy's call); new mail with no match stays unassigned.
 * Leads / deals are NOT touched (lead owner = Freshsales).
 *
 *   RESEND_API_KEY=re_... npx tsx scripts/fix-email-thread-owners.ts          # dry run, prints why
 *   RESEND_API_KEY=re_... npx tsx scripts/fix-email-thread-owners.ts --apply
 *
 * RESEND_API_KEY must be the prod key (server .env) — falls back to the tenant secret.
 */
import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import { Resend } from 'resend'
import { centralDb } from '@/lib/central-db'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { inboundRecipientAddresses, matchRepUserForRecipients } from '@/lib/email-inbox'

const APPLY = process.argv.includes('--apply')
const SLUG = process.argv.find(a => a.startsWith('--tenant='))?.split('=')[1] ?? 'samara'
const FALLBACK_EMAIL = 'roy@samarayachting.com'
const db = new PrismaClient()
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

;(async () => {
  const t = await centralDb.tenant.findFirst({ where: { slug: SLUG }, select: { id: true } })
  if (!t) throw new Error(`tenant ${SLUG} not found`)
  const [from, replyTo] = await Promise.all([getTenantSecret(t.id, 'emailInboxFromAddress'), getTenantSecret(t.id, 'emailInboxReplyToAddress')])
  const key = process.env.RESEND_API_KEY || await getTenantSecret(t.id, 'resendApiKey')
  if (!key) throw new Error('no Resend key')
  const resend = new Resend(key)

  const users = await db.user.findMany({ select: { id: true, name: true, email: true } })
  const byEmail = new Map(users.map(u => [u.email.toLowerCase(), u]))
  const fallback = byEmail.get(FALLBACK_EMAIL)
  if (!fallback) throw new Error(`fallback user ${FALLBACK_EMAIL} not found`)
  const nameOf = (id: string | null) => users.find(u => u.id === id)?.name ?? '-'

  const convs = await db.emailInboxConversation.findMany({
    orderBy: { createdAt: 'asc' },
    select: { id: true, fromEmail: true, assignedToId: true,
      messages: { where: { direction: 'IN', providerMessageId: { not: null } }, orderBy: { createdAt: 'asc' }, select: { providerMessageId: true } } },
  })
  // Last rep who sent an email (OUT) per thread — owner when no inbound recipient matches.
  const outs = await db.emailInboxMessage.findMany({
    where: { direction: 'OUT', sentByUserId: { not: null } },
    orderBy: { createdAt: 'asc' },
    select: { conversationId: true, sentByUserId: true },
  })
  const lastSender = new Map<string, string>()
  for (const o of outs) lastSender.set(o.conversationId, o.sentByUserId!)

  let moved = 0, ok = 0, toFallback = 0, toSender = 0, failed = 0
  for (const c of convs) {
    let target: (typeof users)[number] | null = null
    const seen = new Set<string>()
    for (const m of c.messages) {
      let data: Awaited<ReturnType<typeof resend.emails.receiving.get>>['data'] = null
      for (let attempt = 0; attempt < 4; attempt++) {
        const r = await resend.emails.receiving.get(m.providerMessageId!).catch(e => ({ data: null, error: { message: String(e) } }))
        await sleep(600)
        if (r.data) { data = r.data; break }
        if (!/rate|429|too many/i.test(r.error?.message ?? '')) { console.log(`  ! ${c.fromEmail}: ${r.error?.message}`); failed++; break }
        await sleep(2000)
      }
      if (!data) continue
      // Same matching as the live webhook (src/lib/email-inbox.ts) — last inbound with a match wins.
      const addrs = inboundRecipientAddresses(data as Parameters<typeof inboundRecipientAddresses>[0])
      addrs.forEach(a => seen.add(a))
      const u = matchRepUserForRecipients(addrs, users, from, replyTo)
      if (u) target = u
    }
    const why = seen.size ? [...seen].join(', ') : '(no recipient data)'
    let tag = ''
    if (!target) {
      const sender = users.find(u => u.id === lastSender.get(c.id))
      if (sender) { target = sender; tag = ' (no match → last sender)' }
      else { target = fallback; tag = ' (no match)' }
    }
    if (target.id === c.assignedToId) { ok++; console.log(`  ✓ ${c.fromEmail}: ${target.name}${tag}  [${why}]`); continue }
    moved++
    if (tag === ' (no match)') toFallback++
    if (tag === ' (no match → last sender)') toSender++
    console.log(`→ ${c.fromEmail}: ${nameOf(c.assignedToId)} → ${target.name}${tag}  [${why}]`)
    if (APPLY) await db.emailInboxConversation.update({ where: { id: c.id }, data: { assignedToId: target.id } })
  }
  console.log(`\nthreads ${convs.length}: move ${moved} (of which no-match → last sender: ${toSender}, → ${fallback.name}: ${toFallback}), already right ${ok}, fetch errors ${failed}${APPLY ? ' — APPLIED' : ' — dry run, add --apply'}`)
})().catch(e => { console.error('FAILED', e); process.exitCode = 1 }).finally(async () => { await db.$disconnect(); await centralDb.$disconnect() })
