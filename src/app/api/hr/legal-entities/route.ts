import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'

import { hrAccessRole, roleMatches } from '@/lib/role-utils'

const ALLOWED = ['OWNER', 'HR']

export async function GET() {
  const session = await getServerSession(authOptions)
  const role = hrAccessRole(session?.user)
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const entities = await db.legalEntity.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } })
  return NextResponse.json(entities)
}
