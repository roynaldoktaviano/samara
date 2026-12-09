import type { PrismaClient } from '@prisma/client'
import { normEmail, normPhone } from '@/lib/freshsales-erp-sync'
import { looksLikeTest } from '@/lib/deal-quality'
import { sendPushToUser } from '@/lib/push'

// Daily "website form leads the ERP missed" check (Roy, 4 Dec 2026 — Gary Gorowski / Scott Newhaus:
// the CF7 → ERP webhook lost ~60% of the Mischief landing-page forms in silence).
//
// Freshsales still gets every form (snippet 92), so it is the yardstick: each Freshsales contact the
// website form made (it fills Trip Type) in the window should have a CF7 Inquiry in the ERP with the
// same email or phone. Those that don't are reported to ADMIN / OWNER. The Freshsales → ERP sync
// (create-only safety net) normally adds them as a Lead already — the report says whether it did —
// but without the form's ad attribution, so a non-empty report means the WordPress side needs a look.
//
// Needs a fresh Freshsales archive: if the delta pull hasn't run in the last 2 hours the report says
// so instead of claiming "nothing missed".

export type FormLeak = { fsContactId: string; name: string; email: string | null; tripType: string | null; createdAt: Date; inErp: boolean }
export type FormLeakResult =
  | { ok: true; from: Date; to: Date; checked: number; missed: FormLeak[] }
  | { ok: false; reason: string }

const WITA_OFFSET_MS = 8 * 60 * 60 * 1000
const ARCHIVE_STALE_MS = 2 * 60 * 60 * 1000
const TEST_EMAIL_RE = /^abots\+|@example\./i

/** Yesterday 00:00 → today 00:00, WITA. */
export function previousWitaDay(now = Date.now()): { from: Date; to: Date } {
  const wita = new Date(now + WITA_OFFSET_MS)
  const to = Date.UTC(wita.getUTCFullYear(), wita.getUTCMonth(), wita.getUTCDate()) - WITA_OFFSET_MS
  return { from: new Date(to - 24 * 60 * 60 * 1000), to: new Date(to) }
}

export async function findFormLeaks(db: PrismaClient, from: Date, to: Date): Promise<FormLeakResult> {
  const delta = await db.freshsalesSyncState.findUnique({ where: { entity: 'erpSyncDelta' }, select: { finishedAt: true } })
  if (!delta?.finishedAt || Date.now() - +delta.finishedAt > ARCHIVE_STALE_MS) {
    return { ok: false, reason: `Freshsales → ERP sync has not run since ${delta?.finishedAt?.toISOString() ?? 'never'} — the check needs it` }
  }

  const contacts = await db.$queryRawUnsafe<{ id: string; name: string | null; email: string | null; phone: string | null; wa: string | null; trip: string | null; created: Date; leadId: string | null; customerId: string | null }[]>(`
    SELECT id, name, email, phone, raw->'custom_field'->>'cf_whatsapp_number' wa, raw->'custom_field'->>'cf_trip_type' trip,
           "fsCreatedAt" created, "leadId", "customerId"
      FROM "FreshsalesContact"
     WHERE NOT "isDeleted" AND "fsCreatedAt" >= $1 AND "fsCreatedAt" < $2
       AND coalesce(raw->'custom_field'->>'cf_trip_type', '') <> ''`, from, to)
  const real = contacts.filter(c => !looksLikeTest(c.name) && !TEST_EMAIL_RE.test(c.email ?? ''))
  if (!real.length) return { ok: true, from, to, checked: 0, missed: [] }

  // CF7 inquiries from a day before the window on (a form can reach the ERP a little before Freshsales)
  const inquiries = await db.$queryRawUnsafe<{ email: string | null; phone: string | null }[]>(`
    SELECT coalesce(l.email, c.email) email, coalesce(l.phone, c.phone) phone
      FROM "Inquiry" i
      LEFT JOIN "Lead" l ON l.id = i."leadId"
      LEFT JOIN "Customer" c ON c.id = i."customerId"
     WHERE i.source = 'CF7' AND i."createdAt" >= $1
       AND coalesce(i."rawPayload"->>'erp_via', '') <> 'freshsales'`, new Date(+from - 24 * 60 * 60 * 1000))
  const emails = new Set(inquiries.map(i => normEmail(i.email)).filter(Boolean))
  const phones = new Set(inquiries.map(i => normPhone(i.phone)).filter(Boolean))

  const missed: FormLeak[] = []
  for (const c of real) {
    const e = normEmail(c.email), ps = [normPhone(c.phone), normPhone(c.wa)].filter(Boolean)
    if ((e && emails.has(e)) || ps.some(p => phones.has(p))) continue
    let inErp = !!(c.leadId || c.customerId)
    if (!inErp) {
      const lead = await db.lead.findFirst({ where: { OR: [{ freshsalesContactId: c.id }, ...(e ? [{ email: { equals: e, mode: 'insensitive' as const } }] : [])], deletedAt: null }, select: { id: true } })
      inErp = !!lead
    }
    missed.push({ fsContactId: c.id, name: c.name?.trim() || c.email || c.id, email: c.email, tripType: c.trip, createdAt: c.created, inErp })
  }
  missed.sort((a, b) => +a.createdAt - +b.createdAt)
  return { ok: true, from, to, checked: real.length, missed }
}

const fmtWita = (d: Date) => new Date(+d + WITA_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ')

/**
 * Runs the check for yesterday (WITA) and tells ADMIN / OWNER when something needs a look:
 *  - website form submits the site never accepted and the ERP saved from the browser copy
 *    (src/lib/form-capture.ts) — the ERP's own yardstick, works without Freshsales;
 *  - CF7 enquiries arriving with no browser copy at all (plugin < 2026.12.09 still on a site);
 *  - while Freshsales is still connected: its form contacts the ERP has no form enquiry for.
 */
export async function runFormLeakReport(db: PrismaClient, log: (m: string) => void = console.log, opts: { freshsales?: boolean } = {}): Promise<{ title: string | null; body: string }> {
  const { from, to } = previousWitaDay()
  const day = fmtWita(from).slice(0, 10)
  const parts: string[] = []
  let headline: string | null = null

  // ── ERP's own capture (no Freshsales needed) ──
  const { captureDaySummary } = await import('@/lib/form-capture')
  const cap = await captureDaySummary(db, from, to).catch(err => { log(`[form-leak] capture summary failed: ${err}`); return null })
  if (cap) {
    log(`[form-leak] ${day}: ${cap.total} browser captures (${cap.withContact} with contact), ${cap.server} via server, ${cap.rescued.length} rescued, ${cap.superseded} superseded, ${cap.pending} pending, ${cap.serverWithoutCapture} CF7 without capture`)
    if (cap.rescued.length) {
      headline = `Website form: ${cap.rescued.length} enquir${cap.rescued.length === 1 ? 'y' : 'ies'} on ${day} were refused by the website — saved by the ERP`
      parts.push(cap.rescued.map(r => `• ${r.name}${r.email ? ` (${r.email})` : ''} — ${r.website ?? '?'} — ${r.clientStatus ?? 'no answer seen'} — ${fmtWita(r.at).slice(11)} WITA`).join('\n')
        + '\nThey are in Leads with a round-robin owner. The guest may have seen an error on the site: check reCAPTCHA / Contact Form 7 there.')
    }
    if (cap.pending) parts.push(`${cap.pending} captured form(s) still waiting to be processed — check the server log ([form-capture]).`)
    if (cap.serverWithoutCapture && !cap.total) {
      headline ??= `Website form check (${day}): browser capture not running`
      parts.push(`${cap.serverWithoutCapture} form enquir${cap.serverWithoutCapture === 1 ? 'y' : 'ies'} arrived without a browser copy — a site still runs the old Samara ERP Tracking plugin (< 2026.12.09), so refused forms there are NOT caught.`)
    }
  }

  // ── Freshsales cross-check, while it is still connected ──
  if (opts.freshsales) {
    const r = await findFormLeaks(db, from, to)
    if (!r.ok) {
      parts.push(`Freshsales cross-check skipped: ${r.reason}`)
    } else {
      log(`[form-leak] ${day}: ${r.checked} website-form contacts in Freshsales, ${r.missed.length} without an ERP form inquiry`)
      if (r.missed.length) {
        const notIn = r.missed.filter(m => !m.inErp).length
        headline ??= `Website form: ${r.missed.length} of ${r.checked} enquiries on ${day} reached Freshsales but not the ERP`
        parts.push(`In Freshsales but with no ERP form enquiry (not even a browser capture):\n`
          + r.missed.map(m => `• ${m.name}${m.email ? ` (${m.email})` : ''} — ${m.tripType ?? '?'} — ${fmtWita(m.createdAt).slice(11)} WITA${m.inErp ? '' : ' — NOT in ERP yet'}`).join('\n')
          + `\n${notIn ? `${notIn} still missing from the ERP. ` : 'All were added to the ERP by the Freshsales sync (without the form\'s ad attribution). '}Check that the site runs Samara ERP Tracking 2026.12.09.`)
      }
    }
  }

  const body = parts.join('\n\n')
  if (!headline) {
    if (body) log(`[form-leak] ${day}: ${body}`)
    return { title: null, body }
  }
  log(`[form-leak] ${headline}`)
  const admins = await db.user.findMany({ where: { role: { in: ['ADMIN', 'OWNER'] } }, select: { id: true } })
  if (!admins.length) return { title: headline, body }
  await db.notification.createMany({ data: admins.map(u => ({ userId: u.id, type: 'FORM_LEAK', title: headline!.slice(0, 300), body: body.slice(0, 5000) })) })
  for (const u of admins) sendPushToUser(db, u.id, { title: headline, body: body.slice(0, 180), url: '/' }).catch(() => {})
  return { title: headline, body }
}
