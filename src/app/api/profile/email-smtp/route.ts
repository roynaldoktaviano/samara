import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { encryptSecret } from '@/lib/tenant-secrets'
import { describeSmtpError, smtpHostForTenant, verifySmtpCredentials } from '@/lib/zoho-smtp'

// The signed-in rep's own Zoho mailbox connection for Chat › Email (see src/lib/zoho-smtp.ts).
// The app password is verified against Zoho before it's stored and is never sent back.

const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/

export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const db = await getDb(session)
  const user = await db.user.findUnique({
    where: { id: session.user.id },
    select: { email: true, emailSendAs: true, emailSmtpUser: true, emailSmtpPassword: true, emailSmtpVerifiedAt: true },
  })
  if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

  const tenantId = (session.user as { tenantId?: string }).tenantId
  return NextResponse.json({
    connected: !!(user.emailSmtpUser && user.emailSmtpPassword),
    smtpUser: user.emailSmtpUser,
    verifiedAt: user.emailSmtpVerifiedAt,
    sendAs: user.emailSendAs || user.email,
    host: await smtpHostForTenant(tenantId),
  })
}

export async function PUT(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => null)
  const smtpUser = String(body?.smtpUser ?? '').trim().toLowerCase()
  // Zoho shows app passwords in groups ("abcd efgh ijkl") — the spaces aren't part of it.
  const password = String(body?.password ?? '').replace(/\s+/g, '')
  if (!EMAIL_RE.test(smtpUser)) return NextResponse.json({ error: 'Enter your Zoho email address' }, { status: 400 })
  if (!password) return NextResponse.json({ error: 'Enter your Zoho app password' }, { status: 400 })

  const tenantId = (session.user as { tenantId?: string }).tenantId
  const host = await smtpHostForTenant(tenantId)
  try {
    await verifySmtpCredentials({ host, user: smtpUser, password })
  } catch (e) {
    return NextResponse.json({ error: describeSmtpError(e) }, { status: 400 })
  }

  const db = await getDb(session)
  const verifiedAt = new Date()
  await db.user.update({
    where: { id: session.user.id },
    data: { emailSmtpUser: smtpUser, emailSmtpPassword: encryptSecret(password), emailSmtpVerifiedAt: verifiedAt },
  })
  return NextResponse.json({ connected: true, smtpUser, verifiedAt })
}

export async function DELETE() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const db = await getDb(session)
  await db.user.update({
    where: { id: session.user.id },
    data: { emailSmtpUser: null, emailSmtpPassword: null, emailSmtpVerifiedAt: null },
  })
  return NextResponse.json({ connected: false })
}
