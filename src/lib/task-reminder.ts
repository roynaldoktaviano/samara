import type { PrismaClient } from '@prisma/client'
import { sendPushToUser } from '@/lib/push'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { taskParticipants } from '@/lib/todo'

// Tasks whose due time passed more than this long ago are never reminded (server was down, an
// import of old tasks) — a late "due now" an hour after the fact is only noise.
const LATE_LIMIT_MS = 60 * 60 * 1000

const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Makassar' })

/**
 * "Task due" reminder at a task's due time (Todo.dueAt — Sales Pipeline "Add task" and My Works
 * tasks with a time): bell TASK_DUE + phone push to the owner and every collaborator. Runs every
 * minute from src/instrumentation-node.ts; the conditional claim on reminderSentAt makes
 * overlapping runs safe, and moving the due time re-arms it (parseTodoInput / followDueDay).
 */
export async function runTaskDueReminders(db: PrismaClient, tenantId?: string | null): Promise<number> {
  const now = Date.now()
  const due = await db.todo.findMany({
    where: { reminderSentAt: null, status: { not: 'DONE' }, dueAt: { lte: new Date(now), gt: new Date(now - LATE_LIMIT_MS) } },
    select: { id: true, title: true, dueAt: true, userId: true, assigneeIds: true, dealId: true },
    take: 200,
  })
  let sent = 0
  for (const t of due) {
    const claimed = await db.todo.updateMany({ where: { id: t.id, reminderSentAt: null }, data: { reminderSentAt: new Date() } })
    if (!claimed.count) continue
    const title = `Task due: ${t.title}`.slice(0, 300)
    const body = `Due ${TIME.format(t.dueAt!)} WITA${t.dealId ? ' — Sales Pipeline task' : ''}. Open My Works to see it.`
    // Sub task assignees aren't on the task itself — the reminder is for the task's people.
    const people = taskParticipants({ ...t, subAssigneeIds: [] })
    await db.notification.createMany({ data: people.map(userId => ({ userId, type: 'TASK_DUE', title, body })) }).catch(() => {})
    await Promise.all(people.map(userId => sendPushToUser(db, userId, { title, body, url: '/' }).catch(() => {})))
    sent++
  }
  if (sent) emitTenantEvent(tenantId, 'my-works')
  return sent
}
