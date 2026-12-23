import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { isR2Configured, presignUpload } from '@/lib/r2'
import { safeFileName } from '@/lib/private-files'
import { HR_DRIVE_MAX_FILE_SIZE } from '@/lib/hr-drive'
import { R2_PREFIX, requireHrDrive } from '@/lib/hr-drive-server'

/**
 * POST { name, size, contentType } — a presigned R2 PUT for one file, so large files go straight
 * from the browser to R2 instead of through this server. The browser then registers the file
 * with POST /api/hr/drive/files { key, … }.
 */
export async function POST(req: NextRequest) {
  const gate = await requireHrDrive()
  if ('error' in gate) return gate.error
  if (!isR2Configured()) return NextResponse.json({ error: 'File hosting is not configured (R2 env vars missing)' }, { status: 500 })

  const { name, size, contentType } = await req.json().catch(() => ({}))
  if (typeof name !== 'string' || !name.trim()) return NextResponse.json({ error: 'File name is required' }, { status: 400 })
  if (typeof size !== 'number' || size < 0) return NextResponse.json({ error: 'File size is required' }, { status: 400 })
  if (size > HR_DRIVE_MAX_FILE_SIZE) return NextResponse.json({ error: 'Files must be under 500 MB' }, { status: 400 })

  const type = typeof contentType === 'string' && contentType ? contentType.slice(0, 150) : 'application/octet-stream'
  const key = `${R2_PREFIX}${randomUUID()}/${safeFileName(name).slice(-120)}`
  try {
    const url = await presignUpload(key, type, 30 * 60)
    return NextResponse.json({ url, key, contentType: type })
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Upload failed' }, { status: 500 })
  }
}
