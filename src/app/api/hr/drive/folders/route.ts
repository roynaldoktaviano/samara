import { NextRequest, NextResponse } from 'next/server'
import { cleanName, loadDrive, logDrive, requireDrive, toDto, uploadTarget, userName } from '@/lib/hr-drive-server'

/**
 * POST { name, parentId } — new folder in My Drive (parentId null) or in a folder I can edit
 * (mine, or shared with me as Editor: it then lands in that folder owner's drive).
 * `reuse: true` returns an existing live folder with the same name in that place instead of
 * making a second one (folder upload calls this per level).
 */
export async function POST(req: NextRequest) {
  const gate = await requireDrive()
  if ('error' in gate) return gate.error
  const { session, db, userId } = gate

  const body = await req.json().catch(() => ({}))
  const name = cleanName(body.name)
  const parentId: string | null = typeof body.parentId === 'string' && body.parentId ? body.parentId : null
  if (!name) return NextResponse.json({ error: 'Folder name is required' }, { status: 400 })
  const target = await uploadTarget(gate, parentId)
  if ('error' in target) return target.error

  if (body.reuse) {
    const existing = await db.hrDriveItem.findFirst({ where: { kind: 'FOLDER', parentId, ownerId: target.ownerId, name, trashedAt: null } })
    if (existing) return NextResponse.json(toDto(existing, await loadDrive(db, userId)))
  }

  const folder = await db.hrDriveItem.create({
    data: {
      kind: 'FOLDER', name, parentId, ownerId: target.ownerId,
      createdById: userId, createdByName: userName(session), updatedByName: userName(session),
    },
  })
  await logDrive(gate, 'HR_DRIVE_FOLDER_CREATED', `Created folder "${name}"`, folder.id)
  return NextResponse.json(toDto(folder, await loadDrive(db, userId)), { status: 201 })
}
