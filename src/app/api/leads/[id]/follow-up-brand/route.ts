import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { canAccessLead } from '@/lib/lead-access'
import { leadFollowUpBrand } from '@/lib/lead-follow-up-brand'

// Which WhatsApp number (brand) to follow this lead up from — preselects "Brand Number" in the
// Leads › Follow up by WhatsApp dialog. src/lib/lead-follow-up-brand.ts
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const { id } = await params
  const role = (session.user as { role?: string }).role
  if (!(await canAccessLead(db, role, session.user.id, id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const result = await leadFollowUpBrand(db, id, session.user.tenantSlug)
  if (!result) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json(result)
}
