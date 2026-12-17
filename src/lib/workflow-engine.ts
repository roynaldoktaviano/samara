import { Prisma, type PrismaClient, type LeadQuality, type LeadStage, type Workflow, type WorkflowEnrollment } from '@prisma/client'
import { normalizeDesign, injectUnsubscribeUrl } from '@/lib/email-builder'
import { renderDesignHtml } from '@/lib/email-fonts'
import { htmlToText } from '@/lib/resend-mailer'
import { erpReplyAddress, sendBrandEmail } from '@/lib/lead-magnet'
import { appBaseUrl } from '@/lib/lead-magnet-tracking'
import { markEmailUnsubscribed } from '@/lib/subscribers'
import { sendPushToUser } from '@/lib/push'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { findStep, nextStepId, readSettings, readSteps, readTrigger, type WaitUnit, type WorkflowStep, type WorkflowTrigger } from '@/lib/workflow-def'

// Runs Marketing › Workflows (src/lib/workflow-def.ts). Every minute (src/instrumentation-node.ts):
//   1. enrol   — events since the workflow was published (read from the tables themselves, so it
//                doesn't matter which webhook / sync / screen wrote them). One enrolment per event,
//                and per person unless "can enter again" is on.
//   2. advance — everyone whose next step is due. Before each step the stop rules are checked
//                (replied / enquired / booked / unsubscribed), so nobody who answered gets another mail.
// A step runs at most once per person: its WorkflowLog row (unique) is written BEFORE the email goes
// out — after a crash in between, the email counts as unknown and is not sent a second time.

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const WITA_MS = 8 * HOUR
const UNIT_MS: Record<WaitUnit, number> = { minutes: MIN, hours: HOUR, days: DAY }
/** Events older than this are never enrolled (the server was down for days). */
const LOOKBACK_MS = 3 * DAY
const LOCK_MS = 10 * MIN
const BATCH = 100
/** Resend allows 2 requests / second. */
const SEND_GAP_MS = 550
const MAX_ATTEMPTS = 3
/** Trip-date emails go out from this hour WITA, not at midnight. */
const TRIP_SEND_HOUR = 9
const TRIP_STATUSES = ['confirmed', 'partially_paid', 'fully_paid', 'completed'] as const
/** Deals nobody just enquired with: imports and deals made by a booking. */
const NOT_AN_ENQUIRY = ['FRESHSALES', 'MIGRATED', 'BOOKING']

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const isUniqueError = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002'
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500)

// ─── 1. who enters ──────────────────────────────────────────────────────────

interface Entry { key: string; email: string | null; name: string | null; leadId?: string | null; customerId?: string | null; dealId?: string | null; bookingId?: string | null }

const DEAL_PERSON = {
  id: true, leadId: true, customerId: true,
  lead: { select: { name: true, email: true, deletedAt: true } }, customer: { select: { name: true, email: true } },
} satisfies Prisma.DealSelect
type DealPerson = Prisma.DealGetPayload<{ select: typeof DEAL_PERSON }>
const dealEntry = (key: string, d: DealPerson): Entry => ({
  key, dealId: d.id, leadId: d.leadId, customerId: d.customerId,
  email: d.lead?.email ?? d.customer?.email ?? null, name: d.lead?.name ?? d.customer?.name ?? null,
})

/** "2026-12-17" in WITA of an instant `addDays` from now. */
const witaDay = (d: Date, addDays = 0) => new Date(d.getTime() + WITA_MS + addDays * DAY).toISOString().slice(0, 10)

async function entriesFor(db: PrismaClient, t: WorkflowTrigger, since: Date, now: Date): Promise<Entry[]> {
  // Half a minute to settle: the intake code may still be filing the enquiry that came with the deal
  const created = { gte: since, lte: new Date(now.getTime() - 30_000) }
  // An agent's deal carries the agent's address, not the guest's — never put those through guest journeys
  const dealWhere: Prisma.DealWhereInput = {
    deletedAt: null, isTest: false, OR: [{ bookingType: null }, { bookingType: { not: 'AGENT' } }],
    ...(t.brand && { brand: t.brand as never }), ...(t.tripType && { tripType: t.tripType as never }),
  }
  switch (t.type) {
    case 'LEAD_MAGNET': {
      const rows = await db.leadMagnetSend.findMany({
        where: { createdAt: created, status: 'SENT', ...(t.brand && { brand: t.brand as never }) },
        select: { id: true, email: true, name: true, leadId: true, customerId: true }, orderBy: { createdAt: 'asc' },
      })
      return rows.map(r => ({ key: `MAGNET:${r.id}`, email: r.email, name: r.name, leadId: r.leadId, customerId: r.customerId }))
    }
    case 'SUBSCRIBED': {
      const rows = await db.newsletterSubscriber.findMany({
        where: { createdAt: created, source: 'NEWSLETTER', status: 'SUBSCRIBED', isJunk: false, ...(t.brand && { brand: t.brand }) },
        select: { id: true, email: true, name: true }, orderBy: { createdAt: 'asc' },
      })
      return rows.map(r => ({ key: `SUBSCRIBER:${r.id}`, email: r.email, name: r.name }))
    }
    case 'DEAL_CREATED': {
      const rows = await db.deal.findMany({
        where: { AND: [dealWhere, { createdAt: created }, t.channel ? { channel: t.channel } : { OR: [{ channel: null }, { channel: { notIn: NOT_AN_ENQUIRY } }] }] },
        select: DEAL_PERSON, orderBy: { createdAt: 'asc' },
      })
      return rows.map(d => dealEntry(`DEAL:${d.id}`, d))
    }
    case 'DEAL_STAGE': {
      const stage = t.stage as LeadStage
      const rows = await db.dealStageChange.findMany({
        // changedAt too: an imported Freshsales timeline writes years-old moves today
        where: { createdAt: created, changedAt: created, toStage: stage, deal: { AND: [dealWhere, { stage, ...(t.lostReason && { lostReason: t.lostReason as never }) }] } },
        select: { id: true, deal: { select: DEAL_PERSON } }, orderBy: { createdAt: 'asc' },
      })
      return rows.map(r => dealEntry(`STAGE:${r.id}`, r.deal))
    }
    case 'BEFORE_TRIP':
    case 'AFTER_TRIP': {
      if (new Date(now.getTime() + WITA_MS).getUTCHours() < TRIP_SEND_HOUR) return []
      const before = t.type === 'BEFORE_TRIP'
      const day = witaDay(now, before ? t.days! : -t.days!)
      const around = { gte: new Date(Date.parse(day) - 2 * DAY), lte: new Date(Date.parse(day) + 2 * DAY) }
      const rows = await db.booking.findMany({
        where: { status: { in: [...TRIP_STATUSES] as never }, ...(before ? { startDate: around } : { endDate: around }), ...(t.tripType && { tripType: t.tripType as never }) },
        select: { id: true, startDate: true, endDate: true, customerId: true, customer: { select: { name: true, email: true } } },
      })
      return rows.filter(b => witaDay(before ? b.startDate : b.endDate) === day)
        .map(b => ({ key: `${t.type}:${b.id}`, email: b.customer?.email ?? null, name: b.customer?.name ?? null, customerId: b.customerId, bookingId: b.id }))
    }
  }
}

const personKeyOf = (e: Entry) => e.email?.trim().toLowerCase() || (e.leadId ? `lead:${e.leadId}` : e.customerId ? `guest:${e.customerId}` : e.key)

async function enrolDue(db: PrismaClient, wf: Workflow, now: Date): Promise<number> {
  const trigger = readTrigger(wf.trigger), steps = readSteps(wf.steps)
  if (!trigger || !steps.length || !wf.activatedAt) return 0
  const since = new Date(Math.max(wf.activatedAt.getTime(), now.getTime() - LOOKBACK_MS))
  const entries = await entriesFor(db, trigger, since, now)
  if (!entries.length) return 0
  const { allowReentry } = readSettings(wf.settings)
  const known = await db.workflowEnrollment.findMany({
    where: { workflowId: wf.id, isTest: false, OR: [{ eventKey: { in: entries.map(e => e.key) } }, { personKey: { in: entries.map(personKeyOf) } }] },
    select: { eventKey: true, personKey: true, status: true },
  })
  const events = new Set(known.map(k => k.eventKey))
  // Re-entry allowed: only someone still inside is kept out
  const people = new Set(known.filter(k => !allowReentry || k.status === 'ACTIVE').map(k => k.personKey))
  let n = 0
  for (const e of entries) {
    const personKey = personKeyOf(e)
    if (events.has(e.key) || people.has(personKey)) continue
    people.add(personKey)
    try {
      await db.workflowEnrollment.create({
        data: {
          workflowId: wf.id, eventKey: e.key, personKey, email: e.email?.trim() || null, name: e.name?.trim() || null,
          leadId: e.leadId ?? null, customerId: e.customerId ?? null, dealId: e.dealId ?? null, bookingId: e.bookingId ?? null,
          currentStepId: steps[0].id, nextRunAt: now,
        },
      })
      n++
    } catch (err) { if (!isUniqueError(err)) throw err }
  }
  return n
}

// ─── what we know about a person ────────────────────────────────────────────

type Person = Awaited<ReturnType<typeof loadPerson>>
/** The lead / guest / deal behind an enrolment, looked up fresh: a subscriber may have become a lead since. */
async function loadPerson(db: PrismaClient, e: WorkflowEnrollment) {
  const byEmail = e.email ? { equals: e.email, mode: 'insensitive' as const } : null
  const leadSelect = { id: true, ownerId: true, lastInboundAt: true, marketingStatus: true } satisfies Prisma.LeadSelect
  const lead = (e.leadId ? await db.lead.findUnique({ where: { id: e.leadId }, select: leadSelect }) : null)
    ?? (byEmail ? await db.lead.findFirst({ where: { email: byEmail }, orderBy: [{ deletedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }], select: leadSelect }) : null)
  const dealSelect = { id: true, stage: true, tripType: true, ownerId: true } satisfies Prisma.DealSelect
  const deal = (e.dealId ? await db.deal.findFirst({ where: { id: e.dealId, deletedAt: null }, select: dealSelect }) : null)
    ?? (lead ? await db.deal.findFirst({ where: { leadId: lead.id, deletedAt: null }, orderBy: { createdAt: 'desc' }, select: dealSelect }) : null)
  return { lead, deal, byEmail }
}

const AUTO_REPLY = /(out of (the )?office|automatic reply|auto[- ]?reply|autoreply|away from (my|the) (desk|office)|undeliverable|delivery status notification)/i

async function hasReplied(db: PrismaClient, e: WorkflowEnrollment, p: Person): Promise<boolean> {
  if (p.byEmail) {
    const mails = await db.emailInboxMessage.findMany({
      where: { direction: 'IN', createdAt: { gt: e.startedAt }, conversation: { fromEmail: p.byEmail } },
      select: { body: true, conversation: { select: { subject: true } } }, take: 10, orderBy: { createdAt: 'desc' },
    })
    if (mails.some(m => !AUTO_REPLY.test(`${m.conversation.subject} ${(m.body ?? '').slice(0, 300)}`))) return true
    // Only an out-of-office came back: it also moved the lead's lastInboundAt, so don't read that below
    if (mails.length) return false
  }
  return !!p.lead?.lastInboundAt && p.lead.lastInboundAt > e.startedAt
}

const hasBooked = async (db: PrismaClient, e: WorkflowEnrollment, p: Person) => {
  const or: Prisma.BookingWhereInput[] = [
    ...(p.byEmail ? [{ customer: { email: p.byEmail } }] : []), ...(e.customerId ? [{ customerId: e.customerId }] : []),
    ...(p.lead ? [{ deals: { some: { leadId: p.lead.id } } }] : []),
  ]
  return or.length > 0 && !!(await db.booking.findFirst({ where: { createdAt: { gt: e.startedAt }, status: { not: 'cancelled' }, OR: or }, select: { id: true } }))
}

const hasEnquired = async (db: PrismaClient, e: WorkflowEnrollment, p: Person) => {
  const or: Prisma.InquiryWhereInput[] = [
    ...(p.lead ? [{ leadId: p.lead.id }] : []), ...(e.customerId ? [{ customerId: e.customerId }] : []),
  ]
  // LEAD_MAGNET inquiries are the PDF request itself, filed on the lead later (src/lib/lead-magnet-lead.ts)
  return or.length > 0 && !!(await db.inquiry.findFirst({ where: { createdAt: { gt: e.startedAt }, source: { not: 'LEAD_MAGNET' }, OR: or }, select: { id: true } }))
}

async function stopReason(db: PrismaClient, wf: Workflow, e: WorkflowEnrollment, p: Person): Promise<string | null> {
  if (p.byEmail) {
    // Unsubscribed (or bounced / complained) since they joined. Before that → only their emails are skipped.
    const u = await db.emailUnsubscribe.findFirst({ where: { email: p.byEmail, createdAt: { gt: e.startedAt } }, select: { reason: true } })
    if (u) return u.reason === 'bounced' ? 'Email bounced' : u.reason === 'complained' ? 'Marked as spam' : 'Unsubscribed'
  }
  const s = readSettings(wf.settings)
  if (s.stopOnReply && await hasReplied(db, e, p)) return 'Replied'
  if (s.stopOnEnquiry && await hasEnquired(db, e, p)) return 'Sent an enquiry'
  if (s.stopOnBooking && await hasBooked(db, e, p)) return 'Made a booking'
  return null
}

// ─── steps ──────────────────────────────────────────────────────────────────

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
/** {{first_name}} / {{guest_name}}, {{full_name}} / {{guest_full_name}}, {{email}} — everything else is left alone. */
function merge(text: string, e: { name: string | null; email: string | null }, html = false): string {
  const full = e.name?.replace(/\s+/g, ' ').trim() || ''
  const first = full.includes('@') ? '' : full.split(' ')[0] ?? ''
  const vars: Record<string, string> = {
    first_name: first || 'there', guest_name: first || 'there', full_name: full || e.email || 'there', guest_full_name: full || 'there', email: e.email ?? '',
  }
  return text.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (m, k: string) => {
    const v = vars[k.toLowerCase()]
    return v === undefined ? m : html ? escapeHtml(v) : v
  })
}

/** Why this address may not get this email, or null. */
async function emailBlocked(db: PrismaClient, e: WorkflowEnrollment, p: Person, kind: 'MARKETING' | 'SERVICE'): Promise<string | null> {
  if (!e.email || !p.byEmail) return 'No email address'
  const [unsub, sub] = await Promise.all([
    db.emailUnsubscribe.findFirst({ where: { email: p.byEmail }, select: { id: true } }),
    db.newsletterSubscriber.findFirst({ where: { email: p.byEmail }, select: { status: true, consent: true, isJunk: true } }),
  ])
  if (unsub || sub?.status === 'UNSUBSCRIBED') return 'Unsubscribed'
  if (sub?.isJunk) return 'Junk or test address'
  if (kind === 'SERVICE') return null
  // Same rule as campaigns: a form lead / lead-magnet guest who didn't tick the updates box gets no marketing mail
  if (sub) return sub.consent ? null : 'Did not agree to marketing emails'
  return p.lead?.marketingStatus === 'UNSUBSCRIBED' ? 'Did not agree to marketing emails' : null
}

type StepResult = { status: 'DONE' | 'SENT' | 'SKIPPED' | 'FAILED'; message?: string; resendId?: string; retry?: boolean }

async function sendStepEmail(db: PrismaClient, tenantId: string, step: WorkflowStep, e: WorkflowEnrollment): Promise<StepResult> {
  const template = step.templateId ? await db.emailTemplate.findUnique({ where: { id: step.templateId }, select: { name: true, blocksJson: true } }) : null
  if (!template) return { status: 'FAILED', message: 'The email template no longer exists' }
  const base = appBaseUrl()
  const page = e.isTest ? '#' : `${base}/unsubscribe?token=${e.unsubscribeToken}`
  const html = merge(injectUnsubscribeUrl(await renderDesignHtml(db, normalizeDesign(template.blocksJson)), page), e, true)
  const subject = `${e.isTest ? '[Test] ' : ''}${merge(step.subject ?? '', e)}`
  const r = await sendBrandEmail(tenantId, {
    to: e.email!, subject, html, text: htmlToText(html), senderName: step.fromName ?? null, senderEmail: step.fromEmail ?? null,
    // Replies land in Chat › Email, which is how the workflow knows someone answered
    replyTo: await erpReplyAddress(tenantId, null), attachmentUrl: null,
    ...(!e.isTest && { headers: { 'List-Unsubscribe': `<${base}/api/marketing/unsubscribe?token=${e.unsubscribeToken}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }),
  })
  await sleep(SEND_GAP_MS)
  if (r.ok) return { status: 'SENT', message: subject, resendId: r.id }
  // Refused before anything was sent → safe to try again. A dropped connection is not: it may have gone out.
  return { status: 'FAILED', message: r.error, retry: /too many requests|rate limit/i.test(r.error) }
}

async function runStep(db: PrismaClient, tenantId: string, step: WorkflowStep, e: WorkflowEnrollment, p: Person): Promise<StepResult> {
  if (step.type === 'EMAIL') {
    const blocked = e.isTest ? null : await emailBlocked(db, e, p, step.emailKind ?? 'MARKETING')
    return blocked ? { status: 'SKIPPED', message: blocked } : sendStepEmail(db, tenantId, step, e)
  }
  if (e.isTest) return { status: 'SKIPPED', message: 'Test run: not carried out' }
  const title = merge(step.title ?? '', e), body = merge(step.body ?? '', e)
  const assignee = async () => {
    const id = !step.assignTo || step.assignTo === 'OWNER' ? p.deal?.ownerId ?? p.lead?.ownerId ?? null : step.assignTo
    return id && (await db.user.findUnique({ where: { id }, select: { id: true } })) ? id : null
  }
  switch (step.type) {
    case 'TASK': {
      const userId = await assignee()
      if (!userId) return { status: 'SKIPPED', message: 'Nobody to give it to (no sales owner)' }
      const due = new Date(Date.now() + (step.amount ?? 1) * UNIT_MS[step.unit ?? 'days'])
      await db.todo.create({ data: { userId, title: title.slice(0, 300), notes: body || null, type: 'Workflow', priority: 'MEDIUM', dueDate: due, dueAt: due, dealId: p.deal?.id ?? null } })
      emitTenantEvent(tenantId, 'my-works')
      return { status: 'DONE', message: title }
    }
    case 'NOTIFY': {
      const userId = await assignee()
      if (!userId) return { status: 'SKIPPED', message: 'Nobody to notify (no sales owner)' }
      const text = body || e.name || e.email || ''
      await db.notification.create({ data: { userId, type: 'WORKFLOW', title: title.slice(0, 300), body: text } })
      await sendPushToUser(db, userId, { title, body: text, url: '/' }).catch(() => {})
      return { status: 'DONE', message: title }
    }
    case 'NOTE':
      if (!p.deal) return { status: 'SKIPPED', message: 'No deal to write on' }
      await db.dealNote.create({ data: { dealId: p.deal.id, kind: 'SYSTEM', body } })
      return { status: 'DONE' }
    case 'LEAD_QUALITY':
      if (!p.lead) return { status: 'SKIPPED', message: 'Not a lead yet' }
      await db.lead.update({ where: { id: p.lead.id }, data: { leadQuality: step.quality as LeadQuality } })
      return { status: 'DONE', message: step.quality }
    case 'UNSUBSCRIBE':
      if (!e.email) return { status: 'SKIPPED', message: 'No email address' }
      await db.emailUnsubscribe.upsert({ where: { email: e.email }, update: {}, create: { email: e.email, reason: 'workflow' } })
      await markEmailUnsubscribed(db, e.email)
      return { status: 'DONE' }
    default:
      return { status: 'DONE' }
  }
}

async function checkIf(db: PrismaClient, step: WorkflowStep, e: WorkflowEnrollment, p: Person): Promise<boolean> {
  const mails = () => db.workflowLog.findMany({ where: { enrollmentId: e.id, stepType: 'EMAIL', status: 'SENT' }, orderBy: { createdAt: 'desc' }, select: { openedAt: true, clickedAt: true } })
  switch (step.check) {
    case 'REPLIED': return hasReplied(db, e, p)
    // A click counts as opened: many mail apps block the open pixel
    case 'OPENED_LAST': { const m = (await mails())[0]; return !!(m?.openedAt || m?.clickedAt) }
    case 'CLICKED_LAST': return !!(await mails())[0]?.clickedAt
    case 'OPENED_ANY': return (await mails()).some(m => m.openedAt || m.clickedAt)
    case 'CLICKED_ANY': return (await mails()).some(m => m.clickedAt)
    case 'BOOKED': return hasBooked(db, e, p)
    case 'IS_LEAD': return !!p.lead
    case 'DEAL_STAGE': return p.deal?.stage === step.value
    case 'TRIP_TYPE': return p.deal?.tripType === step.value
    default: return false
  }
}

// ─── 2. moving people along ─────────────────────────────────────────────────

const finish = (db: PrismaClient, id: string, status: 'COMPLETED' | 'STOPPED', reason: string | null) =>
  db.workflowEnrollment.update({ where: { id }, data: { status, stopReason: reason, finishedAt: new Date(), lockedUntil: null, waitingStepId: null, wakeOnReply: false } })

/** Runs one person's steps until they must wait or the path ends. `testBranch`: which way a test run goes at an If. */
async function advance(db: PrismaClient, tenantId: string, wf: Workflow, enrollmentId: string, testBranch?: 'yes' | 'no'): Promise<void> {
  const now = new Date()
  const claimed = await db.workflowEnrollment.updateMany({
    where: { id: enrollmentId, status: 'ACTIVE', OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
    data: { lockedUntil: new Date(now.getTime() + LOCK_MS) },
  })
  if (!claimed.count) return
  const e = await db.workflowEnrollment.findUniqueOrThrow({ where: { id: enrollmentId } })
  const steps = readSteps(wf.steps)

  for (let guard = 0; guard < 200; guard++) {
    if (!e.currentStepId) { await finish(db, e.id, 'COMPLETED', null); return }
    const p = await loadPerson(db, e)
    const stop = e.isTest ? null : await stopReason(db, wf, e, p)
    if (stop) { await finish(db, e.id, 'STOPPED', stop); return }
    const step = findStep(steps, e.currentStepId)
    if (!step) { await finish(db, e.id, 'STOPPED', 'The step they were on was removed from the workflow'); return }

    let next = nextStepId(steps, step.id)
    if (step.type === 'WAIT' && !e.isTest) {
      if (e.waitingStepId !== step.id) {
        const nextRunAt = new Date(Date.now() + (step.amount ?? 1) * UNIT_MS[step.unit ?? 'days'])
        await db.workflowEnrollment.update({ where: { id: e.id }, data: { currentStepId: step.id, waitingStepId: step.id, nextRunAt, wakeOnReply: !!step.untilReply, lockedUntil: null } })
        return
      }
      const early = e.nextRunAt > new Date()
      if (early && !(step.untilReply && await hasReplied(db, e, p))) { await db.workflowEnrollment.update({ where: { id: e.id }, data: { lockedUntil: null } }); return }
      await db.workflowLog.upsert({ where: { enrollmentId_stepId: { enrollmentId: e.id, stepId: step.id } }, update: {}, create: { workflowId: wf.id, enrollmentId: e.id, stepId: step.id, stepType: step.type, status: 'DONE', message: early ? 'They replied' : null } })
    } else {
      // The log row is the "this step has been started" mark — see the header.
      let logId: string | null = null
      try {
        logId = (await db.workflowLog.create({ data: { workflowId: wf.id, enrollmentId: e.id, stepId: step.id, stepType: step.type, status: 'RUNNING' }, select: { id: true } })).id
      } catch (err) {
        if (!isUniqueError(err)) throw err
        await db.workflowLog.updateMany({ where: { enrollmentId: e.id, stepId: step.id, status: 'RUNNING' }, data: { status: 'FAILED', message: 'Interrupted by a server restart. Not repeated, to avoid sending twice' } })
      }
      if (step.type === 'IF') {
        const yes = e.isTest ? testBranch === 'yes' : await checkIf(db, step, e, p)
        next = (yes ? step.yes : step.no)?.[0]?.id ?? null
        if (logId) await db.workflowLog.update({ where: { id: logId }, data: { status: 'DONE', message: yes ? 'Yes' : 'No' } })
      } else if (logId) {
        const r = step.type === 'WAIT' ? { status: 'SKIPPED', message: 'Test run: no waiting' } as StepResult
          : await runStep(db, tenantId, step, e, p).catch((err): StepResult => ({ status: 'FAILED', message: errText(err) }))
        if (r.retry && !e.isTest && e.attempts + 1 < MAX_ATTEMPTS) {
          await db.workflowLog.delete({ where: { id: logId } })
          await db.workflowEnrollment.update({ where: { id: e.id }, data: { currentStepId: step.id, attempts: e.attempts + 1, nextRunAt: new Date(Date.now() + 5 * MIN), lockedUntil: null } })
          return
        }
        await db.workflowLog.update({ where: { id: logId }, data: { status: r.status, message: r.message?.slice(0, 500) ?? null, resendId: r.resendId ?? null } })
      }
      if (step.type === 'END') next = null
    }
    e.currentStepId = next
    e.waitingStepId = null
    e.attempts = 0
    await db.workflowEnrollment.update({ where: { id: e.id }, data: { currentStepId: next, waitingStepId: null, wakeOnReply: false, attempts: 0, lockedUntil: new Date(Date.now() + LOCK_MS) } })
  }
}

/** One pass over a tenant: enrol, then advance everyone who is due. */
export async function runWorkflowsTick(db: PrismaClient, tenantId: string): Promise<{ enrolled: number; advanced: number }> {
  const active = await db.workflow.findMany({ where: { status: 'ACTIVE' } })
  if (!active.length) return { enrolled: 0, advanced: 0 }
  const now = new Date()
  let enrolled = 0
  for (const wf of active) {
    try { enrolled += await enrolDue(db, wf, now) } catch (err) { console.error(`[workflows] "${wf.name}" enrol failed:`, err) }
  }
  const byId = new Map(active.map(w => [w.id, w]))
  const open = { status: 'ACTIVE', workflowId: { in: active.map(w => w.id) }, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] } satisfies Prisma.WorkflowEnrollmentWhereInput
  const due = await db.workflowEnrollment.findMany({ where: { ...open, nextRunAt: { lte: now } }, orderBy: { nextRunAt: 'asc' }, take: BATCH, select: { id: true, workflowId: true } })
  // "Wait until they reply": woken by the reply, so looked at before their time is up
  const listening = await db.workflowEnrollment.findMany({ where: { ...open, wakeOnReply: true, nextRunAt: { gt: now } }, orderBy: { nextRunAt: 'asc' }, take: 300 })
  const woken: typeof due = []
  for (const e of listening) if (await hasReplied(db, e, await loadPerson(db, e))) woken.push({ id: e.id, workflowId: e.workflowId })

  let advanced = 0
  for (const e of [...due, ...woken]) {
    try { await advance(db, tenantId, byId.get(e.workflowId)!, e.id); advanced++ } catch (err) {
      console.error(`[workflows] enrolment ${e.id} failed:`, err)
      // Try again in 10 minutes instead of every minute
      await db.workflowEnrollment.updateMany({ where: { id: e.id, status: 'ACTIVE' }, data: { lockedUntil: new Date(Date.now() + LOCK_MS) } }).catch(() => {})
    }
  }
  return { enrolled, advanced }
}

/** "Test workflow": sends every email of one path to `to` right now, without waiting; nothing else is carried out. */
export async function runWorkflowTest(db: PrismaClient, tenantId: string, wf: Workflow, p: { to: string; name: string | null; branch: 'yes' | 'no' }) {
  const steps = readSteps(wf.steps)
  const e = await db.workflowEnrollment.create({
    data: { workflowId: wf.id, eventKey: `TEST:${Date.now()}`, personKey: `test:${p.to.toLowerCase()}`, email: p.to, name: p.name, isTest: true, currentStepId: steps[0]?.id ?? null },
    select: { id: true },
  })
  await advance(db, tenantId, wf, e.id, p.branch)
  return db.workflowLog.findMany({ where: { enrollmentId: e.id }, orderBy: { createdAt: 'asc' }, select: { stepId: true, stepType: true, status: true, message: true } })
}
