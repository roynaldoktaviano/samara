import { NextRequest, NextResponse } from 'next/server'
import { isRateLimited, recordFailedAttempt, clearAttempts } from '@/lib/rate-limit'
import {
  checkDrivePassword, clearUnlockCookie, getDrivePasswordHash, hrDriveRoleGate, isUnlocked, logDrive, setUnlockCookie,
} from '@/lib/hr-drive-server'

/** GET — lock-screen state: is a drive password set, is it unlocked for me, am I an owner. */
export async function GET() {
  const gate = await hrDriveRoleGate()
  if ('error' in gate) return gate.error
  const hash = await getDrivePasswordHash(gate.db)
  return NextResponse.json({
    passwordSet: !!hash,
    unlocked: !!hash && (await isUnlocked(gate.session, hash)),
    isOwner: gate.isOwner,
  })
}

/** POST { password } — enter the drive password; sets the unlock cookie. */
export async function POST(req: NextRequest) {
  const gate = await hrDriveRoleGate()
  if ('error' in gate) return gate.error
  const { session, db } = gate

  const hash = await getDrivePasswordHash(db)
  if (!hash) return NextResponse.json({ error: 'No HR Drive password has been set yet. An owner has to set it first.' }, { status: 409 })

  const rateKey = `hr-drive-unlock:${session.user.id}`
  if (isRateLimited(rateKey)) return NextResponse.json({ error: 'Too many attempts. Try again in 15 minutes.' }, { status: 429 })

  const { password } = await req.json().catch(() => ({}))
  if (!password || typeof password !== 'string') return NextResponse.json({ error: 'Password is required' }, { status: 400 })

  if (!(await checkDrivePassword(password, hash))) {
    recordFailedAttempt(rateKey)
    await logDrive(gate, 'HR_DRIVE_UNLOCK_FAILED', 'Wrong HR Drive password')
    return NextResponse.json({ error: 'Incorrect password' }, { status: 401 })
  }

  clearAttempts(rateKey)
  const res = NextResponse.json({ ok: true })
  setUnlockCookie(res, session, hash)
  return res
}

/** DELETE — lock the drive again for this browser. */
export async function DELETE() {
  const res = NextResponse.json({ ok: true })
  clearUnlockCookie(res)
  return res
}
