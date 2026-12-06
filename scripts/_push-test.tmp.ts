// Temporary: send a test push to one user's devices (by user id) and report each push service's answer. No DB writes.
import webpush from 'web-push'
import { db } from '@/lib/db'
import { createHash } from 'crypto'

async function main() {
  const userId = process.argv[2]
  if (!userId) throw new Error('usage: _push-test <userId>')
  webpush.setVapidDetails(process.env.VAPID_SUBJECT!, process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!, process.env.VAPID_PRIVATE_KEY!)
  const subs = await db.pushSubscription.findMany({ where: { userId } })
  for (const s of subs) {
    const host = new URL(s.endpoint).host
    const ua = /iPhone|iPad/.test(s.userAgent || '') ? 'iOS' : /Android/.test(s.userAgent || '') ? 'Android' : /Mac/.test(s.userAgent || '') ? 'Mac' : 'other'
    try {
      const r = await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({ title: 'Samara ERP — tes notifikasi', body: `Tes push baru ${new Date().toLocaleTimeString('id-ID', { timeZone: 'Asia/Makassar' })} (${ua}) — urgency high`, url: '/?open=bell', tag: 'push-test' }),
        { TTL: 86400, urgency: 'high', topic: createHash('sha256').update('push-test').digest('base64url').slice(0, 32) },
      )
      console.log('OK  ', r.statusCode, host, ua, s.createdAt.toISOString().slice(0, 10))
    } catch (e: any) {
      console.log('FAIL', e.statusCode, host, ua, s.createdAt.toISOString().slice(0, 10), '→', String(e.body || e.message).slice(0, 200))
    }
  }
}
main().finally(() => db.$disconnect())
