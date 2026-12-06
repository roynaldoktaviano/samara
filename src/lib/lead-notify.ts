import type { PrismaClient } from '@prisma/client'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { sendPushToUser } from '@/lib/push'
import { leadLink } from '@/lib/chat-link'

// "New lead" notice (bell + toast + OS push + red badge on the Leads menu, see src/app/page.tsx).
// Called right after a Lead row is created by the app itself — website form, Meta lead form,
// WhatsApp / Instagram / Messenger / Email chat, manual entry. Freshsales sync/import never
// calls it (those are history, not new arrivals).
//
// Goes to the lead's owner; an unowned lead goes to ADMIN / OWNER (they hand it out), same
// audience as an unassigned chat. Skips the person who typed it in, and an owner the deal maker
// already told about this person seconds ago ("New enquiry: …" LEAD_ASSIGNED) — that notice
// counts toward the same Leads badge, so one is enough.
//
// On top of that, every new lead — whoever owns it — goes to the lead watchers (Roy, 5 Dec 2026:
// "semua leads dari semua sales kirim ke aku, sales cuma yang punya dia"). A watcher always gets
// the OS push, even for chat-born leads: the chat's own push only buzzed the owner's phone.

const DEAL_MAKER_DEDUPE_MS = 2 * 60_000

// Comma-separated emails in LEAD_WATCHER_EMAILS override the default.
const LEAD_WATCHER_EMAILS = (process.env.LEAD_WATCHER_EMAILS ?? 'roy@samarayachting.com')
  .split(',')
  .map(e => e.trim().toLowerCase())
  .filter(Boolean)

export async function notifyNewLead(
  db: PrismaClient,
  leadId: string,
  // push: false for chat-born leads — the chat's own push already buzzed the phone.
  opts: { via: string; actorId?: string | null; tenantId?: string | null; push?: boolean },
): Promise<void> {
  try {
    const lead = await db.lead.findUnique({
      where: { id: leadId },
      select: { name: true, ownerId: true, deletedAt: true, owner: { select: { name: true } } },
    })
    if (!lead || lead.deletedAt) return

    let recipients = lead.ownerId
      ? [lead.ownerId]
      : (await db.user.findMany({ where: { role: { in: ['ADMIN', 'OWNER'] } }, select: { id: true } })).map(u => u.id)
    recipients = recipients.filter(id => id !== opts.actorId)
    const link = leadLink(leadId)

    if (recipients.length) {
      const alreadyTold = await db.notification.findMany({
        where: {
          userId: { in: recipients },
          type: 'LEAD_ASSIGNED',
          createdAt: { gte: new Date(Date.now() - DEAL_MAKER_DEDUPE_MS) },
          // Same lead → same link (the deal maker writes leadLink of the card lead). Matching on the
          // title missed names the deal name reformats ("Budi  Santoso ", "A/B") → a double buzz.
          link,
        },
        select: { userId: true },
      })
      const told = new Set(alreadyTold.map(n => n.userId))
      recipients = recipients.filter(id => !told.has(id))
    }

    const watchers = LEAD_WATCHER_EMAILS.length
      ? (await db.user.findMany({
          where: { email: { in: LEAD_WATCHER_EMAILS, mode: 'insensitive' } },
          select: { id: true },
        }))
          .map(u => u.id)
          .filter(id => id !== opts.actorId && id !== lead.ownerId && !recipients.includes(id))
      : []

    // Nothing new to write — but the deal maker's notice for the owner (the reason they were
    // skipped) still needs the open page to refetch its bell.
    if (!recipients.length && !watchers.length) { emitTenantEvent(opts.tenantId, 'leads'); return }

    const title = `New lead: ${lead.name}`.slice(0, 300)
    const body = `via ${opts.via}${lead.ownerId ? '' : ' — not assigned yet'}`
    const watcherBody = `via ${opts.via} — ${lead.owner?.name ? `owner: ${lead.owner.name}` : 'not assigned yet'}`
    const url = `/?open=${encodeURIComponent(link)}`
    await db.notification.createMany({
      data: [
        ...recipients.map(userId => ({ userId, type: 'LEAD_NEW', title, body, link })),
        ...watchers.map(userId => ({ userId, type: 'LEAD_NEW', title, body: watcherBody, link })),
      ],
    })
    emitTenantEvent(opts.tenantId, 'leads')
    if (opts.push !== false) for (const userId of recipients) {
      sendPushToUser(db, userId, { title, body, url }).catch(() => {})
    }
    for (const userId of watchers) {
      sendPushToUser(db, userId, { title, body: watcherBody, url }).catch(() => {})
    }
  } catch (e) {
    console.error('[lead-notify]', e)
  }
}
