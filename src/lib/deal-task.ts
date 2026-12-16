import type { Prisma, PrismaClient } from '@prisma/client'
import { roleMatches } from '@/lib/role-utils'
import { dealAccessScope } from '@/lib/deal-stage'
import { leadDealName } from '@/lib/deal-name'
import { sendPushToUser } from '@/lib/push'

// Tasks on a Sales Pipeline deal (Freshsales-style "Add task"). They are ordinary My Works tasks
// (Todo with dealId): the owner sees them on their My Works board, collaborators = assignees.

// Enough of a deal to name it the way the board does (src/lib/deal-name.ts).
export const DEAL_NAME_SELECT = {
  id: true, orderId: true, guestName: true, customName: true, tripType: true, productInterest: true, travelStartDate: true, travelEndDate: true,
  lead: { select: { name: true, productInterest: true, travelStartDate: true, travelEndDate: true, destination: { select: { name: true } } } },
  customer: { select: { name: true } },
  booking: {
    select: {
      bookingCode: true, tripType: true, startDate: true, endDate: true, destination: true,
      yacht: { select: { name: true } }, destinationRef: { select: { name: true } },
      openTrip: { select: { destination: true } }, customer: { select: { name: true } },
    },
  },
} satisfies Prisma.DealSelect
type NamedDeal = Prisma.DealGetPayload<{ select: typeof DEAL_NAME_SELECT }>

export function dealTaskName(d: NamedDeal): string {
  const person = d.lead?.name ?? d.customer?.name
  if (d.customName?.trim()) return d.customName.trim()
  if (!person && !d.booking) return d.orderId ?? 'Deal'
  return leadDealName({
    name: person ?? '', guestName: d.guestName, tripType: d.tripType,
    productInterest: d.productInterest ?? d.lead?.productInterest,
    travelStartDate: d.travelStartDate ?? d.lead?.travelStartDate, travelEndDate: d.travelEndDate ?? d.lead?.travelEndDate,
    destination: d.lead?.destination, booking: d.booking,
  })
}

/** The guest to follow up, same order as the deal name: typed on the deal (an agent's client) → booked guest → lead. */
export const dealTaskGuest = (d: NamedDeal): string | null =>
  [d.guestName, d.booking?.customer?.name, d.lead?.name, d.customer?.name].map(n => n?.trim()).find(Boolean) ?? null

/** The deal, if this user may see it on the Sales Pipeline (ADMIN: any; SALES: their own). */
export async function dealForTasks(db: PrismaClient, role: string, userId: string, dealId: string) {
  if (!roleMatches(role, ['ADMIN', 'SALES'])) return null
  return db.deal.findFirst({
    where: { AND: [{ id: dealId, deletedAt: null }, roleMatches(role, ['ADMIN']) ? {} : dealAccessScope(role, userId)] },
    select: { ...DEAL_NAME_SELECT, ownerId: true },
  })
}

/**
 * Who may change everything on a deal task: its owner, an admin, or the deal's owner (the rep
 * working the deal). Collaborators (assignees) only update progress — restrictToProgress.
 */
export const canEditDealTask = (role: string, userId: string, task: { userId: string }, deal: { ownerId: string | null }) =>
  task.userId === userId || roleMatches(role, ['ADMIN']) || deal.ownerId === userId

// Shape the deal panel and My Works read (owner's name included).
export const DEAL_TASK_INCLUDE = { user: { select: { id: true, name: true, email: true } } } satisfies Prisma.TodoInclude

/** Someone gave another person a task on a deal (owner set to them) — bell + push. */
export async function notifyTaskOwner(db: PrismaClient, actor: { id: string; name?: string | null }, todo: { userId: string; title: string }, dealName: string) {
  if (todo.userId === actor.id) return
  const title = `Task for you: ${todo.title}`.slice(0, 300)
  const body = `${actor.name || 'Someone'} gave you a task on ${dealName}.`.slice(0, 1000)
  await db.notification.create({ data: { userId: todo.userId, type: 'TASK_ASSIGNED', title, body } }).catch(() => {})
  await sendPushToUser(db, todo.userId, { title, body, url: '/' }).catch(() => {})
}

// My Works rows: owner + the deal a task belongs to, named like on the board (`dealName`), and its guest (`guestName`).
export const MY_WORKS_INCLUDE = {
  user: { select: { id: true, name: true, email: true } },
  deal: { select: DEAL_NAME_SELECT },
} satisfies Prisma.TodoInclude

export function withDealName<T extends { deal?: NamedDeal | null }>(t: T): Omit<T, 'deal'> & { dealName: string | null; guestName: string | null } {
  const { deal, ...rest } = t
  return { ...rest, dealName: deal ? dealTaskName(deal) : null, guestName: deal ? dealTaskGuest(deal) : null }
}
