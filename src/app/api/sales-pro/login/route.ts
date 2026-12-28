import { NextRequest, NextResponse } from 'next/server'
import { getClientIp } from '@/lib/client-ip'
import { signSalesProToken, SALES_PRO_COOKIE } from '@/lib/sales-pro-access'
import { isRateLimited, recordFailedAttempt, clearAttempts } from '@/lib/rate-limit'
import { createHash, timingSafeEqual } from 'crypto'

// Constant-time compare (hash first so different lengths don't short-circuit or throw).
function samePassword(a: string, b: string) {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())
}

function getIp(request: NextRequest) {
  return getClientIp(request) ?? 'unknown'
}

export async function POST(request: NextRequest) {
  const { password } = await request.json().catch(() => ({ password: '' }))
  if (typeof password !== 'string' || !password) {
    return NextResponse.json({ error: 'Password is required' }, { status: 400 })
  }

  const rateLimitKey = `sales-pro:${getIp(request)}`
  // One shared password for everyone: also cap wrong guesses from all IPs together.
  const globalKey = 'sales-pro:all'
  if (isRateLimited(rateLimitKey) || isRateLimited(globalKey, 50)) {
    return NextResponse.json({ error: 'Too many failed attempts. Please try again in a few minutes.' }, { status: 429 })
  }

  const expected = process.env.SALES_PRO_PASSWORD
  if (!expected) {
    return NextResponse.json({ error: 'This page is not configured yet (SALES_PRO_PASSWORD is empty)' }, { status: 500 })
  }

  if (!samePassword(password, expected)) {
    recordFailedAttempt(rateLimitKey)
    recordFailedAttempt(globalKey)
    return NextResponse.json({ error: 'Incorrect password' }, { status: 401 })
  }
  clearAttempts(rateLimitKey)

  const token = await signSalesProToken()
  const res = NextResponse.json({ ok: true })
  res.cookies.set(SALES_PRO_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30, // 30 days
  })
  return res
}
