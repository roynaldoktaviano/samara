'use client'

import { useState } from 'react'
import { Camera, Send, X, MessageSquareReply } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { PhotoSourceMenu } from '@/components/ui/file-preview'
import { PhotoLightbox } from '@/components/purchasing/PhotoLightbox'
import { useFileDrop } from '@/hooks/useFileDrop'
import { compressImage } from '@/lib/compressImage'
import { formatDate } from '@/lib/format'

export interface PrReply {
  id: string
  authorRole: 'REQUESTER' | 'APPROVER' | string
  message: string | null
  imageKeys: string[]
  createdAt: string
  author: { id: string; name: string | null }
}

const MAX_PHOTOS = 5

function timeOf(iso: string) {
  return `${formatDate(iso)} ${new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
}

/**
 * Conversation on a PR the manager rejected (POST /api/purchasing/requests/[id]/replies):
 * the manager's rejection reason on top, then requester ↔ manager messages with photos,
 * and a composer when `canReply`. `viewer` decides which side's bubbles sit on the right.
 */
export function PrRejectionThread({ requestId, rejectionReason, rejectedAt, rejectedByName, replies, viewer, canReply, onPosted, composerHint }: {
  requestId: string
  rejectionReason: string | null
  rejectedAt: string | null
  rejectedByName: string | null
  replies: PrReply[]
  viewer: 'REQUESTER' | 'APPROVER'
  canReply: boolean
  onPosted: (reply: PrReply) => void
  composerHint?: string
}) {
  const [message, setMessage] = useState('')
  const [photos, setPhotos] = useState<string[]>([])
  const [compressing, setCompressing] = useState(false)
  const [photoMenuOpen, setPhotoMenuOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const [lightbox, setLightbox] = useState<string | null>(null)

  async function addPhotos(files: File[]) {
    const images = files.filter(f => f.type.startsWith('image/'))
    if (images.length < files.length) toast.error('Only photos can be attached')
    const room = MAX_PHOTOS - photos.length
    if (room <= 0) { toast.error(`At most ${MAX_PHOTOS} photos per reply`); return }
    if (images.length > room) toast.error(`Only ${room} more photo${room > 1 ? 's' : ''} can be attached`)
    if (!images.length) return
    setCompressing(true)
    try {
      const compressed = await Promise.all(images.slice(0, room).map(f => compressImage(f)))
      setPhotos(p => [...p, ...compressed])
    } catch {
      toast.error('Could not read that photo')
    }
    setCompressing(false)
  }
  const { isDragging, dropProps } = useFileDrop(files => addPhotos(files), compressing || !canReply)

  async function send() {
    if (!message.trim() && photos.length === 0) return
    setSending(true)
    const res = await fetch(`/api/purchasing/requests/${requestId}/replies`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, images: photos }),
    })
    const data = await res.json().catch(() => ({}))
    setSending(false)
    if (!res.ok) { toast.error(data.error ?? 'Failed to send reply'); return }
    setMessage(''); setPhotos([])
    toast.success('Reply sent')
    onPosted(data)
  }

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2">
        <p className="text-[11px] font-semibold text-destructive uppercase tracking-wide">
          Rejected{rejectedByName && ` by ${rejectedByName}`}{rejectedAt && ` · ${formatDate(rejectedAt)}`}
        </p>
        <p className="text-sm text-destructive mt-0.5 whitespace-pre-wrap">{rejectionReason || 'No reason given.'}</p>
      </div>

      {replies.length > 0 && (
        <ul className="space-y-2">
          {replies.map(r => {
            const mine = r.authorRole === viewer
            return (
              <li key={r.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[85%] rounded-xl px-3 py-2 space-y-1.5 ${mine ? 'bg-primary/10' : 'bg-muted'}`}>
                  <p className="text-[11px] text-muted-foreground">
                    <span className="font-semibold text-foreground">{r.author.name ?? (r.authorRole === 'APPROVER' ? 'Manager' : 'Requester')}</span>
                    {' · '}{r.authorRole === 'APPROVER' ? 'Manager' : 'Requester'} · {timeOf(r.createdAt)}
                  </p>
                  {r.message && <p className="text-sm whitespace-pre-wrap break-words">{r.message}</p>}
                  {r.imageKeys.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {r.imageKeys.map((src, i) => (
                        <button key={i} type="button" onClick={() => setLightbox(src)} aria-label={`Open photo ${i + 1}`}
                          className="h-16 w-16 rounded-md overflow-hidden border bg-card">
                          <img src={src} alt={`Photo ${i + 1}`} className="h-full w-full object-cover" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {canReply && (
        <div {...dropProps} className={`rounded-lg border p-3 space-y-2 transition-colors ${isDragging ? 'border-warning bg-warning/10' : ''}`}>
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide flex items-center gap-1.5">
            <MessageSquareReply className="h-3.5 w-3.5" /> Reply
          </p>
          {composerHint && <p className="text-xs text-muted-foreground">{composerHint}</p>}
          <Textarea rows={3} className="resize-none" aria-label="Reply message"
            placeholder={viewer === 'REQUESTER' ? 'Explain why this is still needed, or answer your manager…' : 'Reply to the requester…'}
            value={message} onChange={e => setMessage(e.target.value)} />
          {photos.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {photos.map((src, i) => (
                <div key={i} className="relative h-16 w-16 rounded-md overflow-hidden border">
                  <img src={src} alt={`Attachment ${i + 1}`} className="h-full w-full object-cover" />
                  <button type="button" aria-label={`Remove photo ${i + 1}`} onClick={() => setPhotos(p => p.filter((_, j) => j !== i))}
                    className="absolute top-0.5 right-0.5 bg-black/50 text-white rounded-full p-0.5">
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <div className="relative">
              <Button type="button" variant="outline" size="sm" disabled={compressing || photos.length >= MAX_PHOTOS} onClick={() => setPhotoMenuOpen(o => !o)}>
                <Camera /> {compressing ? 'Processing…' : isDragging ? 'Drop photo' : `Add photo${photos.length ? ` (${photos.length}/${MAX_PHOTOS})` : ''}`}
              </Button>
              <PhotoSourceMenu open={photoMenuOpen} onClose={() => setPhotoMenuOpen(false)} onFiles={addPhotos} multiple />
            </div>
            <Button size="sm" onClick={send} loading={sending} disabled={compressing || (!message.trim() && photos.length === 0)}>
              {!sending && <Send />} Send Reply
            </Button>
          </div>
        </div>
      )}

      {lightbox && <PhotoLightbox photoKey={lightbox} onClose={() => setLightbox(null)} zIndexClass="z-70" downloadName={`pr-reply-photo`} />}
    </div>
  )
}
