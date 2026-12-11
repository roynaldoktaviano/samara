/**
 * Finds new Freshchat conversations while Freshsales is otherwise disconnected (Roy, 11 Dec 2026).
 *
 * Freshchat's API can't list conversations; their ids only show up on the Freshsales contact
 * timeline (CONVERSATION_CREATED …), which discoverFreshchatConversations reads from the archive.
 * The archive used to be fed by the Freshsales → ERP delta (pullFreshsalesDelta), which is off
 * since the disconnect, so no new chat was found after 10 Dec 02:20 UTC. This pulls just enough:
 * contacts changed since the last run + their timelines, into the Freshsales* archive tables.
 * Read-only towards Freshsales, and it never touches ERP Leads / Guests / Deals.
 */
import type { PrismaClient } from '@prisma/client'
import { FreshsalesClient, contactRow, syncContactTimeline, upsertContactRows } from './freshsales-archive'
import { assertFreshchatMirrorEnabled } from './freshsales-cutover'

type Log = (m: string) => void
type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const ENTITY = 'freshchatDiscovery'
/** Freshsales' "All contacts" view — the one the delta sync used too. */
const CONTACTS_VIEW = '13000726037'
const OVERLAP_MS = 10 * 60_000
/** Timelines read per run; the rest stay queued (cursor isn't moved past them). */
const MAX_TIMELINES = 150

export async function discoverFreshchatViaFreshsales(db: PrismaClient, fs: FreshsalesClient, log: Log = console.log) {
  assertFreshchatMirrorEnabled()
  const state = await db.freshsalesSyncState.findUnique({ where: { entity: ENTITY } })
  const cursor = (state?.cursor ?? {}) as Json
  let since: Date
  if (cursor.contactsSince) since = new Date(cursor.contactsSince)
  else {
    // First run: carry on from the newest contact the archive already has (the old delta's end)
    const r = await db.freshsalesContact.aggregate({ _max: { fsUpdatedAt: true } })
    since = r._max.fsUpdatedAt ?? new Date(Date.now() - 86400000)
  }
  const from = new Date(+since - OVERLAP_MS)
  const startedAt = new Date()

  // Contacts, newest change first, until we pass the cursor
  const touched: { id: string; updatedAt: Date }[] = []
  for (let page = 1; page <= 50; page++) {
    const data = await fs.get(`/api/contacts/view/${CONTACTS_VIEW}?page=${page}&per_page=100&sort=updated_at&sort_type=desc&include=owner`)
    const list: Json[] = data?.contacts ?? []
    const fresh = list.filter(c => !c.updated_at || new Date(c.updated_at) >= from)
    if (fresh.length) await upsertContactRows(db, fresh.map(c => ({ id: String(c.id), ...contactRow(c) })))
    for (const c of fresh) touched.push({ id: String(c.id), updatedAt: c.updated_at ? new Date(c.updated_at) : startedAt })
    if (fresh.length < list.length || list.length < 100) break
  }

  // Oldest change first, so a capped run moves the cursor only as far as it really got
  touched.sort((a, b) => +a.updatedAt - +b.updatedAt)
  const now = touched.slice(0, MAX_TIMELINES)
  let events = 0
  for (const c of now) events += await syncContactTimeline(db, fs, c.id)
  if (now.length) await db.freshsalesContact.updateMany({ where: { id: { in: now.map(c => c.id) } }, data: { timelineSyncedAt: new Date() } })
  const next = touched.length > MAX_TIMELINES ? now[now.length - 1].updatedAt : startedAt

  await db.freshsalesSyncState.upsert({
    where: { entity: ENTITY },
    create: { entity: ENTITY, status: 'DONE', cursor: { contactsSince: next.toISOString() }, finishedAt: new Date(), processed: now.length },
    update: { status: 'DONE', cursor: { contactsSince: next.toISOString() }, finishedAt: new Date(), processed: now.length, lastError: null },
  })
  log(`freshchat discovery: ${touched.length} contacts changed since ${from.toISOString()}, ${now.length} timelines read (${events} events, ${fs.requests} req)`)
  return { contacts: touched.length, timelines: now.length, events }
}
