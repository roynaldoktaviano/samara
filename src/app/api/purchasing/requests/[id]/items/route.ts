import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { roleMatches } from '@/lib/role-utils'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { resolveLineInput, type LineInput } from '@/lib/purchasing/prLineEdit'

const ALLOWED = ['PURCHASING', 'ADMIN', 'SUPER_ADMIN']

// Purchasing adds a line to an already-verified (On Process) PR — e.g. the requester's
// item turned out to need an extra part. The line goes straight to Purchasing (no
// Warehouse stock check): the PR is already past that stage.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role ?? ''
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)

  const request = await db.purchaseRequest.findUnique({ where: { id }, select: { status: true } })
  if (!request) return NextResponse.json({ error: 'Request not found' }, { status: 404 })
  if (request.status !== 'ON_PROCESS') {
    return NextResponse.json({ error: 'Items can only be added while the request is On Process' }, { status: 409 })
  }

  const body = (await req.json()) as LineInput
  const line = await resolveLineInput(db, body)
  if ('error' in line) return NextResponse.json({ error: line.error }, { status: 400 })

  const created = await db.purchaseRequestItem.create({
    data: {
      id: crypto.randomUUID(),
      requestId: id,
      itemId: line.itemId,
      itemName: line.itemName,
      quantity: line.quantity,
      unit: line.unit,
      notes: body.notes?.trim() || null,
      viaWarehouse: false,
    },
  })
  await db.purchaseRequest.update({ where: { id }, data: { updatedAt: new Date() } })
  emitTenantEvent(session.user.tenantId, 'purchasing-requests')
  return NextResponse.json(created, { status: 201 })
}
