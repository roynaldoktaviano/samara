import { NextRequest, NextResponse } from 'next/server'
import { isRateLimited, recordFailedAttempt, clearAttempts } from '@/lib/rate-limit'
import { HR_DRIVE_MIN_PASSWORD } from '@/lib/hr-drive'
import {
  checkAccountPassword, getDrivePasswordHash, hrDriveRoleGate, logDrive, saveDrivePassword, setUnlockCookie, userName,
} from '@/lib/hr-drive-server'

/**
 * PUT { newPassword, accountPassword } — owners only: set the HR Drive password for the first
 * time, or change it (which locks every other open session). The owner confirms with their own
 * login password, not the old drive password, so a forgotten drive password can still be reset.
 */
export async function PUT(req: NextRequest) {
  const gate = await hrDriveRoleGate()
  if ('error' in gate) return gate.error
  const { session, db, isOwner } = gate
  if (!isOwner) return NextResponse.json({ error: 'Only an owner can set the HR Drive password' }, { status: 403 })

  const rateKey = `hr-drive-password:${session.user.id}`
  if (isRateLimited(rateKey)) return NextResponse.json({ error: 'Too many attempts. Try again in 15 minutes.' }, { status: 429 })

  const { newPassword, accountPassword } = await req.json().catch(() => ({}))
  if (typeof newPassword !== 'string' || newPassword.length < HR_DRIVE_MIN_PASSWORD) {
    return NextResponse.json({ error: `The drive password needs at least ${HR_DRIVE_MIN_PASSWORD} characters` }, { status: 400 })
  }
  if (typeof accountPassword !== 'string' || !(await checkAccountPassword(session, db, accountPassword))) {
    recordFailedAttempt(rateKey)
    return NextResponse.json({ error: 'Your account password is incorrect' }, { status: 401 })
  }
  clearAttempts(rateKey)

  const hadPassword = !!(await getDrivePasswordHash(db))
  const hash = await saveDrivePassword(db, newPassword, userName(session))
  await logDrive(gate,
    hadPassword ? 'HR_DRIVE_PASSWORD_CHANGED' : 'HR_DRIVE_PASSWORD_SET',
    hadPassword ? 'Changed the HR Drive password' : 'Set the HR Drive password')

  const res = NextResponse.json({ ok: true })
  setUnlockCookie(res, session, hash) // the owner stays in; everyone else must enter the new one
  return res
}
