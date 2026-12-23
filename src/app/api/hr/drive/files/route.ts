import { NextRequest, NextResponse } from 'next/server'
import { HR_DRIVE_MAX_FILE_SIZE } from '@/lib/hr-drive'
import { R2_KEY_PATTERN, cleanName, loadDrive, logDrive, requireDrive, toDto, uploadTarget, userName } from '@/lib/hr-drive-server'

/**
 * POST { key, name, size, mimeType, parentId } — register a file the browser just PUT to R2,
 * in My Drive or a folder I can edit (see folders/route.ts for whose drive it lands in).
 */
export async function POST(req: NextRequest) {
  const gate = await requireDrive()
  if ('error' in gate) return gate.error
  const { session, db, userId } = gate

  const body = await req.json().catch(() => ({}))
  const key = typeof body.key === 'string' ? body.key : ''
  const name = cleanName(body.name)
  const parentId: string | null = typeof body.parentId === 'string' && body.parentId ? body.parentId : null
  const size = typeof body.size === 'number' && body.size >= 0 ? Math.min(Math.round(body.size), HR_DRIVE_MAX_FILE_SIZE) : null
  const mimeType = typeof body.mimeType === 'string' && body.mimeType ? body.mimeType.slice(0, 150) : null

  if (!R2_KEY_PATTERN.test(key) || key.includes('..')) return NextResponse.json({ error: 'Invalid file reference' }, { status: 400 })
  if (!name) return NextResponse.json({ error: 'File name is required' }, { status: 400 })
  const target = await uploadTarget(gate, parentId)
  if ('error' in target) return target.error
  if (await db.hrDriveItem.findFirst({ where: { fileKey: key }, select: { id: true } })) {
    return NextResponse.json({ error: 'This upload was already saved' }, { status: 409 })
  }

  const file = await db.hrDriveItem.create({
    data: {
      kind: 'FILE', name, parentId, fileKey: key, size, mimeType, ownerId: target.ownerId,
      createdById: userId, createdByName: userName(session), updatedByName: userName(session),
    },
  })
  await logDrive(gate, 'HR_DRIVE_FILE_UPLOADED', `Uploaded "${name}"`, file.id)
  return NextResponse.json(toDto(file, await loadDrive(db, userId)), { status: 201 })
}
