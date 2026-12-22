/**
 * One-off (2026-12-22): inbound emails used to be saved as text only, so newsletters / template
 * mails showed in Chat › Email as a wall of tracking URLs. The webhook now also keeps the email's
 * own HTML (EmailInboxMessage.bodyHtml, sanitized by src/lib/email-inbound-html.ts). This re-reads
 * every older inbound message from Resend and fills bodyHtml. Text body / everything else untouched.
 *
 *   RESEND_API_KEY=re_... npx tsx scripts/backfill-inbound-email-html.ts            # dry run
 *   RESEND_API_KEY=re_... npx tsx scripts/backfill-inbound-email-html.ts --apply
 *   (--tenant=siloina for the other tenant; DATABASE_URL must point at that tenant's DB)
 *
 * RESEND_API_KEY must be the prod key (server .env) — falls back to the tenant secret.
 */
import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import { Resend } from 'resend'
import { centralDb } from '@/lib/central-db'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { sanitizeInboundEmailHtml } from '@/lib/email-inbound-html'

const APPLY = process.argv.includes('--apply')
const SLUG = process.argv.find(a => a.startsWith('--tenant='))?.split('=')[1] ?? 'samara'
const db = new PrismaClient()
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

;(async () => {
  const t = await centralDb.tenant.findFirst({ where: { slug: SLUG }, select: { id: true } })
  if (!t) throw new Error(`tenant ${SLUG} not found`)
  const key = process.env.RESEND_API_KEY || await getTenantSecret(t.id, 'resendApiKey')
  if (!key) throw new Error('no Resend key')
  const resend = new Resend(key)

  const msgs = await db.emailInboxMessage.findMany({
    where: { direction: 'IN', bodyHtml: null, providerMessageId: { not: null } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, providerMessageId: true, createdAt: true, conversation: { select: { fromEmail: true, subject: true } } },
  })
  console.log(`${msgs.length} inbound message(s) without HTML on ${SLUG}${APPLY ? '' : ' (dry run)'}`)

  let filled = 0, textOnly = 0, failed = 0
  for (const m of msgs) {
    let html: string | null | undefined
    let err = ''
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await resend.emails.receiving.get(m.providerMessageId!).catch(e => ({ data: null, error: { message: String(e) } }))
      await sleep(600)
      if (r.data) { html = r.data.html; err = ''; break }
      err = r.error?.message ?? 'unknown error'
      if (!/rate|429|too many/i.test(err)) break
      await sleep(2000)
    }
    const label = `${m.createdAt.toISOString().slice(0, 10)} ${m.conversation.fromEmail} — ${m.conversation.subject}`
    if (err) { failed++; console.log(`  ! ${label}: ${err}`); continue }
    const clean = sanitizeInboundEmailHtml(html)
    if (!clean) { textOnly++; console.log(`  - ${label}: no HTML part`); continue }
    filled++
    console.log(`  + ${label}: ${Math.round(clean.length / 1024)} KB`)
    if (APPLY) await db.emailInboxMessage.update({ where: { id: m.id }, data: { bodyHtml: clean } })
  }
  console.log(`\n${APPLY ? 'filled' : 'would fill'} ${filled}, text-only ${textOnly}, failed ${failed}`)
  await db.$disconnect()
  await centralDb.$disconnect()
})().catch(async e => { console.error(e); await db.$disconnect(); process.exit(1) })
