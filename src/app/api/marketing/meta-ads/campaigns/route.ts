import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { roleMatches } from '@/lib/role-utils'
import { tenantBrands } from '@/lib/whatsapp-brands'
import { listMetaCampaigns, metaAdsConfig } from '@/lib/meta-ads-insights'

const ALLOWED = ['ADMIN', 'MARKETING', 'SUPER_ADMIN']

// The Meta campaigns of this tenant's configured ad accounts — the picker on a campaign's Meta Ads
// channel. configured=false when no token / no account is set (the UI then keeps the manual name field).
export async function GET() {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const user = session.user as { tenantId?: string; tenantSlug?: string }
  const cfg = await metaAdsConfig(user.tenantId ?? '', tenantBrands(user.tenantSlug))
  if (!cfg.token || !cfg.accounts.length) return NextResponse.json({ configured: false, campaigns: [], errors: [] })
  const { campaigns, errors } = await listMetaCampaigns(cfg)
  return NextResponse.json({ configured: true, campaigns, errors })
}
