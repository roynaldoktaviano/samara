/**
 * One-off (Roy, 19 Dec 2026): leads made from Freshsales contacts without any Inquiry row, so their
 * Enquiries tab is empty although Freshsales holds the guest's message. Adds one Inquiry
 * (source 'freshsales') per lead from the contact's custom fields / its form deal. No deal is made or
 * touched. Skips a lead that has gained an enquiry message in the meantime.
 *
 *   npx tsx scripts/_backfill-fs-msg.tmp.ts          # dry run (default)
 *   npx tsx scripts/_backfill-fs-msg.tmp.ts apply
 */
import { PrismaClient } from '@prisma/client'

const db = new PrismaClient()

// Vetted by hand: real guests only (QA bots and a campaign code stored as a "message" left out).
const LEAD_IDS = [
  'cmwnptfbf00imqp6br6u29may', // Sophie Nicolas
  'cmwpb52t500wwqp7x168fatxw', // Anton Kass
  'cmwwj783e111fqpn9xfhgx29a', // Eva Cavalli
  'cmwxecksr03alqpttj0hhf5a2', // Sand Flamant
  'cmx6w01ol000coeq7efkddhoj', // Steven Prucha
  'cmwsm482j03vtqp7xi183lvhz', // Sophie Holt
  'cmwx6u3n200cwqpmfikfd1h3i', // Mikhail Tseluiko
  'cmx6w01ol000aoeq723juzik0', // lauryne lange
  'cmx8droi40000oeev6abxcfjm', // Filippo Baroncelli
  'cmx8droi40001oeevej4mm9vh', // Scott Newhaus
  'cmx6w01ol0008oeq75twwtm6y', // Petra Burkhardt
  'cmxdi4u4900xpqpf5itb5qzqa', // Marcia Martins Gomes
  'cmx6w01ol000boeq7znye5maj', // Eric Smit
]

type Json = Record<string, unknown>
const s = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
const first = (...vs: unknown[]) => vs.map(s).find(Boolean) ?? ''
const date = (v: string) => { if (!v) return null; const d = new Date(v); return isNaN(+d) ? null : d }
const int = (v: string) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : null }
const http = (v: string) => (/^https?:\/\//i.test(v) ? v : '')

async function main() {
  const apply = process.argv[2] === 'apply'
  let added = 0
  for (const leadId of LEAD_IDS) {
    const lead = await db.lead.findUnique({ where: { id: leadId }, select: { id: true, name: true, email: true, deletedAt: true } })
    if (!lead || lead.deletedAt) { console.log(`skip ${leadId}: lead missing / deleted`); continue }
    const hasMsg = await db.inquiry.count({ where: { OR: [{ leadId }, { deal: { leadId } }], message: { not: null }, NOT: { message: '' } } })
    if (hasMsg) { console.log(`skip ${lead.name}: already has an enquiry message`); continue }

    const contacts = await db.freshsalesContact.findMany({
      where: { OR: [{ leadId }, ...(lead.email ? [{ email: { equals: lead.email, mode: 'insensitive' as const } }] : [])] },
      orderBy: { fsCreatedAt: 'asc' },
      select: { id: true, raw: true, fsCreatedAt: true },
    })
    let picked: { c: (typeof contacts)[number]; cf: Json; dcf: Json; message: string } | null = null
    for (const c of contacts) {
      const cf = ((c.raw as Json | null)?.custom_field ?? {}) as Json
      const deals = await db.freshsalesDeal.findMany({ where: { contactFsIds: { has: c.id } }, orderBy: { fsCreatedAt: 'asc' }, select: { customFields: true } })
      const dcf = ((deals.find(d => s((d.customFields as Json | null)?.cf_request_form))?.customFields ?? deals[0]?.customFields ?? {}) as Json)
      const message = first(dcf.cf_request_form, cf.cf_details_and_special_requests, cf.cf_anfrage, cf.cf_comments)
      if (message) { picked = { c, cf, dcf, message }; break }
    }
    if (!picked) { console.log(`skip ${lead.name}: no message in Freshsales`); continue }

    const { c, cf, dcf, message } = picked
    const url = http(first(dcf.cf_landing_url, cf.cf_door_opener, cf.cf_referer_field))
    const data = {
      leadId,
      source: 'freshsales',
      message,
      tripType: first(dcf.cf_trip_type_form, cf.cf_trip_type, cf.cf_art_der_reise) || null,
      checkInDate: date(first(dcf.cf_date_window_start, cf.cf_trip_date)),
      checkOutDate: date(first(dcf.cf_date_window_end, cf.cf_check_out_date)),
      guestCount: int(first(dcf.cf_number_of_guestss, cf.cf_number_of_guests, cf.cf_anzahl_der_gaste)),
      url: url || null,
      website: (() => { try { return url ? new URL(url).hostname : null } catch { return null } })(),
      createdAt: c.fsCreatedAt ?? new Date(),
      rawPayload: { erp_via: 'freshsales-backfill', fs_contact_id: c.id, erp_fix: 'Roy 19 Dec 2026: enquiry message missing on a Freshsales-made lead' },
    }
    console.log(`${apply ? 'ADD ' : 'would add'} ${lead.name} <${lead.email}> @${data.createdAt.toISOString().slice(0, 10)} trip:${data.tripType ?? '-'} guests:${data.guestCount ?? '-'} in:${data.checkInDate?.toISOString().slice(0, 10) ?? '-'}\n     "${message.slice(0, 140).replace(/\n/g, ' ')}"`)
    if (apply) await db.inquiry.create({ data })
    added++
  }
  console.log(`\n${apply ? 'added' : 'would add'}: ${added} / ${LEAD_IDS.length}`)
}

main().catch(e => { console.error(e); process.exit(1) }).finally(() => db.$disconnect())
