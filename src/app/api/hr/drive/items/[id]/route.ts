import { NextRequest, NextResponse } from 'next/server'
import { FOLDER_COLORS } from '@/lib/hr-drive'
import {
  atLeast, cleanName, deleteForever, loadDrive, logDrive, requireDrive, subtreeIds, toDto, userName,
} from '@/lib/hr-drive-server'

type Params = { params: Promise<{ id: string }> }

/** GET — one item I can open (a link from a share notice / "Copy link" lands here first). */
export async function GET(_req: NextRequest, { params }: Params) {
  const gate = await requireDrive()
  if ('error' in gate) return gate.error
  const { id } = await params
  const ix = await loadDrive(gate.db, gate.userId)
  const item = ix.byId.get(id)
  if (!item || !ix.access(id)) {
    return NextResponse.json({ error: 'This item does not exist or is not shared with you' }, { status: 404 })
  }
  if (ix.hidden.has(id) && item.ownerId !== gate.userId) {
    return NextResponse.json({ error: 'This item was moved to Trash by its owner' }, { status: 404 })
  }
  return NextResponse.json({ ...toDto(item, ix), hidden: ix.hidden.has(id) })
}

/**
 * PATCH — any of:
 *   { name }             rename                     (editor)
 *   { parentId }         move (null = My Drive)     (owner, within their own drive)
 *   { starred: bool }    star / unstar for me       (anyone who can open it)
 *   { color }            folder colour              (editor)
 *   { trashed: bool }    move to Trash / restore    (editor; restore: owner, or who trashed it)
 */
export async function PATCH(req: NextRequest, { params }: Params) {
  const gate = await requireDrive()
  if ('error' in gate) return gate.error
  const { session, db, userId } = gate
  const { id } = await params

  const ix = await loadDrive(db, userId)
  const item = ix.byId.get(id)
  const access = ix.access(id)
  if (!item || !access) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const isOwner = access === 'OWNER'
  const canEdit = atLeast(access, 'EDITOR')
  const viewOnly = NextResponse.json({ error: 'You have view access only' }, { status: 403 })

  const body = await req.json().catch(() => ({}))
  const data: Record<string, unknown> = {}
  const log: string[] = []

  if ('name' in body) {
    if (!canEdit) return viewOnly
    const name = cleanName(body.name)
    if (!name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })
    if (name !== item.name) { data.name = name; log.push(`Renamed "${item.name}" to "${name}"`) }
  }

  if ('parentId' in body) {
    if (!isOwner) return NextResponse.json({ error: 'Only the owner can move this' }, { status: 403 })
    const parentId: string | null = typeof body.parentId === 'string' && body.parentId ? body.parentId : null
    if (parentId) {
      const target = ix.byId.get(parentId)
      if (!target || target.kind !== 'FOLDER' || ix.hidden.has(parentId) || target.ownerId !== userId) {
        return NextResponse.json({ error: 'The destination folder no longer exists' }, { status: 404 })
      }
      if (subtreeIds(ix.rows, id).includes(parentId)) {
        return NextResponse.json({ error: 'A folder cannot be moved into itself' }, { status: 400 })
      }
    }
    if (parentId !== item.parentId) {
      data.parentId = parentId
      log.push(`Moved "${item.name}" to ${parentId ? `"${ix.byId.get(parentId)?.name}"` : 'My Drive'}`)
    }
  }

  if ('color' in body && item.kind === 'FOLDER') {
    if (!canEdit) return viewOnly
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
      if (!canEdit) return viewOnly
      data.trashedAt = new Date()
      data.trashedById = userId
      log.push(`Moved "${item.name}" to Trash`)
    } else if (!body.trashed && item.trashedAt) {
      // The owner restores from their Trash; an editor can undo their own "Move to trash".
      if (!isOwner && !(canEdit && item.trashedById === userId)) {
        return NextResponse.json({ error: 'Only the owner can restore this' }, { status: 403 })
      }
      data.trashedAt = null
      data.trashedById = null
      // The old folder is gone or itself in Trash: restore to the owner's My Drive instead.
      if (item.parentId && ix.hidden.has(item.parentId)) data.parentId = null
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

  ix.byId.set(id, updated)
  return NextResponse.json(toDto(updated, ix))
}

/** DELETE — delete forever. Owner only, and only for items already in Trash (or inside a trashed folder). */
export async function DELETE(_req: NextRequest, { params }: Params) {
  const gate = await requireDrive()
  if ('error' in gate) return gate.error
  const { db, userId } = gate
  const { id } = await params

  const ix = await loadDrive(db, userId)
  const item = ix.byId.get(id)
  if (!item || !ix.access(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (item.ownerId !== userId) return NextResponse.json({ error: 'Only the owner can delete this forever' }, { status: 403 })
  if (!ix.hidden.has(id)) return NextResponse.json({ error: 'Move it to Trash first' }, { status: 400 })

  const count = await deleteForever(db, [id])
  await logDrive(gate, 'HR_DRIVE_DELETED_FOREVER', `Deleted "${item.name}" forever${count > 1 ? ` (${count} items)` : ''}`, id)
  return NextResponse.json({ ok: true, deleted: count })
}
