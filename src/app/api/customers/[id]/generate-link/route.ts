import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import crypto from 'crypto'
import { canAccessCustomer } from '@/lib/customer-access'

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)

  const { id } = await params
  if (!(await canAccessCustomer(db, (session.user as { role?: string }).role, session.user.id, id))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const customer = await db.customer.findUnique({ where: { id } })
  if (!customer) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  // Reuse the existing token while it's still valid — regenerating used to
  // mint a fresh token every click, silently killing links already sent to
  // guests ("Link Not Valid"). Re-generating now just extends the expiry.
  const stillValid = customer.guestFormToken
    && (!customer.guestFormExpiresAt || customer.guestFormExpiresAt > new Date())
  const token = stillValid ? customer.guestFormToken! : crypto.randomBytes(32).toString('hex')
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) // 30 days

  await db.customer.update({
    where: { id },
    data: { guestFormToken: token, guestFormExpiresAt: expiresAt },
  })

  const fwdProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
  const fwdHost  = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  const baseUrl  = fwdProto && fwdHost
    ? `${fwdProto}://${fwdHost}`
    : (process.env.NEXTAUTH_URL ?? `${req.nextUrl.protocol}//${req.nextUrl.host}`)
  const link = `${baseUrl}/guest-form/${token}`

  return NextResponse.json({ link, expiresAt })
}
