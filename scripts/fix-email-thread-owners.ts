/**
 * One-off fix (2026-12-03): email threads were one-per-sender and round-robined to a random rep.
 * Now threads are per (sender, rep) and owned by the rep the guest wrote to — so this SPLITS every
 * old thread message by message:
 *   - IN  → re-reads its recipients from Resend, same matching as the live webhook
 *           (matchRepUserForRecipients) → that rep's thread
 *   - OUT → the rep who sent it (sentByUserId)
 *   - IN with no match (shared inquiry@ only / gone from Resend) → same rep as the nearest earlier
 *     message in the thread (else the nearest later one) → else FALLBACK_EMAIL (this one-off only,
 *     Roy's call; new mail with no match stays unassigned)
 * The old thread is kept for its current owner if they still have messages (else the biggest
 * group); every other rep gets their own thread with those messages moved in.
 * Leads / deals are NOT touched (lead owner = Freshsales).
 *
 * Needs the new schema (@@unique([fromEmail, assignedToId]) instead of fromEmail @unique) pushed first.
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
  const byId = new Map(users.map(u => [u.id, u]))
  const fallback = byEmail.get(FALLBACK_EMAIL)
  if (!fallback) throw new Error(`fallback user ${FALLBACK_EMAIL} not found`)
  const nameOf = (id: string | null) => (id && byId.get(id)?.name) || '-'

  const convs = await db.emailInboxConversation.findMany({
    orderBy: { createdAt: 'asc' },
    select: {
      id: true, fromEmail: true, fromName: true, subject: true, assignedToId: true,
      messages: { orderBy: { createdAt: 'asc' }, select: { id: true, direction: true, providerMessageId: true, sentByUserId: true, body: true, createdAt: true } },
    },
  })

  let okCount = 0, reowned = 0, split = 0, newThreads = 0, fallbackMsgs = 0, failed = 0
  for (const c of convs) {
    if (!c.messages.length) { okCount++; continue }
    const owner: (string | null)[] = []
    const why: string[] = []
    for (const m of c.messages) {
      if (m.direction === 'OUT') {
        const u = m.sentByUserId ? byId.get(m.sentByUserId) : undefined
        owner.push(u?.id ?? null); why.push(u ? `out by ${u.name}` : 'out (no sender)')
        continue
      }
      if (!m.providerMessageId) { owner.push(null); why.push('in (no id)'); continue }
      let data: Awaited<ReturnType<typeof resend.emails.receiving.get>>['data'] = null
      for (let attempt = 0; attempt < 4; attempt++) {
        const r = await resend.emails.receiving.get(m.providerMessageId).catch(e => ({ data: null, error: { message: String(e) } }))
        await sleep(600)
        if (r.data) { data = r.data; break }
        if (!/rate|429|too many/i.test(r.error?.message ?? '')) { console.log(`  ! ${c.fromEmail}: ${r.error?.message}`); failed++; break }
        await sleep(2000)
      }
      const addrs = data ? inboundRecipientAddresses(data as Parameters<typeof inboundRecipientAddresses>[0]) : []
      const u = addrs.length ? matchRepUserForRecipients(addrs, users, from, replyTo) : null
      owner.push(u?.id ?? null); why.push(u ? `in to ${u.name}` : `in no match [${addrs.join(', ') || 'no recipient data'}]`)
    }
    // Unmatched → nearest earlier matched message, else nearest later, else fallback
    const resolved = owner.map((o, i) => {
      if (o) return o
      for (let j = i - 1; j >= 0; j--) if (owner[j]) return owner[j]!
      for (let j = i + 1; j < owner.length; j++) if (owner[j]) return owner[j]!
      fallbackMsgs++
      return fallback.id
    })

    const groups = new Map<string, typeof c.messages>()
    c.messages.forEach((m, i) => groups.set(resolved[i], [...(groups.get(resolved[i]) ?? []), m]))
    const keepFor = c.assignedToId && groups.has(c.assignedToId)
      ? c.assignedToId
      : [...groups.entries()].sort((a, b) => b[1].length - a[1].length)[0][0]

    const label = [...groups.entries()].map(([uid, ms]) => `${nameOf(uid)} ${ms.length}`).join(', ')
    if (groups.size === 1 && keepFor === c.assignedToId) { okCount++; console.log(`  ✓ ${c.fromEmail}: ${nameOf(keepFor)}`); continue }
    if (groups.size === 1) reowned++; else split++
    console.log(`→ ${c.fromEmail}: ${nameOf(c.assignedToId)} → ${groups.size === 1 ? nameOf(keepFor) : `split: ${label}`}`)
    c.messages.forEach((m, i) => console.log(`      ${m.createdAt.toISOString().slice(0, 10)} ${why[i]} → ${nameOf(resolved[i])}`))

    const lastOf = (ms: typeof c.messages) => {
      const last = ms[ms.length - 1]
      return { lastMessageAt: last.createdAt, lastMessagePreview: last.body?.slice(0, 500) || '📎 Attachment' }
    }
    for (const [uid, ms] of groups) {
      if (uid === keepFor) {
        if (APPLY) await db.emailInboxConversation.update({ where: { id: c.id }, data: { assignedToId: uid, ...lastOf(ms) } })
        continue
      }
      // A thread this rep already has with the sender (re-run) takes the messages, else a new one
      const target = await db.emailInboxConversation.findFirst({ where: { fromEmail: c.fromEmail, assignedToId: uid, id: { not: c.id } }, select: { id: true } })
      if (!target) newThreads++
      if (!APPLY) continue
      const convId = target?.id ?? (await db.emailInboxConversation.create({
        data: { fromEmail: c.fromEmail, fromName: c.fromName, subject: c.subject, assignedToId: uid, unreadCount: 0, ...lastOf(ms) },
        select: { id: true },
      })).id
      await db.emailInboxMessage.updateMany({ where: { id: { in: ms.map(m => m.id) } }, data: { conversationId: convId } })
      if (target) {
        const last = await db.emailInboxMessage.findFirst({ where: { conversationId: convId }, orderBy: { createdAt: 'desc' }, select: { createdAt: true, body: true } })
        if (last) await db.emailInboxConversation.update({ where: { id: convId }, data: { lastMessageAt: last.createdAt, lastMessagePreview: last.body?.slice(0, 500) || '📎 Attachment' } })
      }
    }
  }
  console.log(`\nthreads ${convs.length}: already right ${okCount}, owner changed ${reowned}, split ${split} (new threads ${newThreads}), messages → ${fallback.name} fallback ${fallbackMsgs}, fetch errors ${failed}${APPLY ? ' — APPLIED' : ' — dry run, add --apply'}`)
})().catch(e => { console.error('FAILED', e); process.exitCode = 1 }).finally(async () => { await db.$disconnect(); await centralDb.$disconnect() })
