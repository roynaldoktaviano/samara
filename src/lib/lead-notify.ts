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

const DEAL_MAKER_DEDUPE_MS = 2 * 60_000

export async function notifyNewLead(
  db: PrismaClient,
  leadId: string,
  // push: false for chat-born leads — the chat's own push already buzzed the phone.
  opts: { via: string; actorId?: string | null; tenantId?: string | null; push?: boolean },
): Promise<void> {
  try {
    const lead = await db.lead.findUnique({ where: { id: leadId }, select: { name: true, ownerId: true, deletedAt: true } })
    if (!lead || lead.deletedAt) return

    let recipients = lead.ownerId
      ? [lead.ownerId]
      : (await db.user.findMany({ where: { role: { in: ['ADMIN', 'OWNER'] } }, select: { id: true } })).map(u => u.id)
    recipients = recipients.filter(id => id !== opts.actorId)
    if (!recipients.length) return

    const alreadyTold = await db.notification.findMany({
      where: {
        userId: { in: recipients },
        type: 'LEAD_ASSIGNED',
        createdAt: { gte: new Date(Date.now() - DEAL_MAKER_DEDUPE_MS) },
        title: { contains: lead.name },
      },
      select: { userId: true },
    })
    const told = new Set(alreadyTold.map(n => n.userId))
    recipients = recipients.filter(id => !told.has(id))
    if (!recipients.length) return

    const title = `New lead: ${lead.name}`.slice(0, 300)
    const body = `via ${opts.via}${lead.ownerId ? '' : ' — not assigned yet'}`
    const link = leadLink(leadId)
    await db.notification.createMany({ data: recipients.map(userId => ({ userId, type: 'LEAD_NEW', title, body, link })) })
    emitTenantEvent(opts.tenantId, 'leads')
    if (opts.push !== false) for (const userId of recipients) {
      sendPushToUser(db, userId, { title, body, url: `/?open=${encodeURIComponent(link)}` }).catch(() => {})
    }
  } catch (e) {
    console.error('[lead-notify]', e)
  }
}
