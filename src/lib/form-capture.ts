import { Prisma, type PrismaClient } from '@prisma/client'
import { normEmail, normPhone } from '@/lib/freshsales-erp-sync'
import { formContact, formPageUrl, formPayloadToJsonSafe, ingestWebsiteForm, isIgnoredForm, pickField } from '@/lib/website-form-intake'

// Website form submits the website itself never accepted — saved by the ERP (Roy, 9 Dec 2026).
//
// Until now Freshsales' own tracker (fw-cdn.com, on mischiefvoyage.com / otiumyacht.com / phinisi.com)
// read every form in the browser on submit, before Contact Form 7 checked it on the server. When CF7
// then refused the submit (reCAPTCHA gave no token in an Instagram / Facebook in-app browser → spam,
// a validation error, a mail failure) the lead still reached Freshsales and, from there, the ERP via
// the Freshsales sync — but never the ERP webhook: ~40% of the Mischief landing-page leads in Dec.
// With Freshsales disconnected those leads would be lost, so the plugin now does the same:
//
//   1. Browser, on submit: a capture id goes into the form (hidden input samara_capture_id) and the
//      form's fields are sent to the site's /wp-json/samara/v1/form-capture → WordPress adds IP, UA,
//      cookies, first touch (same as the server copy) → POST /api/webhooks/form-capture (kind capture).
//      After CF7 / Elementor answer, the browser sends what it saw (kind status).
//   2. Server: the normal CF7 / Elementor hook posts to /api/webhooks/cf7 with the same capture id →
//      markServerCopy() — that one makes the lead, as before.
//   3. This job, every minute: a capture with contact details whose server copy hasn't come after
//      RESCUE_AFTER_MS becomes the lead itself (ingestWebsiteForm with `rescued`), unless the same
//      person's form already reached the ERP around then (a second, successful submit) — superseded.
//      A server copy arriving after the rescue (the plugin's WP-Cron retry queue) is dropped as a
//      duplicate by markServerCopy, so it never makes a second enquiry.
//
// Plugin 2026.12.22.1 (Roy, 22 Dec: "kirim duluan datanya ke erp sebelum form itu proses"): the copy
// is sent the moment Submit is pressed — before CF7, reCAPTCHA or the site's own checks — so also an
// unfinished form (required field empty, reCAPTCHA stuck, a script that stopped the submit) is saved,
// with the empty required fields in samara_missing_fields. Every press is its own capture; when the
// same person pressed several times, only the last one becomes the lead (supersededByLaterAttempt).

export const CAPTURE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/
// The server copy normally lands within seconds; its retry queue tries again after 1 min. A guest
// told to fill a required field gets this long to fix it and send it properly before the unfinished
// copy is saved as the lead.
const RESCUE_AFTER_MS = 10 * 60_000
// Older than this and still unprocessed (server down for days) → left alone, reported instead.
const RESCUE_MAX_AGE_MS = 3 * 24 * 60 * 60_000
// Another website enquiry from the same person within this window of the capture → superseded.
const SAME_PERSON_WINDOW_MS = 60 * 60_000
// More captures than this from one IP in an hour = a script, not a guest.
const MAX_PER_IP_PER_HOUR = 15

// First plugin version whose CF7 capture is only sent when CF7 itself sends the form.
const CF7_SENDS_ONLY_REAL_SUBMITS = '2026.12.09.2'

const HONEYPOT_RE = /(^|_)(hp|honeypot|field_hp|website_url_hp)$/i

function website(pageUrl: string): string | null {
  try { return pageUrl ? new URL(pageUrl).hostname.replace(/^www\./, '') : null } catch { return null }
}

/** Browser copy (kind "capture") or the browser's view of the result (kind "status"). */
export async function recordCapture(db: PrismaClient, body: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
  const captureId = typeof body.capture_id === 'string' ? body.capture_id : ''
  if (!CAPTURE_ID_RE.test(captureId)) return { ok: false, error: 'bad capture_id' }

  if (body.kind === 'status') {
    const status = typeof body.status === 'string' ? body.status.slice(0, 40) : null
    if (!status) return { ok: false, error: 'no status' }
    // The status can beat the capture (two beacons) — create the row, the capture fills it later.
    await db.formCapture.upsert({
      where: { captureId },
      create: { captureId, clientStatus: status },
      update: { clientStatus: status },
    })
    return { ok: true }
  }

  const fields = (body.fields && typeof body.fields === 'object' ? body.fields : {}) as Record<string, unknown>
  const data = formPayloadToJsonSafe(fields)
  const pageUrl = formPageUrl(data)
  const { email, phone } = formContact(data)
  const row = {
    formKind: typeof body.form_kind === 'string' ? body.form_kind.slice(0, 20) : null,
    formId: pickField(data, 'form_id', '_wpcf7') || null,
    website: website(pageUrl),
    pageUrl: pageUrl || null,
    payload: data as Prisma.InputJsonValue,
    visitorIp: pickField(data, 'visitor_ip') || null,
    hasContact: !!(email || phone),
  }
  await db.formCapture.upsert({ where: { captureId }, create: { captureId, ...row }, update: row })
  return { ok: true }
}

/**
 * Called by the CF7 webhook for a server copy carrying a capture id. Returns true when the ERP already
 * saved this submit from the browser copy — the caller then stores nothing (no second enquiry).
 */
export async function serverCopyAlreadyRescued(db: PrismaClient, captureId: string): Promise<boolean> {
  if (!CAPTURE_ID_RE.test(captureId)) return false
  const row = await db.formCapture.findUnique({ where: { captureId }, select: { outcome: true } }).catch(() => null)
  return row?.outcome === 'rescued' || row?.outcome === 'rescuing'
}

/** The server copy arrived (and made / joined the lead) → the capture needs no rescue. */
export async function markServerCopy(db: PrismaClient, captureId: string, owner: { leadId?: string | null; customerId?: string | null } = {}): Promise<void> {
  if (!CAPTURE_ID_RE.test(captureId)) return
  const now = new Date()
  const existing = await db.formCapture.findUnique({ where: { captureId }, select: { outcome: true } }).catch(() => null)
  if (existing?.outcome === 'rescued' || existing?.outcome === 'rescuing') {
    await db.formCapture.update({ where: { captureId }, data: { serverAt: now } }).catch(() => {})
    return
  }
  await db.formCapture.upsert({
    where: { captureId },
    create: { captureId, serverAt: now, processedAt: now, outcome: 'server', leadId: owner.leadId ?? null, customerId: owner.customerId ?? null },
    update: { serverAt: now, processedAt: now, outcome: 'server', leadId: owner.leadId ?? null, customerId: owner.customerId ?? null },
  }).catch(err => console.error('[form-capture] markServerCopy', err))
}

/** Same person's website enquiry already in the ERP around the capture time? */
async function samePersonEnquiry(db: PrismaClient, email: string, phone: string, at: Date): Promise<boolean> {
  const e = normEmail(email), p = normPhone(phone)
  if (!e && !p) return false
  const rows = await db.$queryRawUnsafe<{ email: string | null; phone: string | null }[]>(`
    SELECT coalesce(l.email, c.email) email, coalesce(l.phone, c.phone) phone
      FROM "Inquiry" i
      LEFT JOIN "Lead" l ON l.id = i."leadId"
      LEFT JOIN "Customer" c ON c.id = i."customerId"
     WHERE i.source = 'CF7' AND i."createdAt" BETWEEN $1 AND $2`,
    new Date(+at - SAME_PERSON_WINDOW_MS), new Date(+at + SAME_PERSON_WINDOW_MS))
  return rows.some(r => (e && normEmail(r.email) === e) || (p && normPhone(r.phone) === p))
}

/** A later press of Submit by the same person (still waiting, or already handled) → this one is stale. */
async function supersededByLaterAttempt(db: PrismaClient, c: { id: string; createdAt: Date }, email: string, phone: string): Promise<boolean> {
  const e = normEmail(email), p = normPhone(phone)
  if (!e && !p) return false
  const later = await db.formCapture.findMany({
    where: { id: { not: c.id }, hasContact: true, payload: { not: Prisma.DbNull }, createdAt: { gt: c.createdAt, lte: new Date(+c.createdAt + SAME_PERSON_WINDOW_MS) } },
    select: { payload: true, outcome: true },
    take: 50,
  })
  return later.some(l => {
    if (l.outcome?.startsWith('skipped:')) return false
    const x = formContact((l.payload ?? {}) as Record<string, unknown>)
    return (e && normEmail(x.email) === e) || (p && normPhone(x.phone) === p)
  })
}

export type RescueRun = { rescued: number; superseded: number; skipped: number; failed: number }

/** One pass: rescue the captures whose server copy never came. Safe to run concurrently with webhooks. */
export async function processFormCaptures(db: PrismaClient, tenant: { id: string; slug: string }, log: (m: string) => void = console.log): Promise<RescueRun> {
  const run: RescueRun = { rescued: 0, superseded: 0, skipped: 0, failed: 0 }
  const now = Date.now()
  const due = await db.formCapture.findMany({
    where: {
      processedAt: null, serverAt: null, payload: { not: Prisma.DbNull },
      createdAt: { lte: new Date(now - RESCUE_AFTER_MS), gte: new Date(now - RESCUE_MAX_AGE_MS) },
    },
    orderBy: { createdAt: 'asc' },
    take: 50,
  })
  for (const c of due) {
    const done = (outcome: string, owner: { leadId?: string | null; customerId?: string | null } = {}) =>
      // Only if still untouched — a server copy that landed meanwhile wins.
      db.formCapture.updateMany({ where: { id: c.id, processedAt: null, serverAt: null }, data: { processedAt: new Date(), outcome, leadId: owner.leadId ?? null, customerId: owner.customerId ?? null } })
    try {
      const data = (c.payload ?? {}) as Record<string, unknown>
      const { email, phone, phoneE164 } = formContact(data)
      // A typed "123" is no way to reach anyone: a real email or a phone that makes a valid number.
      if (!c.hasContact || (!email && !phoneE164)) { await done('skipped:no_contact'); run.skipped++; continue }
      // Plugin 2026.12.09.1 sent the copy of every CF7 submit attempt, also ones the site's own
      // script stopped before CF7 (Otium card: bad phone, empty name) — CF7 never answered those
      // (no clientStatus), so they are not a refused form but an unfinished one. From .2 on the copy
      // of a CF7 form is only sent when CF7 really sends it.
      if (c.formKind === 'cf7' && !c.clientStatus && pickField(data, 'samara_erp_plugin') < CF7_SENDS_ONLY_REAL_SUBMITS) {
        await done('skipped:no_cf7_answer'); run.skipped++; continue
      }
      if (Object.entries(data).some(([k, v]) => HONEYPOT_RE.test(k) && typeof v === 'string' && v.trim())) { await done('skipped:honeypot'); run.skipped++; continue }
      if (await isIgnoredForm(db, data)) { await done('skipped:ignored_form'); run.skipped++; continue }
      if (c.visitorIp) {
        const fromIp = await db.formCapture.count({ where: { visitorIp: c.visitorIp, createdAt: { gte: new Date(+c.createdAt - 60 * 60_000), lte: c.createdAt } } })
        if (fromIp > MAX_PER_IP_PER_HOUR) { await done('skipped:rate'); run.skipped++; continue }
      }
      if (await samePersonEnquiry(db, email, phone, c.createdAt)) { await done('superseded'); run.superseded++; continue }
      if (await supersededByLaterAttempt(db, c, email, phone)) { await done('superseded'); run.superseded++; continue }

      // Claim it first, so a second worker / a late server copy can't make it twice.
      const claim = await db.formCapture.updateMany({ where: { id: c.id, processedAt: null, serverAt: null }, data: { processedAt: new Date(), outcome: 'rescuing' } })
      if (!claim.count) continue
      const r = await ingestWebsiteForm(db, tenant, { ...data, samara_capture_id: c.captureId }, { rescued: { clientStatus: c.clientStatus } })
      if (!r.ok) {
        await db.formCapture.update({ where: { id: c.id }, data: { outcome: `skipped:${r.reason}` } })
        run.skipped++
      } else if ('skipped' in r) {
        await db.formCapture.update({ where: { id: c.id }, data: { outcome: r.skipped === 'ignored_form' ? 'skipped:ignored_form' : r.skipped } })
        run.skipped++
      } else {
        await db.formCapture.update({ where: { id: c.id }, data: { outcome: 'rescued', ...(r.ownerType === 'customer' ? { customerId: r.ownerId } : { leadId: r.ownerId }) } })
        run.rescued++
        log(`[form-capture] ${tenant.slug}: rescued ${c.captureId} (${c.website ?? '?'} ${c.clientStatus ?? 'no answer'}) → ${r.ownerType} ${r.ownerId}`)
      }
    } catch (err) {
      run.failed++
      console.error('[form-capture] rescue failed', c.captureId, err)
      // Back in the queue for the next pass (the claim is undone), unless it's too old by then.
      await db.formCapture.updateMany({ where: { id: c.id, outcome: 'rescuing' }, data: { processedAt: null, outcome: null } }).catch(() => {})
    }
  }
  return run
}

export type CaptureDaySummary = {
  total: number
  withContact: number
  server: number
  rescued: { name: string; email: string | null; website: string | null; clientStatus: string | null; at: Date; leadId: string | null; customerId: string | null }[]
  superseded: number
  skipped: Record<string, number>
  pending: number
  /** CF7 enquiries of the day that came without any browser capture (old plugin / capture blocked). */
  serverWithoutCapture: number
  bySite: Record<string, { total: number; rescued: number }>
}

/** What happened to the day's website form submits — for the daily form report. */
export async function captureDaySummary(db: PrismaClient, from: Date, to: Date): Promise<CaptureDaySummary> {
  const rows = await db.formCapture.findMany({ where: { createdAt: { gte: from, lt: to } } })
  const s: CaptureDaySummary = { total: 0, withContact: 0, server: 0, rescued: [], superseded: 0, skipped: {}, pending: 0, serverWithoutCapture: 0, bySite: {} }
  for (const r of rows) {
    if (!r.payload && r.outcome === 'server') continue // server copy only — counted below
    s.total++
    if (r.hasContact) s.withContact++
    const site = r.website ?? '?'
    s.bySite[site] ??= { total: 0, rescued: 0 }
    s.bySite[site].total++
    if (r.outcome === 'server') s.server++
    else if (r.outcome === 'rescued') {
      const data = (r.payload ?? {}) as Record<string, unknown>
      const name = [pickField(data, 'field_FirstName', 'first-name', 'first_name', 'your-first-name'), pickField(data, 'field_LastName', 'last-name', 'last_name', 'your-last-name')].filter(Boolean).join(' ')
        || pickField(data, 'your-name', 'full_name', 'name') || formContact(data).email || '?'
      s.rescued.push({ name, email: formContact(data).email || null, website: r.website, clientStatus: r.clientStatus, at: r.createdAt, leadId: r.leadId, customerId: r.customerId })
      s.bySite[site].rescued++
    } else if (r.outcome === 'superseded') s.superseded++
    else if (r.outcome?.startsWith('skipped:')) s.skipped[r.outcome.slice(8)] = (s.skipped[r.outcome.slice(8)] ?? 0) + 1
    else if (r.hasContact) s.pending++
  }
  const [{ n }] = await db.$queryRawUnsafe<{ n: number }[]>(`
    SELECT count(*)::int n FROM "Inquiry" i
     WHERE i.source = 'CF7' AND i."createdAt" >= $1 AND i."createdAt" < $2
       AND coalesce(i."rawPayload"->>'samara_capture_id', '') = ''
       AND coalesce(i."rawPayload"->>'erp_via', '') <> 'freshsales'`, from, to)
  s.serverWithoutCapture = n
  return s
}
