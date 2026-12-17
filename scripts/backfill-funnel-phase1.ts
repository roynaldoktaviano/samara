/**
 * Funnel dashboard, phase 1 — clean existing deals (default tenant DB, DATABASE_URL):
 *   LOST   lostReason OTHER whose note is the Freshsales reason "Need only in future" → FUTURE, "Junk lead" → JUNK
 *          (exact note only; the note stays). Other notes ("Not interested", "No requirement" …) stay OTHER.
 *   TRIP   empty Deal.tripType → booking, else what the enquiry asked for, else the enquiry page
 *   YACHT  empty Deal.productInterest → booking's yacht, else the enquiry text / page, else the brand's only yacht
 * Never overwrites a value. Two groups are only counted, and written with their own flag:
 *   campaign   the only clue is the ad campaign name ("SLA|OT|SAMARA1|2027")      --with-campaign
 *   ad upload  filling the trip type would send a NEW conversion to Google / Meta  --with-ad-impact
 *              (deal reached In Active Communication or later, or was ticked Qualified, in the last 90 days)
 *
 *   npx tsx scripts/backfill-funnel-phase1.ts            (dry run)
 *   npx tsx scripts/backfill-funnel-phase1.ts --apply    (after migrate-funnel-phase1.ts AND the deploy)
 * --apply first saves every row's old values to ~/neon-backup/.
 */
import { mkdirSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { Prisma, PrismaClient, type TripType } from '@prisma/client'
import { inferDealYacht, yachtFromText, yachtFromUrl } from '../src/lib/deal-product-interest'
import { tripTypeFromText } from '../src/lib/deal-maker'
import { CONVERSION_STAGE_GROUPS } from '../src/lib/deal-stage-history'

const db = new PrismaClient()
const flag = (f: string) => process.argv.includes(f)
const apply = flag('--apply')
const DAY = 24 * 60 * 60 * 1000
const since90 = new Date(Date.now() - 90 * DAY)

const LOST_NOTES: Record<string, 'FUTURE' | 'JUNK'> = { 'need only in future': 'FUTURE', 'junk lead': 'JUNK' }

const decoded = (s: string | null | undefined) => (s ?? '').replace(/\+/g, ' ').replace(/%20/g, ' ').replace(/%7C/gi, '|')
/** "SLA|OT|SAMARA1|2027" → OPEN_TRIP: only a standalone OT / PC, never both */
function tripFromCampaign(name: string | null | undefined): TripType | null {
  const t = decoded(name)
  const ot = /(^|[^a-z0-9])ot([^a-z0-9]|$)|open\s*trip/i.test(t), pc = /(^|[^a-z0-9])pc([^a-z0-9]|$)|private\s*charter/i.test(t)
  return ot === pc ? null : ot ? 'OPEN_TRIP' : 'PRIVATE_CHARTER'
}
function yachtFromCampaign(name: string | null | undefined): string | null {
  const t = decoded(name)
  return yachtFromText(t) ?? (/(^|[^a-z0-9])sm2([^a-z0-9]|$)/i.test(t) ? 'Samara II' : /(^|[^a-z0-9])sm1([^a-z0-9]|$)/i.test(t) ? 'Samara I'
    : /(^|[^a-z0-9])otm([^a-z0-9]|$)/i.test(t) ? 'Otium' : /(^|[^a-z0-9])msc([^a-z0-9]|$)/i.test(t) ? 'Mischief' : null)
}
function tripFromUrl(url: string | null | undefined): TripType | null {
  if (!url) return null
  let path = ''
  try { path = new URL(url).pathname.toLowerCase() } catch { return null }
  if (/\/(shared-trip|open-trip|thankyou-ot)(\/|$)/.test(path)) return 'OPEN_TRIP'
  if (/\/(private-charter|private-charters)(\/|$)/.test(path)) return 'PRIVATE_CHARTER'
  return null
}

type Change = { id: string; col: 'tripType' | 'productInterest'; value: string; why: string; group: 'sure' | 'campaign' | 'ad-impact'; recent: boolean }
const table = (title: string, rows: { key: string; recent: boolean }[]) => {
  const m = new Map<string, [number, number]>()
  for (const r of rows) { const c = m.get(r.key) ?? [0, 0]; c[0]++; if (r.recent) c[1]++; m.set(r.key, c) }
  console.log(`\n${title}`)
  console.table([...m].sort((a, b) => b[1][0] - a[1][0]).map(([k, [all, recent]]) => ({ what: k, 'all time': all, 'created last 90d': recent })))
}

async function main() {
  // ── LOST ──
  const lost = (await db.deal.findMany({
    where: { deletedAt: null, stage: 'CLOSED_LOST', lostReason: 'OTHER', lostNote: { not: null } },
    select: { id: true, lostNote: true, createdAt: true },
  })).map(d => ({ id: d.id, to: LOST_NOTES[d.lostNote!.trim().toLowerCase()] ?? null, note: d.lostNote!.trim().toLowerCase(), recent: d.createdAt >= since90 }))
  const lostUp = lost.filter(d => d.to)
  table('LOST — Other → new reason', lostUp.map(d => ({ key: `"${d.note}" → ${d.to}`, recent: d.recent })))
  const rest = new Map<string, number>()
  for (const d of lost) if (!d.to) rest.set(d.note, (rest.get(d.note) ?? 0) + 1)
  const common = [...rest].filter(([, n]) => n >= 3)
  table('LOST — stays Other', lost.filter(d => !d.to).map(d => ({ key: common.some(([k]) => k === d.note) ? `"${d.note}"` : '(free text typed by sales)', recent: d.recent })))

  // ── TRIP / YACHT ──
  const deals = await db.deal.findMany({
    where: { deletedAt: null, isTest: false, OR: [{ tripType: null }, { productInterest: null }] },
    select: {
      id: true, brand: true, tripType: true, productInterest: true, enquiryTripType: true, createdAt: true, qualifiedLeadAt: true, stageUpdatedAt: true, stage: true,
      booking: { select: { tripType: true, yacht: { select: { name: true } } } },
      lead: { select: { productInterest: true } },
      inquiries: { select: { url: true, landingUrl: true, tripType: true, tripTypeStd: true }, orderBy: { createdAt: 'asc' } },
      attribution: { select: { firstCampaign: true, lastPaidCampaign: true } },
    },
  })
  const ac = new Set<string>(CONVERSION_STAGE_GROUPS.AC)
  const acRecent = new Set((await db.dealStageChange.findMany({
    where: { changedAt: { gte: since90 }, toStage: { in: [...CONVERSION_STAGE_GROUPS.AC] } }, select: { dealId: true }, distinct: ['dealId'],
  })).map(r => r.dealId))

  const changes: Change[] = []
  const left = { trip: [] as boolean[], yacht: [] as boolean[] }
  for (const d of deals) {
    const recent = d.createdAt >= since90
    const uploads = acRecent.has(d.id) || (ac.has(d.stage) && !!d.stageUpdatedAt && d.stageUpdatedAt >= since90) || (!!d.qualifiedLeadAt && d.qualifiedLeadAt >= since90)
    const camp = [d.attribution?.lastPaidCampaign, d.attribution?.firstCampaign]
    const first = <T,>(...c: [T | null | undefined, string][]): [T, string] | null => { for (const [v, why] of c) if (v) return [v, why]; return null }

    let trip: TripType | null = d.tripType
    if (!trip) {
      const inq = d.inquiries
      const hit = first<TripType>(
        [d.booking?.tripType, 'booking'], [d.enquiryTripType, 'enquiry'], [inq.find(i => i.tripTypeStd)?.tripTypeStd, 'enquiry'],
        [inq.map(i => tripTypeFromText(i.tripType, d.brand)).find(Boolean), 'enquiry'],
        [inq.map(i => tripFromUrl(i.url) ?? tripFromUrl(i.landingUrl)).find(Boolean), 'enquiry page'],
        [camp.map(tripFromCampaign).find(Boolean), 'campaign name'],
      )
      if (!hit) left.trip.push(recent)
      else {
        const group = uploads ? 'ad-impact' : hit[1] === 'campaign name' ? 'campaign' : 'sure'
        changes.push({ id: d.id, col: 'tripType', value: hit[0], why: hit[1], group, recent })
        // The yacht isn't sent to the ad platforms, so it may follow a trip type that is itself held back
        if (hit[1] !== 'campaign name') trip = hit[0]
      }
    }
    if (!d.productInterest) {
      const inq = d.inquiries
      const hit = first<string>(
        [d.booking?.yacht?.name, 'booking'], [yachtFromText(d.lead?.productInterest), 'lead yacht'],
        [inq.map(i => yachtFromText(i.tripType)).find(Boolean), 'enquiry'],
        [inq.map(i => yachtFromUrl(i.url) ?? yachtFromUrl(i.landingUrl)).find(Boolean), 'enquiry page'],
        [inferDealYacht({ brand: d.brand, tripType: trip }), 'only yacht of that brand / Samara open trip'],
        [camp.map(yachtFromCampaign).find(Boolean), 'campaign name'],
      )
      if (!hit) left.yacht.push(recent)
      else changes.push({ id: d.id, col: 'productInterest', value: hit[0], why: hit[1], group: hit[1] === 'campaign name' ? 'campaign' : 'sure', recent })
    }
  }
  for (const [col, name] of [['tripType', 'TRIP'], ['productInterest', 'YACHT']] as const) {
    const of = changes.filter(c => c.col === col)
    table(`${name} — from where`, [...of.map(c => ({ key: `${c.group} · ${c.why}`, recent: c.recent })), ...left[col === 'tripType' ? 'trip' : 'yacht'].map(recent => ({ key: 'stays empty (no clue)', recent }))])
    table(`${name} — value (sure only)`, of.filter(c => c.group === 'sure').map(c => ({ key: c.value, recent: c.recent })))
  }

  const groups = new Set(['sure', ...(flag('--with-campaign') ? ['campaign'] : []), ...(flag('--with-ad-impact') ? ['ad-impact'] : [])])
  const write = changes.filter(c => groups.has(c.group))
  console.log(`\nWould write: ${lostUp.length} lost reasons, ${write.filter(c => c.col === 'tripType').length} trip types, ${write.filter(c => c.col === 'productInterest').length} yachts (groups: ${[...groups].join(', ')})`)

  // Coverage after the write, deals created in the last 90 days
  const [cov] = await db.$queryRaw<{ n: number; t: number; y: number }[]>`
    SELECT count(*)::int n, count("tripType")::int t, count("productInterest")::int y FROM "Deal" WHERE "deletedAt" IS NULL AND NOT "isTest" AND "createdAt" >= ${since90}`
  const add = (c: string) => write.filter(w => w.recent && w.col === c).length
  const pct = (x: number) => `${Math.round((x / cov.n) * 100)}%`
  console.log(`Deals of the last 90 days (${cov.n}): trip type ${pct(cov.t)} → ${pct(cov.t + add('tripType'))}, yacht ${pct(cov.y)} → ${pct(cov.y + add('productInterest'))}`)

  if (!apply) { console.log('\nDry run — nothing written. Pass --apply to write.'); return }

  const dir = join(homedir(), 'neon-backup')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `funnel-phase1-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  writeFileSync(file, JSON.stringify({ lost: lostUp.map(d => ({ id: d.id, lostReason: 'OTHER' })), emptied: write.map(c => ({ id: c.id, col: c.col })) }))
  console.log(`backup: ${file}`)
  const batch = async (ids: string[], fn: (chunk: string[]) => Prisma.PrismaPromise<number>) => { let n = 0; for (let i = 0; i < ids.length; i += 500) n += await fn(ids.slice(i, i + 500)); return n }
  // Raw SQL: "updatedAt" stays as it was; every statement re-checks that the value is still the old one
  for (const to of ['FUTURE', 'JUNK'] as const) {
    console.log(to, await batch(lostUp.filter(d => d.to === to).map(d => d.id), ids => db.$executeRaw`UPDATE "Deal" SET "lostReason" = ${to}::"LeadLostReason" WHERE id IN (${Prisma.join(ids)}) AND "lostReason" = 'OTHER'`))
  }
  for (const v of ['PRIVATE_CHARTER', 'OPEN_TRIP']) {
    console.log(v, await batch(write.filter(c => c.col === 'tripType' && c.value === v).map(c => c.id), ids => db.$executeRaw`UPDATE "Deal" SET "tripType" = ${v}::"TripType" WHERE id IN (${Prisma.join(ids)}) AND "tripType" IS NULL`))
  }
  for (const v of new Set(write.filter(c => c.col === 'productInterest').map(c => c.value))) {
    console.log(v, await batch(write.filter(c => c.col === 'productInterest' && c.value === v).map(c => c.id), ids => db.$executeRaw`UPDATE "Deal" SET "productInterest" = ${v} WHERE id IN (${Prisma.join(ids)}) AND "productInterest" IS NULL`))
  }
  console.log('applied.')
}

main().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => db.$disconnect())
