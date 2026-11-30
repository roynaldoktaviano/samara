import { NextResponse } from 'next/server'
import { requireModuleAccess } from '@/lib/module-access'

/** Distinct nationalities seen across all leads, for the Leads Statistics "Country" filter. */
export async function GET() {
  // Leads Stats is not for every Sales rep (2026-11-30): ADMIN/MARKETING, or a role an admin
  // ticked 'leads-stats' for in Roles & Permissions.
  const auth = await requireModuleAccess(['leads-stats'], ['ADMIN', 'MARKETING'])
  if ('error' in auth) return auth.error
  const { db } = auth
  try {
    const rows = await db.lead.findMany({
      where: { deletedAt: null, nationality: { not: null } },
      select: { nationality: true },
      distinct: ['nationality'],
    })
    const countries = [...new Set(rows.map(r => r.nationality?.trim()).filter((n): n is string => !!n))].sort((a, b) => a.localeCompare(b))
    return NextResponse.json(countries)
  } catch (error) {
    console.error('Error fetching lead countries:', error)
    return NextResponse.json({ error: 'Failed to fetch countries' }, { status: 500 })
  }
}
