import { NextRequest, NextResponse } from 'next/server'
import { FOLDER_COLORS } from '@/lib/hr-drive'
import {
  cleanName, deleteForever, hiddenIds, logDrive, requireHrDrive, subtreeIds, toDto, userName,
} from '@/lib/hr-drive-server'

type Params = { params: Promise<{ id: string }> }

/**
 * PATCH — any of:
 *   { name }             rename
 *   { parentId }         move (null = My Drive)
 *   { starred: bool }    star / unstar for me
 *   { color }            folder colour (null = default)
 *   { trashed: bool }    move to Trash / restore
 */
export async function PATCH(req: NextRequest, { params }: Params) {
  const gate = await requireHrDrive()
  if ('error' in gate) return gate.error
  const { session, db } = gate
  const { id } = await params
  const userId = session.user.id

  const all = await db.hrDriveItem.findMany({ select: { id: true, parentId: true, kind: true, name: true, trashedAt: true } })
  const item = await db.hrDriveItem.findUnique({ where: { id } })
  if (!item) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const hidden = hiddenIds(all)

  const body = await req.json().catch(() => ({}))
  const data: Record<string, unknown> = {}
  const log: string[] = []

  if ('name' in body) {
    const name = cleanName(body.name)
    if (!name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })
    if (name !== item.name) { data.name = name; log.push(`Renamed "${item.name}" to "${name}"`) }
  }

  if ('parentId' in body) {
    const parentId: string | null = typeof body.parentId === 'string' && body.parentId ? body.parentId : null
    if (parentId) {
      const target = all.find(r => r.id === parentId)
      if (!target || target.kind !== 'FOLDER' || hidden.has(parentId)) {
        return NextResponse.json({ error: 'The destination folder no longer exists' }, { status: 404 })
      }
      if (subtreeIds(all, id).includes(parentId)) {
        return NextResponse.json({ error: 'A folder cannot be moved into itself' }, { status: 400 })
      }
    }
    if (parentId !== item.parentId) {
      data.parentId = parentId
      log.push(`Moved "${item.name}" to ${parentId ? `"${all.find(r => r.id === parentId)?.name}"` : 'My Drive'}`)
    }
  }

  if ('color' in body && item.kind === 'FOLDER') {
    const allowed = FOLDER_COLORS.map(c => c.value as string | null)
    data.color = allowed.includes(body.color ?? null) ? body.color ?? null : null
  }

  if ('starred' in body) {
    const set = new Set(item.starredBy)
    if (body.starred) set.add(userId)
    else set.delete(userId)
    data.starredBy = [...set]
  }

  if ('trashed' in body) {
    if (body.trashed && !item.trashedAt) {
      data.trashedAt = new Date()
      data.trashedById = userId
      log.push(`Moved "${item.name}" to Trash`)
    } else if (!body.trashed && item.trashedAt) {
      data.trashedAt = null
      data.trashedById = null
      // The old folder is gone or itself in Trash: restore to My Drive instead.
      if (item.parentId && hidden.has(item.parentId)) data.parentId = null
      log.push(`Restored "${item.name}"`)
    }
  }

  // Only real content changes bump "Last modified"; starring is personal.
  const contentChange = Object.keys(data).some(k => k !== 'starredBy')
  if (contentChange) data.updatedByName = userName(session)

  const updated = Object.keys(data).length
    ? await db.hrDriveItem.update({ where: { id }, data })
    : item
  for (const line of log) await logDrive(gate, 'HR_DRIVE_ITEM_UPDATED', line, id)

  const names = new Map(all.filter(r => r.kind === 'FOLDER').map(r => [r.id, r.name]))
  return NextResponse.json(toDto(updated, userId, names))
}

/** DELETE — delete forever. Only for items already in Trash (or inside a trashed folder). */
export async function DELETE(_req: NextRequest, { params }: Params) {
  const gate = await requireHrDrive()
  if ('error' in gate) return gate.error
  const { db } = gate
  const { id } = await params

  const all = await db.hrDriveItem.findMany({ select: { id: true, parentId: true, kind: true, name: true, trashedAt: true } })
  const item = all.find(r => r.id === id)
  if (!item) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!hiddenIds(all).has(id)) return NextResponse.json({ error: 'Move it to Trash first' }, { status: 400 })

  const count = await deleteForever(db, [id])
  await logDrive(gate, 'HR_DRIVE_DELETED_FOREVER', `Deleted "${item.name}" forever${count > 1 ? ` (${count} items)` : ''}`, id)
  return NextResponse.json({ ok: true, deleted: count })
}
