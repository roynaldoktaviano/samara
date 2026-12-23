import { NextRequest, NextResponse } from 'next/server'
import { cleanName, liveFolder, logDrive, requireHrDrive, toDto, userName } from '@/lib/hr-drive-server'

/**
 * POST { name, parentId } — new folder. `reuse: true` returns an existing live folder with the
 * same name in that place instead of making a second one (folder upload calls this per level).
 */
export async function POST(req: NextRequest) {
  const gate = await requireHrDrive()
  if ('error' in gate) return gate.error
  const { session, db } = gate

  const body = await req.json().catch(() => ({}))
  const name = cleanName(body.name)
  const parentId: string | null = typeof body.parentId === 'string' && body.parentId ? body.parentId : null
  if (!name) return NextResponse.json({ error: 'Folder name is required' }, { status: 400 })
  if (!(await liveFolder(db, parentId))) return NextResponse.json({ error: 'The destination folder no longer exists' }, { status: 404 })

  if (body.reuse) {
    const existing = await db.hrDriveItem.findFirst({ where: { kind: 'FOLDER', parentId, name, trashedAt: null } })
    if (existing) return NextResponse.json(toDto(existing, session.user.id, new Map()))
  }

  const folder = await db.hrDriveItem.create({
    data: {
      kind: 'FOLDER', name, parentId,
      createdById: session.user.id, createdByName: userName(session), updatedByName: userName(session),
    },
  })
  await logDrive(gate, 'HR_DRIVE_FOLDER_CREATED', `Created folder "${name}"`, folder.id)
  return NextResponse.json(toDto(folder, session.user.id, new Map()), { status: 201 })
}
