import { NextRequest, NextResponse } from 'next/server'
import type { DriveShareEntry, DriveShareRole, DriveSharesResponse } from '@/lib/hr-drive'
import { loadDrive, logDrive, requireDrive, userName, type DriveGate } from '@/lib/hr-drive-server'
import { notifyDriveShare } from '@/lib/drive-share-notify'

type Params = { params: Promise<{ id: string }> }

const asRole = (v: unknown): DriveShareRole | null => (v === 'VIEWER' || v === 'EDITOR' ? v : null)

/** The item, my index, and whether I may change its sharing (owner of a live item). */
async function load(gate: DriveGate, id: string) {
  const ix = await loadDrive(gate.db, gate.userId)
  const item = ix.byId.get(id)
  if (!item || !ix.access(id) || ix.hidden.has(id)) return null
  return { ix, item, canManage: item.ownerId === gate.userId }
}

const notOwner = () => NextResponse.json({ error: 'Only the owner can change who has access' }, { status: 403 })

/** GET — who has access: owner, people it is shared with, and shares inherited from folders above. */
export async function GET(_req: NextRequest, { params }: Params) {
  const gate = await requireDrive()
  if ('error' in gate) return gate.error
  const { id } = await params
  const ctx = await load(gate, id)
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { ix, item, canManage } = ctx

  const ancestors: { id: string; name: string }[] = []
  for (let cur = item.parentId ? ix.byId.get(item.parentId) : undefined; cur && ancestors.length < 200; cur = cur.parentId ? ix.byId.get(cur.parentId) : undefined) {
    ancestors.push({ id: cur.id, name: cur.name })
  }
  const shares = await gate.db.hrDriveShare.findMany({ where: { itemId: { in: [id, ...ancestors.map(a => a.id)] } }, orderBy: { createdAt: 'asc' } })
  const userIds = [...new Set([...shares.map(s => s.userId), ...(item.ownerId ? [item.ownerId] : [])])]
  const users = await gate.db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true } })
  const byUser = new Map(users.map(u => [u.id, u]))
  const entry = (s: (typeof shares)[number]): DriveShareEntry | null => {
    const u = byUser.get(s.userId)
    return u ? { id: u.id, name: u.name || u.email, email: u.email, role: asRole(s.role) ?? 'VIEWER', sharedByName: s.sharedByName } : null
  }

  const direct = shares.filter(s => s.itemId === id).map(entry).filter((e): e is DriveShareEntry => !!e)
  const directIds = new Set(direct.map(d => d.id))
  const inherited = shares
    .filter(s => s.itemId !== id && !directIds.has(s.userId))
    .map(s => { const e = entry(s); return e && { ...e, fromName: ancestors.find(a => a.id === s.itemId)?.name ?? 'a folder' } })
    .filter((e): e is NonNullable<typeof e> => !!e)

  const owner = item.ownerId ? byUser.get(item.ownerId) : undefined
  const body: DriveSharesResponse = {
    owner: owner ? { id: owner.id, name: owner.name || owner.email, email: owner.email } : item.ownerId === gate.userId
      ? { id: gate.userId, name: userName(gate.session), email: gate.session.user.email ?? '' } : null,
    shares: direct,
    inherited,
    canManage,
  }
  return NextResponse.json(body)
}

/**
 * POST { userIds: string[], role, message? } — share with ERP users (owner only). People who
 * already have it keep their row but get the new role. Only newly added people are notified
 * (bell + push + email with the link).
 */
export async function POST(req: NextRequest, { params }: Params) {
  const gate = await requireDrive()
  if ('error' in gate) return gate.error
  const { db, session, userId } = gate
  const { id } = await params
  const ctx = await load(gate, id)
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!ctx.canManage) return notOwner()

  const body = await req.json().catch(() => ({}))
  const role = asRole(body.role)
  const ids: string[] = Array.isArray(body.userIds) ? [...new Set(body.userIds.filter((x: unknown): x is string => typeof x === 'string'))] as string[] : []
  if (!role) return NextResponse.json({ error: 'Pick Viewer or Editor' }, { status: 400 })
  if (!ids.length) return NextResponse.json({ error: 'Pick at least one person' }, { status: 400 })

  const people = await db.user.findMany({
    where: { id: { in: ids.filter(x => x !== userId) }, role: { not: 'BOT' } },
    select: { id: true, name: true, email: true },
  })
  if (!people.length) return NextResponse.json({ error: 'Nobody to share with' }, { status: 400 })

  const existing = new Set((await db.hrDriveShare.findMany({ where: { itemId: id, userId: { in: people.map(p => p.id) } }, select: { userId: true } })).map(s => s.userId))
  const actor = userName(session)
  await db.$transaction(people.map(p => db.hrDriveShare.upsert({
    where: { itemId_userId: { itemId: id, userId: p.id } },
    create: { itemId: id, userId: p.id, role, sharedById: userId, sharedByName: actor },
    update: { role },
  })))

  const added = people.filter(p => !existing.has(p.id))
  await logDrive(gate, 'HR_DRIVE_SHARED',
    `Shared "${ctx.item.name}" with ${people.map(p => p.name || p.email).join(', ')} as ${role === 'EDITOR' ? 'Editor' : 'Viewer'}`, id)
  // Not awaited: the email send should not hold the dialog open.
  void notifyDriveShare(db, {
    tenantId: session.user.tenantId, actorName: actor, item: ctx.item, role,
    recipients: added, message: typeof body.message === 'string' ? body.message : null,
  })
  return NextResponse.json({ ok: true, added: added.length, updated: people.length - added.length })
}

/** PATCH { userId, role } — change someone's access (owner only). */
export async function PATCH(req: NextRequest, { params }: Params) {
  const gate = await requireDrive()
  if ('error' in gate) return gate.error
  const { id } = await params
  const ctx = await load(gate, id)
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!ctx.canManage) return notOwner()

  const body = await req.json().catch(() => ({}))
  const role = asRole(body.role)
  if (!role || typeof body.userId !== 'string') return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const { count } = await gate.db.hrDriveShare.updateMany({ where: { itemId: id, userId: body.userId }, data: { role } })
  if (!count) return NextResponse.json({ error: 'Not shared with this person' }, { status: 404 })
  await logDrive(gate, 'HR_DRIVE_SHARE_CHANGED', `Changed access to "${ctx.item.name}" to ${role === 'EDITOR' ? 'Editor' : 'Viewer'}`, id)
  return NextResponse.json({ ok: true })
}

/** DELETE ?userId= — stop sharing with someone (owner only). */
export async function DELETE(req: NextRequest, { params }: Params) {
  const gate = await requireDrive()
  if ('error' in gate) return gate.error
  const { id } = await params
  const ctx = await load(gate, id)
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!ctx.canManage) return notOwner()

  const target = req.nextUrl.searchParams.get('userId')
  if (!target) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  await gate.db.hrDriveShare.deleteMany({ where: { itemId: id, userId: target } })
  const who = await gate.db.user.findUnique({ where: { id: target }, select: { name: true, email: true } })
  await logDrive(gate, 'HR_DRIVE_UNSHARED', `Removed ${who?.name || who?.email || 'someone'}'s access to "${ctx.item.name}"`, id)
  return NextResponse.json({ ok: true })
}
