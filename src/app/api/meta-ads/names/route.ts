import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

// Names of Meta campaign / ad set / ad ids (?ids=a,b,…) → { [id]: { kind, name } }, unknown ids left
// out. Our newer ads send ids as UTMs; every screen showing a lead's / subscriber's UTMs turns them
// into names with this (src/components/shared/MetaName.tsx) — hence any signed-in user.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const ids = [...new Set((req.nextUrl.searchParams.get('ids') ?? '').split(',').filter(id => /^\d{10,25}$/.test(id)))].slice(0, 200)
  if (!ids.length) return NextResponse.json({})
  const db = await getDb(session)
  const [campaigns, adsets, ads] = await Promise.all([
    db.metaCampaign.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
    db.metaAdSet.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
    db.metaAd.findMany({ where: { adId: { in: ids } }, select: { adId: true, name: true } }),
  ])
  return NextResponse.json(Object.fromEntries([
    ...campaigns.map(c => [c.id, { kind: 'Campaign', name: c.name }]),
    ...adsets.map(a => [a.id, { kind: 'Ad set', name: a.name }]),
    ...ads.filter(a => a.name).map(a => [a.adId, { kind: 'Ad', name: a.name }]),
  ]))
}
