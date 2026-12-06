import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { sendPushToUser } from '@/lib/push'

// "Send test notification" in Edit Profile — pushes to every device the caller has
// enabled, so they can check their phone/laptop actually receives notifications.
export async function POST() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)

  const devices = await db.pushSubscription.count({ where: { userId: session.user.id } })
  if (devices === 0) return NextResponse.json({ error: 'No device has notifications enabled for your account yet' }, { status: 409 })

  await sendPushToUser(db, session.user.id, {
    title: 'Test Notification',
    body: 'Notifications are working on this device ✅',
    url: '/',
    tag: 'push-test',
  })
  return NextResponse.json({ ok: true, devices })
}
