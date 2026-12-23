import { NextRequest, NextResponse } from 'next/server'
import { presignDownload } from '@/lib/r2'
import { logDrive, requireHrDrive } from '@/lib/hr-drive-server'

/**
 * GET — open a drive file: redirects to a 5-minute signed R2 URL. `?download=1` saves it
 * under its drive name instead of showing it. Needs the drive to be unlocked, like every
 * other drive route, so a copied link is useless to anyone else.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireHrDrive()
  if ('error' in gate) return gate.error
  const { id } = await params
  const file = await gate.db.hrDriveItem.findUnique({ where: { id }, select: { kind: true, name: true, fileKey: true } })
  if (!file || file.kind !== 'FILE' || !file.fileKey) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const download = req.nextUrl.searchParams.get('download') === '1'
  if (download) await logDrive(gate, 'HR_DRIVE_FILE_DOWNLOADED', `Downloaded "${file.name}"`, id)

  const url = await presignDownload(file.fileKey, {
    expiresInSeconds: 300,
    // Header-safe ASCII; the real name stays in the drive.
    downloadName: download ? file.name.normalize('NFKD').replace(/[^\x20-\x7E]/g, '_').slice(0, 150) : undefined,
  })
  const res = NextResponse.redirect(url, 302)
  // Thumbnails re-request on every render; let the browser reuse the redirect while it is valid.
  res.headers.set('Cache-Control', download ? 'private, no-store' : 'private, max-age=240')
  return res
}
