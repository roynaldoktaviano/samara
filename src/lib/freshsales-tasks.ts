import type { PrismaClient, Prisma } from '@prisma/client'
import type { FreshsalesClient } from '@/lib/freshsales-archive'
import { assertFreshsalesConnected } from '@/lib/freshsales-cutover'
import { OWNER_EMAIL_OVERRIDE } from '@/lib/lead-chat-owner'

/**
 * Freshsales deal tasks → ERP (Todo with dealId + freshsalesTaskId), so a task sales made in
 * Freshsales shows on the ERP deal and in the owner's My Works — with the "ERP only / Freshsales
 * only" switch on the board and in My Works (Todo.freshsalesTaskId set = from Freshsales).
 *
 * One way only (never written back to Freshsales). Freshsales' /api/tasks lists only the API key
 * owner's tasks, so tasks are read per deal (GET /api/deals/{id}?include=tasks), for the ERP deals
 * that carry a freshsalesDealId:
 *   scope 'open' — open deals + deals won / lost in the last `recentDays` (the hourly job)
 *   scope 'all'  — every deal (one-off backfill script; ~16k requests, hours under the rate limit)
 * A task already imported is only overwritten when its Freshsales updated_at moved, so ticking it
 * done in the ERP sticks until someone changes it in Freshsales. A Freshsales task that left its
 * deal (deleted there) is removed from the ERP. Owner / collaborators map to ERP users by email
 * (same rule as the deal sync); a task whose owner has no ERP user goes to the deal's ERP owner.
 * Past-due tasks come in already "reminded" — only tasks due later ring at their time.
 */

type Json = Record<string, any>
type Log = (m: string) => void

export interface TaskImportResult {
  deals: number; requests: number; created: number; updated: number; unchanged: number; deleted: number; skippedNoOwner: number
}

const CLOSED = ['CLOSED_WON', 'CLOSED_LOST'] as const
const DAY = 24 * 60 * 60 * 1000
const WITA_MS = 8 * 60 * 60 * 1000
const date = (v: unknown) => { if (!v) return null; const d = new Date(String(v)); return isNaN(+d) ? null : d }
const idStr = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v))
// The plain day the board shows (business day in WITA), stored as UTC midnight like the UI does.
const witaDay = (d: Date) => new Date(new Date(d.getTime() + WITA_MS).toISOString().slice(0, 10) + 'T00:00:00Z')

async function ownerResolver(db: PrismaClient) {
  const [fsUsers, users] = await Promise.all([
    db.freshsalesUser.findMany({ select: { id: true, email: true, userId: true } }),
    db.user.findMany({ select: { id: true, email: true } }),
  ])
  const ids = new Set(users.map(u => u.id))
  const byEmail = new Map(users.map(u => [u.email.toLowerCase(), u.id]))
  const map = new Map<string, string | null>()
  for (const f of fsUsers) {
    const em = (f.email ?? '').toLowerCase()
    map.set(f.id, (f.userId && ids.has(f.userId) ? f.userId : null) ?? byEmail.get(OWNER_EMAIL_OVERRIDE[em] ?? em) ?? null)
  }
  return (fsId: unknown) => { const k = idStr(fsId); return k ? map.get(k) ?? null : null }
}

export async function importFreshsalesTasks(
  db: PrismaClient, fs: FreshsalesClient,
  opts: { apply: boolean; scope?: 'open' | 'all'; recentDays?: number; log?: Log },
): Promise<TaskImportResult> {
  assertFreshsalesConnected()
  const log = opts.log ?? console.log
  const scope = opts.scope ?? 'open'
  const recentDays = opts.recentDays ?? 30
  const requestsBefore = fs.requests
  const erpUser = await ownerResolver(db)

  // Outcome names (archived lookups); task type names are learned from Freshsales as they show up.
  const outcomeName = new Map((await db.freshsalesLookup.findMany({ where: { kind: 'ACTIVITY_OUTCOME' }, select: { fsId: true, name: true } })).map(o => [o.fsId, o.name]))
  const typeName = new Map<string, string | null>()
  async function learnNames(t: Json) {
    const typeId = idStr(t.task_type_id), outId = idStr(t.outcome_id)
    if ((!typeId || typeName.has(typeId)) && (!outId || outcomeName.has(outId))) return
    const d = await fs.get(`/api/tasks/${t.id}?include=task_type,outcome`)
    for (const x of (d?.sales_activity_entity_types ?? []) as Json[]) typeName.set(String(x.id), x.name ?? null)
    for (const x of (d?.outcomes ?? []) as Json[]) outcomeName.set(String(x.id), x.name)
    if (typeId && !typeName.has(typeId)) typeName.set(typeId, null)
  }

  const deals = await db.deal.findMany({
    where: {
      deletedAt: null, freshsalesDealId: { not: null },
      ...(scope === 'open' ? { OR: [{ stage: { notIn: [...CLOSED] } }, { stageUpdatedAt: { gte: new Date(Date.now() - recentDays * DAY) } }] } : {}),
    },
    select: { id: true, freshsalesDealId: true, ownerId: true },
    orderBy: { updatedAt: 'desc' },
  })
  const r: TaskImportResult = { deals: deals.length, requests: 0, created: 0, updated: 0, unchanged: 0, deleted: 0, skippedNoOwner: 0 }
  const seenFsDeals = new Set<string>()
  const now = Date.now()

  for (const [i, deal] of deals.entries()) {
    const fsDealId = deal.freshsalesDealId!
    if (seenFsDeals.has(fsDealId)) continue // two ERP deals on one Freshsales deal: the newest takes its tasks
    seenFsDeals.add(fsDealId)
    const data = await fs.get(`/api/deals/${fsDealId}?include=tasks`)
    if (!data) continue // deal gone from Freshsales — leave the ERP side alone
    const tasks: Json[] = data.tasks ?? []
    const keep = new Set<string>()

    for (const t of tasks) {
      const fsTaskId = String(t.id)
      keep.add(fsTaskId)
      const fsUpdated = date(t.updated_at)
      const existing = await db.todo.findUnique({ where: { freshsalesTaskId: fsTaskId }, select: { id: true, dueAt: true, reminderSentAt: true, freshsalesUpdatedAt: true } })
      if (existing && existing.freshsalesUpdatedAt && fsUpdated && fsUpdated <= existing.freshsalesUpdatedAt) { r.unchanged++; continue }

      const ownerId = erpUser(t.owner_id) ?? deal.ownerId
      if (!ownerId) { r.skippedNoOwner++; continue }
      await learnNames(t)
      const assigneeIds = [...new Set(((t.user_ids ?? []) as unknown[]).map(erpUser).filter((u): u is string => !!u && u !== ownerId))]
      const dueAt = date(t.due_date)
      const done = t.status === 1 || t.status === true
      const sameDue = existing && (existing.dueAt?.getTime() ?? null) === (dueAt?.getTime() ?? null)
      const row = {
        userId: ownerId,
        title: String(t.title ?? '').trim().slice(0, 500) || 'Task',
        notes: typeof t.description === 'string' && t.description.trim() ? t.description.trim() : null,
        taskType: typeName.get(idStr(t.task_type_id) ?? '') ?? null,
        outcome: outcomeName.get(idStr(t.outcome_id) ?? '') ?? null,
        dueAt, dueDate: dueAt ? witaDay(dueAt) : null,
        reminderSentAt: sameDue ? existing!.reminderSentAt : dueAt && dueAt.getTime() <= now ? new Date() : null,
        status: done ? 'DONE' as const : 'TODO' as const,
        completed: done,
        completedAt: done ? date(t.completed_date) ?? fsUpdated ?? new Date() : null,
        assigneeIds,
        freshsalesUpdatedAt: fsUpdated,
      } satisfies Prisma.TodoUncheckedUpdateInput
      if (!opts.apply) { if (existing) r.updated++; else r.created++; continue }
      if (existing) {
        await db.todo.update({ where: { id: existing.id }, data: row })
        r.updated++
      } else {
        await db.todo.create({
          data: { ...row, dealId: deal.id, type: 'Sales Pipeline', priority: 'MEDIUM', freshsalesTaskId: fsTaskId, createdAt: date(t.created_at) ?? new Date() },
        })
        r.created++
      }
    }

    // Freshsales tasks of this deal that are no longer on it in Freshsales (deleted there)
    const gone = await db.todo.findMany({ where: { dealId: deal.id, freshsalesTaskId: { not: null, notIn: [...keep] } }, select: { id: true } })
    if (gone.length) {
      if (opts.apply) await db.todo.deleteMany({ where: { id: { in: gone.map(g => g.id) } } })
      r.deleted += gone.length
    }
    if ((i + 1) % 100 === 0) log(`  tasks: ${i + 1}/${deals.length} deals (${fs.requests - requestsBefore} req)`)
  }
  r.requests = fs.requests - requestsBefore
  return r
}
