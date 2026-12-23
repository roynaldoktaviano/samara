import { NextResponse } from 'next/server'
import type { DrivePerson } from '@/lib/hr-drive'
import { requireDrive } from '@/lib/hr-drive-server'

/** GET — ERP users I can share with (everyone but me and the BOT account), for the Share dialog. */
export async function GET() {
  const gate = await requireDrive()
  if ('error' in gate) return gate.error
  const users = await gate.db.user.findMany({
    where: { id: { not: gate.userId }, role: { not: 'BOT' } },
    select: { id: true, name: true, email: true },
    orderBy: [{ name: 'asc' }, { email: 'asc' }],
  })
  const people: DrivePerson[] = users.map(u => ({ id: u.id, name: u.name || u.email, email: u.email }))
  return NextResponse.json(people)
}
