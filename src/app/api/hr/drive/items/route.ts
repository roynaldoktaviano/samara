import { NextRequest, NextResponse } from 'next/server'
import type { DriveListResponse } from '@/lib/hr-drive'
import { hiddenIds, pathTo, purgeOldTrash, requireHrDrive, toDto } from '@/lib/hr-drive-server'

/**
 * GET ?view=drive&folderId=… | recent | starred | trash | search&q=… | folders
 *  - drive:   the contents of one folder (no folderId = My Drive root), plus its breadcrumb
 *  - recent:  latest changed files anywhere
 *  - starred: what this user starred
 *  - trash:   items trashed directly (their contents come back with them on restore)
 *  - search:  name match across the drive
 *  - folders: every live folder, for the Move dialog
 */
export async function GET(req: NextRequest) {
  const gate = await requireHrDrive()
  if ('error' in gate) return gate.error
  const { session, db } = gate
  const userId = session.user.id
  const sp = req.nextUrl.searchParams
  const view = sp.get('view') ?? 'drive'

  if (view === 'trash') await purgeOldTrash(db)

  const all = await db.hrDriveItem.findMany({ orderBy: { name: 'asc' } })
  const hidden = hiddenIds(all)
  const names = new Map(all.filter(r => r.kind === 'FOLDER').map(r => [r.id, r.name]))
  const live = all.filter(r => !hidden.has(r.id))
  const liveFiles = live.filter(r => r.kind === 'FILE')
  const usage = { bytes: all.reduce((s, r) => s + (r.size ?? 0), 0), files: all.filter(r => r.kind === 'FILE').length }

  if (view === 'folders') {
    return NextResponse.json(live.filter(r => r.kind === 'FOLDER').map(r => ({ id: r.id, name: r.name, parentId: r.parentId })))
  }

  let items = live
  let path: DriveListResponse['path'] = []
  if (view === 'drive') {
    const folderId = sp.get('folderId') || null
    if (folderId) {
      const folder = all.find(r => r.id === folderId)
      if (!folder || folder.kind !== 'FOLDER' || hidden.has(folderId)) {
        return NextResponse.json({ error: 'This folder no longer exists or is in Trash' }, { status: 404 })
      }
    }
    items = live.filter(r => (r.parentId ?? null) === folderId)
    path = pathTo(all, folderId)
  } else if (view === 'recent') {
    items = [...liveFiles].sort((a, b) => +b.updatedAt - +a.updatedAt).slice(0, 100)
  } else if (view === 'starred') {
    items = live.filter(r => r.starredBy.includes(userId))
  } else if (view === 'trash') {
    // Top-level trashed items only: a file inside a trashed folder is restored with the folder.
    items = all
      .filter(r => r.trashedAt && !(r.parentId && hidden.has(r.parentId)))
      .sort((a, b) => +(b.trashedAt ?? 0) - +(a.trashedAt ?? 0))
  } else if (view === 'search') {
    const q = (sp.get('q') ?? '').trim().toLowerCase()
    items = q ? live.filter(r => r.name.toLowerCase().includes(q)).slice(0, 300) : []
  } else {
    return NextResponse.json({ error: 'Unknown view' }, { status: 400 })
  }

  const body: DriveListResponse = { items: items.map(r => toDto(r, userId, names)), path, usage }
  return NextResponse.json(body)
}
