import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { Prisma, type Role } from '@prisma/client'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { getEffectiveModules } from '@/lib/role-permissions'
import { WHATSAPP_BRANDS, type WhatsappBrand } from '@/lib/whatsapp-brands'

// Chat › Response Time — how fast each sales rep's customers get an answer on WhatsApp,
// Instagram and Messenger.
//
// A "turn" starts at the customer's first message after our last reply (or their very first
// message); its response time runs until our next reply (any OUT message that didn't fail —
// sent from the ERP, the Freshchat mirror or the IG / Meta Business Suite app). Follow-up messages
// the customer sends while still waiting belong to the same turn. Turns are credited to the
// chat's assigned rep (who is accountable for it), not to whoever happened to type the reply.
// Email is left out: replies sent from Gmail/Zoho never reach the ERP, so they'd look unanswered.

export type ResponseChannel = 'whatsapp' | 'instagram' | 'messenger'

export interface ResponseTimeRep {
  id: string | null          // null = unassigned chats
  name: string
  turns: number              // customer turns that started in the period
  answered: number
  unanswered: number         // still no reply now
  avgSec: number | null
  medianSec: number | null
  p90Sec: number | null
  within5m: number           // answered turns, by how fast
  within15m: number
  within1h: number
  over24h: number
  firstTurns: number         // a brand-new chat's first message
  firstAvgSec: number | null
  firstMedianSec: number | null
  byChannel: Record<ResponseChannel, { turns: number; medianSec: number | null }>
}

export interface ResponseTimeDay { day: string; turns: number; medianSec: number | null }

export interface ResponseTimeReport {
  from: string
  to: string
  reps: ResponseTimeRep[]
  total: ResponseTimeRep
  days: ResponseTimeDay[]
  leads: LeadResponseReport
}

// ── New leads: time from the enquiry arriving to the sales rep's first contact ──
// Every new enquiry opens a deal in New Enquiry (src/lib/deal-maker.ts). The clock stops the first
// time that deal leaves New Enquiry: our first message from the ERP (WA / IG / Messenger / email
// moves it to Initial Message Sent automatically), a stage moved by hand, or the same move synced
// from Freshsales (src/lib/freshsales-erp-sync.ts). Only deals the customer started (form, ad,
// chat, email) count — not Freshsales imports, bookings or leads typed in by staff — and not a
// deal that was opened already past New Enquiry (we'd written first).

export const LEAD_SOURCE_CHANNELS = ['WEBSITE_FORM', 'META_FORM', 'WHATSAPP', 'INSTAGRAM', 'MESSENGER', 'EMAIL'] as const
export type LeadSourceChannel = typeof LEAD_SOURCE_CHANNELS[number]

export interface LeadResponseRep {
  id: string | null          // null = unassigned
  name: string
  leads: number
  contacted: number          // with a first-contact time
  waiting: number            // still New Enquiry now
  avgSec: number | null
  medianSec: number | null
  p90Sec: number | null
  within15m: number          // contacted leads, by how fast
  within1h: number
  within4h: number
  over24h: number
}

export interface LeadWaiting {
  dealId: string
  leadId: string | null
  name: string
  ownerName: string | null
  channel: LeadSourceChannel
  createdAt: string
}

export interface LeadResponseReport {
  reps: LeadResponseRep[]
  total: LeadResponseRep
  byChannel: { channel: LeadSourceChannel; leads: number; medianSec: number | null }[]
  waiting: LeadWaiting[]
}

interface LeadRow {
  dealId: string
  leadId: string | null
  ownerId: string | null
  channel: LeadSourceChannel
  name: string | null
  stage: string
  start: Date
  contacted: Date | null
}

function summarizeLeads(id: string | null, name: string, rows: LeadRow[]): LeadResponseRep {
  const secs = rows.filter(r => r.contacted).map(r => (r.contacted!.getTime() - r.start.getTime()) / 1000).sort((a, b) => a - b)
  return {
    id, name,
    leads: rows.length,
    contacted: secs.length,
    waiting: rows.filter(r => !r.contacted && r.stage === 'NEW').length,
    avgSec: avg(secs),
    medianSec: quantile(secs, 0.5),
    p90Sec: quantile(secs, 0.9),
    within15m: secs.filter(s => s <= 900).length,
    within1h: secs.filter(s => s <= 3600).length,
    within4h: secs.filter(s => s <= 4 * 3600).length,
    over24h: secs.filter(s => s > 86400).length,
  }
}

interface TurnRow {
  channel: ResponseChannel
  assignedToId: string | null
  start: Date
  replied: Date | null
  first: boolean
}

const DAY_MS = 86_400_000
const MAX_RANGE_DAYS = 400

function quantile(sorted: number[], q: number): number | null {
  if (!sorted.length) return null
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos), hi = Math.ceil(pos)
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo))
}
const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null)

function summarize(id: string | null, name: string, turns: TurnRow[]): ResponseTimeRep {
  const secs = (rows: TurnRow[]) => rows.filter(t => t.replied).map(t => (t.replied!.getTime() - t.start.getTime()) / 1000).sort((a, b) => a - b)
  const all = secs(turns)
  const firstRows = turns.filter(t => t.first)
  const first = secs(firstRows)
  const byChannel = {} as ResponseTimeRep['byChannel']
  for (const ch of ['whatsapp', 'instagram', 'messenger'] as const) {
    const rows = turns.filter(t => t.channel === ch)
    byChannel[ch] = { turns: rows.length, medianSec: quantile(secs(rows), 0.5) }
  }
  return {
    id, name,
    turns: turns.length,
    answered: all.length,
    unanswered: turns.length - all.length,
    avgSec: avg(all),
    medianSec: quantile(all, 0.5),
    p90Sec: quantile(all, 0.9),
    within5m: all.filter(s => s <= 300).length,
    within15m: all.filter(s => s <= 900).length,
    within1h: all.filter(s => s <= 3600).length,
    over24h: all.filter(s => s > 86400).length,
    firstTurns: firstRows.length,
    firstAvgSec: avg(first),
    firstMedianSec: quantile(first, 0.5),
    byChannel,
  }
}

// Query params: from, to (ISO instants; to is exclusive), brand (optional WhatsappBrand),
// channel ('whatsapp' | 'instagram' | 'messenger', optional).
export async function GET(request: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role as Role | undefined
  if (!session?.user?.id || !role) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const modules = await getEffectiveModules(db, role)
  if (!modules.includes('chat-response-time')) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const sp = request.nextUrl.searchParams
  const to = sp.get('to') ? new Date(sp.get('to')!) : new Date()
  const from = sp.get('from') ? new Date(sp.get('from')!) : new Date(to.getTime() - 30 * DAY_MS)
  if (isNaN(from.getTime()) || isNaN(to.getTime()) || from >= to) return NextResponse.json({ error: 'Invalid date range' }, { status: 400 })
  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * DAY_MS) return NextResponse.json({ error: `Pick at most ${MAX_RANGE_DAYS} days` }, { status: 400 })
  const brandRaw = sp.get('brand')
  const brand = brandRaw && (WHATSAPP_BRANDS as readonly string[]).includes(brandRaw) ? (brandRaw as WhatsappBrand) : null
  const channel = (['whatsapp', 'instagram', 'messenger'] as const).find(c => c === sp.get('channel')) ?? null

  const brandWa = brand ? Prisma.sql`AND c.brand::text = ${brand}` : Prisma.empty
  const brandIg = brand ? Prisma.sql`AND c.brand::text = ${brand}` : Prisma.empty
  const igPlatform = channel === 'instagram' ? Prisma.sql`AND c.platform::text = 'INSTAGRAM'`
    : channel === 'messenger' ? Prisma.sql`AND c.platform::text = 'MESSENGER'` : Prisma.empty

  // Same SQL for both message tables: turn starts = an IN whose previous (non-failed) message
  // isn't also IN; reply = the first non-failed OUT after it. Only chats with a customer
  // message in the period are scanned.
  const turnsSql = (msgTable: string, convTable: string, channelExpr: Prisma.Sql, filters: Prisma.Sql) => Prisma.sql`
    WITH convs AS (
      SELECT DISTINCT m."conversationId" AS cid
      FROM ${Prisma.raw(`"${msgTable}"`)} m
      JOIN ${Prisma.raw(`"${convTable}"`)} c ON c.id = m."conversationId"
      WHERE m.direction::text = 'IN' AND m."createdAt" >= ${from} AND m."createdAt" < ${to} ${filters}
    ),
    seq AS (
      SELECT m."conversationId" AS cid, m.direction::text AS dir, m."createdAt" AS at,
             LAG(m.direction::text) OVER (PARTITION BY m."conversationId" ORDER BY m."createdAt", m.id) AS prev,
             MIN(CASE WHEN m.direction::text = 'IN' THEN m."createdAt" END) OVER (PARTITION BY m."conversationId") AS first_in
      FROM ${Prisma.raw(`"${msgTable}"`)} m
      JOIN convs ON convs.cid = m."conversationId"
      WHERE m.status::text <> 'FAILED'
    )
    SELECT ${channelExpr} AS channel, c."assignedToId" AS "assignedToId", s.at AS start,
           (SELECT MIN(o."createdAt") FROM ${Prisma.raw(`"${msgTable}"`)} o
             WHERE o."conversationId" = s.cid AND o.direction::text = 'OUT' AND o.status::text <> 'FAILED' AND o."createdAt" >= s.at) AS replied,
           (s.at = s.first_in) AS first
    FROM seq s
    JOIN ${Prisma.raw(`"${convTable}"`)} c ON c.id = s.cid
    WHERE s.dir = 'IN' AND (s.prev IS NULL OR s.prev = 'OUT') AND s.at >= ${from} AND s.at < ${to}
  `

  const [wa, ig] = await Promise.all([
    !channel || channel === 'whatsapp'
      ? db.$queryRaw<TurnRow[]>(turnsSql('WhatsappMessage', 'WhatsappConversation', Prisma.sql`'whatsapp'`, brandWa))
      : Promise.resolve([] as TurnRow[]),
    !channel || channel !== 'whatsapp'
      ? db.$queryRaw<TurnRow[]>(turnsSql('InstagramMessage', 'InstagramConversation',
          Prisma.sql`CASE WHEN c.platform::text = 'MESSENGER' THEN 'messenger' ELSE 'instagram' END`, Prisma.sql`${brandIg} ${igPlatform}`))
      : Promise.resolve([] as TurnRow[]),
  ])
  const turns = [...wa, ...ig]

  // New leads in the period (see LeadResponseReport above).
  const leadChannels: string[] = channel ? [channel.toUpperCase()] : [...LEAD_SOURCE_CHANNELS]
  const leadRows = await db.$queryRaw<LeadRow[]>(Prisma.sql`
    SELECT d.id AS "dealId", d."leadId" AS "leadId", d."ownerId" AS "ownerId", d.channel AS channel,
           COALESCE(l.name, cu.name) AS name, d.stage::text AS stage, d."createdAt" AS start,
           (SELECT MIN(sc."changedAt") FROM "DealStageChange" sc
             WHERE sc."dealId" = d.id AND sc."toStage"::text <> 'NEW' AND sc."changedAt" > d."createdAt") AS contacted
    FROM "Deal" d
    LEFT JOIN "Lead" l ON l.id = d."leadId"
    LEFT JOIN "Customer" cu ON cu.id = d."customerId"
    WHERE d."createdAt" >= ${from} AND d."createdAt" < ${to}
      AND d."deletedAt" IS NULL AND d."isTest" = false
      AND d.channel IN (${Prisma.join(leadChannels)})
      ${brand ? Prisma.sql`AND d.brand::text = ${brand}` : Prisma.empty}
      AND NOT EXISTS (SELECT 1 FROM "DealStageChange" s0
        WHERE s0."dealId" = d.id AND s0."toStage"::text <> 'NEW' AND s0."changedAt" <= d."createdAt")
  `)

  const byRep = new Map<string | null, TurnRow[]>()
  for (const t of turns) {
    const list = byRep.get(t.assignedToId) ?? []
    list.push(t)
    byRep.set(t.assignedToId, list)
  }
  const byLeadRep = new Map<string | null, LeadRow[]>()
  for (const r of leadRows) {
    const list = byLeadRep.get(r.ownerId) ?? []
    list.push(r)
    byLeadRep.set(r.ownerId, list)
  }
  const ids = [...new Set([...byRep.keys(), ...byLeadRep.keys()])].filter((id): id is string => !!id)
  const users = ids.length ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }) : []
  const nameOf = new Map(users.map(u => [u.id, u.name || u.email]))

  const reps = [...byRep.entries()]
    .map(([id, rows]) => summarize(id, id ? nameOf.get(id) ?? 'Removed user' : 'Unassigned', rows))
    .sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : b.turns - a.turns))

  // Daily trend (Bali time, WITA = UTC+8 — where the sales team works).
  const dayKey = (d: Date) => new Date(d.getTime() + 8 * 3600_000).toISOString().slice(0, 10)
  const byDay = new Map<string, TurnRow[]>()
  for (const t of turns) {
    const k = dayKey(t.start)
    const list = byDay.get(k) ?? []
    list.push(t)
    byDay.set(k, list)
  }
  const days: ResponseTimeDay[] = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, rows]) => ({
    day, turns: rows.length, medianSec: summarize(null, '', rows).medianSec,
  }))

  const repName = (id: string | null) => (id ? nameOf.get(id) ?? 'Removed user' : 'Unassigned')
  const leads: LeadResponseReport = {
    reps: [...byLeadRep.entries()]
      .map(([id, rows]) => summarizeLeads(id, repName(id), rows))
      .sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : b.leads - a.leads)),
    total: summarizeLeads(null, 'All', leadRows),
    byChannel: LEAD_SOURCE_CHANNELS
      .map(ch => ({ ch, rows: leadRows.filter(r => r.channel === ch) }))
      .filter(x => x.rows.length)
      .map(({ ch, rows }) => ({ channel: ch, leads: rows.length, medianSec: summarizeLeads(null, '', rows).medianSec })),
    // Oldest first — the ones that have waited longest are on top.
    waiting: leadRows
      .filter(r => !r.contacted && r.stage === 'NEW')
      .sort((a, b) => a.start.getTime() - b.start.getTime())
      .slice(0, 100)
      .map(r => ({ dealId: r.dealId, leadId: r.leadId, name: r.name ?? 'Unknown', ownerName: r.ownerId ? repName(r.ownerId) : null, channel: r.channel, createdAt: r.start.toISOString() })),
  }

  const report: ResponseTimeReport = {
    from: from.toISOString(), to: to.toISOString(),
    reps, total: summarize(null, 'All', turns), days, leads,
  }
  return NextResponse.json(report)
}
