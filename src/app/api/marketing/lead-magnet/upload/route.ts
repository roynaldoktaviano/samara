import { NextRequest, NextResponse } from 'next/server'
import { marketingSession } from '@/lib/marketing-auth'
import { presignUpload, r2PublicUrl, isR2Configured } from '@/lib/r2'

const MAX_SIZE = 30 * 1024 * 1024 // 30MB — email providers cap attachments around 40MB in total

// Presigned upload for a lead-magnet PDF / hero image. Public URL (files domain): the email links
// to it ("View Document") and attaches it.
export async function POST(req: NextRequest) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!isR2Configured()) return NextResponse.json({ error: 'File hosting is not configured (R2 env vars missing)' }, { status: 500 })
  const { filename, contentType, size } = await req.json().catch(() => ({}))
  if (typeof filename !== 'string' || !filename.trim()) return NextResponse.json({ error: 'Missing file name' }, { status: 400 })
  if (typeof size === 'number' && size > MAX_SIZE) return NextResponse.json({ error: 'File must be under 30MB' }, { status: 400 })
  const type = typeof contentType === 'string' ? contentType : ''
  if (type !== 'application/pdf' && !type.startsWith('image/')) return NextResponse.json({ error: 'Only PDF or image files' }, { status: 400 })
  const safe = filename.trim().replace(/[^\w.\- ]+/g, '').replace(/\s+/g, '-').slice(-120) || 'file'
  const pathname = `lead-magnet/${Date.now()}-${safe}`
  try {
    const url = await presignUpload(pathname, type)
    return NextResponse.json({ url, publicUrl: r2PublicUrl(pathname) })
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Upload failed' }, { status: 500 })
  }
}
