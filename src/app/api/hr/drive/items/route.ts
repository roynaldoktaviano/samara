import { NextRequest, NextResponse } from 'next/server'
import type { DriveListResponse } from '@/lib/hr-drive'
import { loadDrive, pathTo, purgeOldTrash, requireDrive, toDto } from '@/lib/hr-drive-server'

/**
 * GET ?view=drive&folderId=… | shared | recent | starred | trash | search&q=… | folders
 *  - drive:   one folder's contents (no folderId = my My Drive root) plus its breadcrumb. The
 *             folder can be mine or shared with me (any level inside a shared folder).
 *  - shared:  items other people shared with me (the topmost shared one of each tree)
 *  - recent:  latest changed files I can open
 *  - starred: what I starred and can still open
 *  - trash:   my items trashed directly (their contents come back with them on restore)
 *  - search:  name match across everything I can open
 *  - folders: my live folders, for the Move dialog (only owners move)
 */
export async function GET(req: NextRequest) {
  const gate = await requireDrive()
  if ('error' in gate) return gate.error
  const { db, userId } = gate
  const sp = req.nextUrl.searchParams
  const view = sp.get('view') ?? 'drive'

  if (view === 'trash') await purgeOldTrash(db, userId)

  const ix = await loadDrive(db, userId)
  const mine = ix.rows.filter(r => r.ownerId === userId)
  const live = ix.rows.filter(r => !ix.hidden.has(r.id) && ix.access(r.id))
  const liveFiles = live.filter(r => r.kind === 'FILE')
  const usage = { bytes: mine.reduce((s, r) => s + (r.size ?? 0), 0), files: mine.filter(r => r.kind === 'FILE').length }

  if (view === 'folders') {
    return NextResponse.json(live.filter(r => r.kind === 'FOLDER' && r.ownerId === userId).map(r => ({ id: r.id, name: r.name, parentId: r.parentId })))
  }

  let items = live
  let path: DriveListResponse['path'] = []
  let folderAccess: DriveListResponse['folderAccess'] = null
  let root: DriveListResponse['root'] = 'mine'
  if (view === 'drive') {
    const folderId = sp.get('folderId') || null
    if (folderId) {
      const folder = ix.byId.get(folderId)
      if (!folder || folder.kind !== 'FOLDER' || ix.hidden.has(folderId) || !ix.access(folderId)) {
        return NextResponse.json({ error: 'This folder no longer exists, is in Trash, or is no longer shared with you' }, { status: 404 })
      }
      items = live.filter(r => r.parentId === folderId)
      folderAccess = ix.access(folderId)
      root = folder.ownerId === userId ? 'mine' : 'shared'
    } else {
      items = live.filter(r => !r.parentId && r.ownerId === userId)
      folderAccess = 'OWNER'
    }
    path = pathTo(ix, folderId)
  } else if (view === 'shared') {
    items = [...ix.sharedRoots].sort((a, b) => +b.updatedAt - +a.updatedAt)
    root = 'shared'
  } else if (view === 'recent') {
    items = [...liveFiles].sort((a, b) => +b.updatedAt - +a.updatedAt).slice(0, 100)
  } else if (view === 'starred') {
    items = live.filter(r => r.starredBy.includes(userId))
  } else if (view === 'trash') {
    // Top-level trashed items only: a file inside a trashed folder is restored with the folder.
    items = mine
      .filter(r => r.trashedAt && !(r.parentId && ix.hidden.has(r.parentId)))
      .sort((a, b) => +(b.trashedAt ?? 0) - +(a.trashedAt ?? 0))
  } else if (view === 'search') {
    const q = (sp.get('q') ?? '').trim().toLowerCase()
    items = q ? live.filter(r => r.name.toLowerCase().includes(q)).slice(0, 300) : []
  } else {
    return NextResponse.json({ error: 'Unknown view' }, { status: 400 })
  }

  const body: DriveListResponse = { items: items.map(r => toDto(r, ix)), path, folderAccess, root, usage }
  return NextResponse.json(body)
}
