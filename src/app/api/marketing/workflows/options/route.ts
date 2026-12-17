import { NextResponse } from 'next/server'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'

// What the builder's dropdowns offer: email templates, saved senders, teammates.
export async function GET() {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const [templates, senders, users] = await Promise.all([
    db.emailTemplate.findMany({ orderBy: { updatedAt: 'desc' }, select: { id: true, name: true } }),
    db.emailSenderIdentity.findMany({ orderBy: { fromName: 'asc' }, select: { fromEmail: true, fromName: true } }),
    db.user.findMany({ where: { role: { in: ['ADMIN', 'OWNER', 'MARKETING', 'SALES', 'SALES_MARKETING'] } }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
  ])
  return NextResponse.json({ templates, senders, users })
}
