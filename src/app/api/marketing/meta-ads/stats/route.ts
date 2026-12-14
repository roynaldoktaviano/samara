import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { roleMatches } from '@/lib/role-utils'
import { campaignVideoStats } from '@/lib/meta-ads-insights'

const ALLOWED = ['ADMIN', 'MARKETING', 'SUPER_ADMIN']

// ?campaignId=<Meta campaign id>[&since=YYYY-MM-DD][&until=YYYY-MM-DD] — the stored ad / video stats of
// one linked Meta campaign (totals, per ad, per day). Read from MetaAdDailyStat only, no Meta call.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const sp = req.nextUrl.searchParams
  const campaignId = (sp.get('campaignId') ?? '').replace(/\D/g, '')
  if (!campaignId) return NextResponse.json({ error: 'campaignId required' }, { status: 400 })
  const day = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : undefined)
  const db = await getDb(session)
  return NextResponse.json(await campaignVideoStats(db, campaignId, { since: day(sp.get('since')), until: day(sp.get('until')) }))
}
