import { isR2Configured, putToR2 } from '@/lib/r2'

export const MAX_REPLY_IMAGES = 5
const MAX_IMAGE_BYTES = 5 * 1024 * 1024

// A PR the manager rejected at approval (not one Purchasing rejected after approval) —
// the only kind the requester can answer and the manager can still approve. Same test the
// Purchasing reopen uses in [id]/route.ts.
export function isManagerRejected(pr: { status: string; approverEmployeeId: string | null; approvedAt: Date | null }) {
  return pr.status === 'REJECTED' && !!pr.approverEmployeeId && !pr.approvedAt
}

export const REPLY_SELECT = {
  id: true, authorRole: true, message: true, imageKeys: true, createdAt: true,
  author: { select: { id: true, name: true } },
} as const

/**
 * Client sends compressed JPEG data URLs (src/lib/compressImage.ts). Stored on R2 when it's
 * configured (keeps big base64 out of the DB), else kept as data URLs like PR item photos.
 */
export async function storeReplyImages(requestId: string, images: unknown): Promise<{ urls: string[] } | { error: string }> {
  if (images == null) return { urls: [] }
  if (!Array.isArray(images) || images.some(i => typeof i !== 'string')) return { error: 'Invalid images' }
  if (images.length > MAX_REPLY_IMAGES) return { error: `At most ${MAX_REPLY_IMAGES} photos per reply` }
  const urls: string[] = []
  for (const src of images as string[]) {
    const m = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(src)
    if (!m) return { error: 'Photos must be images' }
    const bytes = Buffer.from(m[2], 'base64')
    if (bytes.length > MAX_IMAGE_BYTES) return { error: 'Each photo must be under 5MB' }
    if (!isR2Configured()) { urls.push(src); continue }
    const ext = m[1].split('/')[1].replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '')
    urls.push(await putToR2(`purchase-requests/${requestId}/replies/${Date.now()}-${crypto.randomUUID()}.${ext}`, bytes, m[1]))
  }
  return { urls }
}
