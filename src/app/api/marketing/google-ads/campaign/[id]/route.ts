import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { roleMatches } from '@/lib/role-utils'
import { googleCampaignDetail } from '@/lib/google-ads-insights'

const ALLOWED = ['ADMIN', 'MARKETING', 'SUPER_ADMIN']

// Marketing › Google Ads › one campaign: its tree (ad groups / asset groups → ads + copy) and the
// stored daily rows of every level over ?since / ?until (the page aggregates them). DB only.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const id = (await params).id.replace(/\D/g, '')
  if (!id) return NextResponse.json({ error: 'Bad id' }, { status: 400 })
  const sp = req.nextUrl.searchParams
  const day = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : undefined)
  const db = await getDb(session)
  const data = await googleCampaignDetail(db, id, { since: day(sp.get('since')), until: day(sp.get('until')) })
  if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json(data)
}
