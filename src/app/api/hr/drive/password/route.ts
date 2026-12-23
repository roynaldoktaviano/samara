import { NextRequest, NextResponse } from 'next/server'
import { isRateLimited, recordFailedAttempt, clearAttempts } from '@/lib/rate-limit'
import { HR_DRIVE_MIN_PASSWORD } from '@/lib/hr-drive'
import {
  checkAccountPassword, driveAccountGate, getDrivePasswordHash, logDrive, saveDrivePassword, setUnlockCookie, userName,
} from '@/lib/hr-drive-server'

/**
 * PUT { newPassword, accountPassword } — set my own drive password for the first time, change
 * it, or reset a forgotten one. Confirmed with my login password (not the old drive password),
 * so a forgotten drive password never locks anyone out of their files. Only my other open
 * sessions are locked out; nobody else's drive is affected.
 */
export async function PUT(req: NextRequest) {
  const gate = await driveAccountGate()
  if ('error' in gate) return gate.error
  const { session, db, userId } = gate

  const rateKey = `hr-drive-password:${userId}`
  if (isRateLimited(rateKey)) return NextResponse.json({ error: 'Too many attempts. Try again in 15 minutes.' }, { status: 429 })

  const { newPassword, accountPassword } = await req.json().catch(() => ({}))
  if (typeof newPassword !== 'string' || newPassword.length < HR_DRIVE_MIN_PASSWORD) {
    return NextResponse.json({ error: `The drive password needs at least ${HR_DRIVE_MIN_PASSWORD} characters` }, { status: 400 })
  }
  if (typeof accountPassword !== 'string' || !(await checkAccountPassword(session, db, accountPassword))) {
    recordFailedAttempt(rateKey)
    return NextResponse.json({ error: 'Your login password is incorrect' }, { status: 401 })
  }
  clearAttempts(rateKey)

  const hadPassword = !!(await getDrivePasswordHash(db, userId))
  const hash = await saveDrivePassword(db, userId, newPassword, userName(session))
  await logDrive(gate,
    hadPassword ? 'HR_DRIVE_PASSWORD_CHANGED' : 'HR_DRIVE_PASSWORD_SET',
    hadPassword ? 'Changed their drive password' : 'Set their drive password')

  const res = NextResponse.json({ ok: true })
  setUnlockCookie(res, session, hash)
  return res
}
