import { NextRequest, NextResponse } from 'next/server'
import { requireModuleAccess } from '@/lib/module-access'
import { CONTACTS_LEGACY_MODULES } from '@/lib/role-permissions'
import { isContactTag } from '@/lib/contact-tags'
import { listContacts } from '@/lib/contacts-list'

/** Contacts list — one row per person with multi tags (src/lib/contacts-list.ts). */
export async function GET(req: NextRequest) {
  // Same gate as the Contacts menu: these roles, or any role granted Contacts in Roles & Permissions
  const auth = await requireModuleAccess(['contacts', ...CONTACTS_LEGACY_MODULES], ['ADMIN', 'SUPER_ADMIN', 'SALES', 'MARKETING'])
  if ('error' in auth) return auth.error
  const { db, session, role } = auth
  const sp = req.nextUrl.searchParams
  try {
    return NextResponse.json(await listContacts(db, {
      role,
      userId: session.user.id,
      search: sp.get('search')?.trim() ?? '',
      tags: (sp.get('tags') ?? '').split(',').filter(isContactTag),
      limit: Math.min(Math.max(parseInt(sp.get('limit') ?? '50') || 50, 1), 200),
      page: Math.max(parseInt(sp.get('page') ?? '1') || 1, 1),
    }))
  } catch (error) {
    console.error('Error listing contacts:', error)
    return NextResponse.json({ error: 'Failed to load contacts' }, { status: 500 })
  }
}
