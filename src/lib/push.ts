import webpush from 'web-push'
import { createHash } from 'crypto'
import type { PrismaClient } from '@prisma/client'

let configured = false
function ensureConfigured() {
  if (configured) return
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
  const privateKey = process.env.VAPID_PRIVATE_KEY
  const subject = process.env.VAPID_SUBJECT
  if (!publicKey || !privateKey || !subject) {
    throw new Error('VAPID keys are not configured (NEXT_PUBLIC_VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT)')
  }
  webpush.setVapidDetails(subject, publicKey, privateKey)
  configured = true
}

interface PushPayload {
  title: string
  body: string
  /** Where tapping the notification goes. Omitted / '/' → the ERP opens its notification bell. */
  url?: string
  /** Notifications with the same tag replace each other on the device (one card per chat / record).
   *  Derived from `url` when it points at a chat or lead (`/?open=whatsapp:<id>` …). */
  tag?: string
  /** 'high' (default) wakes a sleeping Android phone right away; 'normal' lets Doze batch it. */
  urgency?: 'high' | 'normal' | 'low'
  /** Seconds the push service keeps it for an offline device. Default 1 day — after that the
   *  in-app bell still has it, and a day-old buzz is noise. */
  ttl?: number
}

// The bell is where every notice lives, so a push with nowhere specific to go opens it
// instead of dropping the user on whatever page they happened to have open last.
const BELL_URL = '/?open=bell'

function tagFromUrl(url: string): string | undefined {
  const open = url.match(/[?&]open=([^&]+)/)?.[1]
  if (!open) return undefined
  const link = decodeURIComponent(open)
  return link === 'bell' ? undefined : link
}

// Web Push `Topic` header (≤32 URL-safe base64 chars): a newer push with the same topic
// replaces one the push service is still holding for an offline phone, so a phone coming back
// online gets the latest message per chat instead of a burst of twenty.
function topicFor(tag: string): string {
  return createHash('sha256').update(tag).digest('base64url').slice(0, 32)
}

function normalize(payload: PushPayload) {
  const url = !payload.url || payload.url === '/' ? BELL_URL : payload.url
  const tag = payload.tag ?? tagFromUrl(url)
  return {
    body: JSON.stringify({ title: payload.title, body: payload.body, url, ...(tag ? { tag } : {}) }),
    options: {
      TTL: payload.ttl ?? 86_400,
      urgency: payload.urgency ?? 'high',
      // A hung push-service socket must not stall the sender (webhooks await their notices).
      timeout: 10_000,
      ...(tag ? { topic: topicFor(tag) } : {}),
    } as webpush.RequestOptions,
  }
}

// Sends a browser/OS push to every device the user has subscribed on. Best-effort: a
// subscription that the push service reports as gone (404/410 — user revoked
// permission, uninstalled, etc.) is pruned so we stop wasting sends on it. Failures
// never throw past this function — push is a bonus channel on top of the in-app
// notification bell, not the source of truth.
export async function sendPushToUser(db: PrismaClient, userId: string, payload: PushPayload): Promise<void> {
  try {
    ensureConfigured()
  } catch (err) {
    console.error('[push] not configured:', err)
    return
  }

  // Explicit select: sending must keep working even on a DB that doesn't have the delivery-tracking
  // columns yet (recording the send below then just logs and carries on).
  const subscriptions = await db.pushSubscription.findMany({ where: { userId }, select: { id: true, endpoint: true, p256dh: true, auth: true } })
  if (subscriptions.length === 0) {
    console.warn(`[push] user ${userId} has no device with notifications enabled — "${payload.title}" not pushed`)
    return
  }

  const { body, options } = normalize(payload)
  await Promise.all(
    subscriptions.map(async sub => {
      // Taken BEFORE sending: the device can confirm (POST /api/push/ack) before sendNotification
      // even returns — a stamp taken after would postdate that receipt and read as "never confirmed".
      const sentAt = new Date()
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          body,
          options,
        )
        // Start the "waiting for the device to confirm" clock — only if nothing is already
        // pending, so lastSentAt stays the OLDEST unconfirmed push (see src/lib/push-health.ts).
        await db.pushSubscription.updateMany({
          where: { id: sub.id, OR: [{ lastSentAt: null }, { lastDeliveredAt: { gte: db.pushSubscription.fields.lastSentAt } }] },
          data: { lastSentAt: sentAt },
        }).catch(err => console.error('[push] could not record send for', sub.id, err))
      } catch (err: unknown) {
        const statusCode = (err as { statusCode?: number })?.statusCode
        if (statusCode === 404 || statusCode === 410) {
          console.warn(`[push] subscription ${sub.id} of user ${userId} expired (${statusCode}) — removed`)
          // deleteMany: no RETURNING of every column, so pruning works whatever the schema state.
          await db.pushSubscription.deleteMany({ where: { id: sub.id } }).catch(() => {})
        } else {
          const respBody = (err as { body?: string })?.body
          console.error(`[push] send failed for subscription ${sub.id} (${new URL(sub.endpoint).host}) status=${statusCode ?? '-'}`, respBody ?? err)
        }
      }
    }),
  )
}

export async function sendPushToUsers(db: PrismaClient, userIds: string[], payload: PushPayload): Promise<void> {
  await Promise.all([...new Set(userIds)].map(userId => sendPushToUser(db, userId, payload)))
}
