import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { roleMatches } from '@/lib/role-utils'
import { metaCampaignList } from '@/lib/meta-ads-insights'

const ALLOWED = ['ADMIN', 'MARKETING', 'SUPER_ADMIN']

// Marketing › Meta Ads: every synced Meta campaign (MetaCampaign) with its stored stats over
// ?since=YYYY-MM-DD[&until=…] (none = all stored days). Read from the DB only, no Meta call.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const sp = req.nextUrl.searchParams
  const day = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : undefined)
  const db = await getDb(session)
  return NextResponse.json(await metaCampaignList(db, { since: day(sp.get('since')), until: day(sp.get('until')) }))
}
