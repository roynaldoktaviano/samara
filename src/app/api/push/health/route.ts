import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { roleMatches } from '@/lib/role-utils'
import { pushAccountState, pushDeviceInfo, pushDeviceState, type PushAccountState, type PushDeviceKind, type PushDeviceState } from '@/lib/push-health'

// Chat › Notification Health (src/components/chat/NotificationHealth.tsx) — per person: which
// devices get their push notifications and whether those pushes actually arrive (delivery
// receipts, src/lib/push-health.ts). Admin / Owner only.

export type NotificationHealthDevice = {
  id: string
  label: string
  kind: PushDeviceKind
  service: string
  registeredAt: string
  lastSentAt: string | null
  lastDeliveredAt: string | null
  state: PushDeviceState
}

export type NotificationHealthPerson = {
  id: string
  name: string
  role: string
  account: PushAccountState
  devices: NotificationHealthDevice[]
  lastDeliveredAt: string | null
  notices24h: number
  lastNoticeAt: string | null
}

// Everyone who should be reachable for new leads and customer messages, plus anyone who has
// registered a device at all.
const ALWAYS_LISTED_ROLES = ['SALES', 'SALES_MARKETING'] as const

const SERVICE_LABELS: [RegExp, string][] = [
  [/push\.apple\.com$/, 'Apple'],
  [/fcm\.googleapis\.com$/, 'Google'],
  [/mozilla\.com$/, 'Mozilla'],
  [/notify\.windows\.com$/, 'Microsoft'],
]

export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!roleMatches(session.user.role, ['ADMIN'])) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const db = await getDb(session)

  const users = await db.user.findMany({
    where: { OR: [{ role: { in: [...ALWAYS_LISTED_ROLES] } }, { pushSubscriptions: { some: {} } }] },
    select: {
      id: true, name: true, role: true,
      pushSubscriptions: {
        select: { id: true, endpoint: true, userAgent: true, createdAt: true, lastSentAt: true, lastDeliveredAt: true },
        orderBy: { createdAt: 'desc' },
      },
    },
  })

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000)
  const [counts, latest] = await Promise.all([
    db.notification.groupBy({ by: ['userId'], where: { userId: { in: users.map(u => u.id) }, createdAt: { gte: since } }, _count: { _all: true } }),
    db.notification.groupBy({ by: ['userId'], where: { userId: { in: users.map(u => u.id) } }, _max: { createdAt: true } }),
  ])
  const countBy = new Map(counts.map(c => [c.userId, c._count._all]))
  const latestBy = new Map(latest.map(c => [c.userId, c._max.createdAt]))

  const now = Date.now()
  const people: NotificationHealthPerson[] = users.map(u => {
    const devices = u.pushSubscriptions.map(s => {
      const host = (() => { try { return new URL(s.endpoint).host } catch { return '' } })()
      const info = pushDeviceInfo(s.userAgent)
      return {
        id: s.id,
        label: info.label,
        kind: info.kind,
        service: SERVICE_LABELS.find(([re]) => re.test(host))?.[1] ?? host,
        registeredAt: s.createdAt.toISOString(),
        lastSentAt: s.lastSentAt?.toISOString() ?? null,
        lastDeliveredAt: s.lastDeliveredAt?.toISOString() ?? null,
        state: pushDeviceState(s, now),
      }
    })
    const lastDelivered = u.pushSubscriptions.reduce<Date | null>((max, s) => (s.lastDeliveredAt && (!max || s.lastDeliveredAt > max) ? s.lastDeliveredAt : max), null)
    return {
      id: u.id,
      name: u.name ?? '—',
      role: u.role,
      account: pushAccountState(u.pushSubscriptions, now),
      devices,
      lastDeliveredAt: lastDelivered?.toISOString() ?? null,
      notices24h: countBy.get(u.id) ?? 0,
      lastNoticeAt: latestBy.get(u.id)?.toISOString() ?? null,
    }
  })

  return NextResponse.json({ people, generatedAt: new Date(now).toISOString() })
}
