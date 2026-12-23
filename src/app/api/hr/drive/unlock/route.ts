import { NextRequest, NextResponse } from 'next/server'
import { isRateLimited, recordFailedAttempt, clearAttempts } from '@/lib/rate-limit'
import {
  checkDrivePassword, clearUnlockCookie, driveAccountGate, getDrivePasswordHash, isUnlocked, logDrive, setUnlockCookie,
} from '@/lib/hr-drive-server'

/** GET — lock-screen state for my drive: have I set my drive password, is it unlocked. */
export async function GET() {
  const gate = await driveAccountGate()
  if ('error' in gate) return gate.error
  const hash = await getDrivePasswordHash(gate.db, gate.userId)
  return NextResponse.json({
    passwordSet: !!hash,
    unlocked: !!hash && (await isUnlocked(gate.session, hash)),
  })
}

/** POST { password } — enter my drive password; sets the unlock cookie. */
export async function POST(req: NextRequest) {
  const gate = await driveAccountGate()
  if ('error' in gate) return gate.error
  const { db, userId } = gate

  const hash = await getDrivePasswordHash(db, userId)
  if (!hash) return NextResponse.json({ error: 'Set your drive password first.' }, { status: 409 })

  const rateKey = `hr-drive-unlock:${userId}`
  if (isRateLimited(rateKey)) return NextResponse.json({ error: 'Too many attempts. Try again in 15 minutes.' }, { status: 429 })

  const { password } = await req.json().catch(() => ({}))
  if (!password || typeof password !== 'string') return NextResponse.json({ error: 'Password is required' }, { status: 400 })

  if (!(await checkDrivePassword(password, hash))) {
    recordFailedAttempt(rateKey)
    await logDrive(gate, 'HR_DRIVE_UNLOCK_FAILED', 'Wrong drive password')
    return NextResponse.json({ error: 'Incorrect password' }, { status: 401 })
  }

  clearAttempts(rateKey)
  const res = NextResponse.json({ ok: true })
  setUnlockCookie(res, gate.session, hash)
  return res
}

/** DELETE — lock the drive again for this browser. */
export async function DELETE() {
  const res = NextResponse.json({ ok: true })
  clearUnlockCookie(res)
  return res
}
