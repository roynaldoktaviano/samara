'use client'

import { useState, useRef, useEffect } from 'react'
import { toast } from 'sonner'
import { Paperclip, X, Loader2, Image as ImageIcon, FileText, Film } from 'lucide-react'
import { uploadToR2 } from '@/lib/r2-client'

/** Shared by the Email inbox (reply/compose/forward) and Leads' "Follow up by Email". */

export function fileNameFromUrl(url: string) {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '')
    return last.replace(/^\d+-/, '') || 'attachment'
  } catch { return 'attachment' }
}
export function FileTypeIcon({ name, className }: { name: string; className?: string }) {
  if (/\.(png|jpe?g|gif|webp|heic|svg)$/i.test(name)) return <ImageIcon className={className} />
  if (/\.(mp4|mov|m4v|webm|avi|mkv)$/i.test(name)) return <Film className={className} />
  return /\.pdf$/i.test(name) ? <FileText className={className} /> : <Paperclip className={className} />
}
export function AttachmentIcon({ name }: { name: string }) {
  return <span className="h-4 w-4 rounded-sm flex items-center justify-center bg-[#d93025] text-white shrink-0"><FileTypeIcon name={name} className="h-2.5 w-2.5" /></span>
}
const MAX_FILE_BYTES = 20 * 1024 * 1024 // matches /api/email-inbox/upload
/**
 * Resend rejects emails over 40MB *after* base64 (≈ +37%) → ~28MB of raw files. Past this the
 * server sends the largest files as download links instead (MAX_ATTACHMENT_TOTAL_BYTES in
 * src/lib/email-inbox.ts — keep in sync), so going over warns rather than blocks.
 */
const MAX_ATTACH_TOTAL_BYTES = 28_000_000

/** Toast after sending when the server turned some attachments into download links. */
export function notifyLinkedFiles(linkedFiles?: string[] | null) {
  if (!linkedFiles?.length) return
  toast.info(`Email was over 28MB — sent as download links instead of attachments: ${linkedFiles.join(', ')}`, { duration: 8000 })
}

/** Uploads any number of files to R2 in parallel; keeps their public URLs in order of completion. */
export function useAttachmentUploads(pathPrefix: string, initial: string[] = []) {
  const [urls, setUrls] = useState<string[]>(initial)
  const [uploading, setUploading] = useState(0)
  // Size per uploaded URL, so removing a file frees its share (restored drafts' sizes are unknown — the server re-checks).
  const sizes = useRef(new Map<string, number>())
  const urlsRef = useRef(urls)
  useEffect(() => { urlsRef.current = urls }, [urls])
  const pendingBytes = useRef(0)

  async function upload(files: File[]) {
    const accepted = files.filter(f => {
      if (f.size > MAX_FILE_BYTES) { toast.error(`${f.name} is over 20MB — share it as a link instead`); return false }
      return true
    })
    if (!accepted.length) return
    const current = urlsRef.current.reduce((n, u) => n + (sizes.current.get(u) ?? 0), 0) + pendingBytes.current
    const adding = accepted.reduce((n, f) => n + f.size, 0)
    if (current <= MAX_ATTACH_TOTAL_BYTES && current + adding > MAX_ATTACH_TOTAL_BYTES) {
      toast.warning('Attachments are now over 28MB — the largest files will be sent as download links instead of attachments', { duration: 8000 })
    }
    pendingBytes.current += adding
    setUploading(n => n + accepted.length)
    await Promise.all(accepted.map(async f => {
      try {
        const { url } = await uploadToR2('/api/email-inbox/upload', `${pathPrefix}/${Date.now()}-${f.name}`, f)
        sizes.current.set(url, f.size)
        setUrls(prev => [...prev, url])
      } catch {
        toast.error(`Failed to upload ${f.name}`)
      } finally {
        pendingBytes.current -= f.size
        setUploading(n => n - 1)
      }
    }))
  }
  function reset(next: string[] = []) { setUrls(next); sizes.current.clear() }

  return { urls, setUrls, uploading, upload, reset }
}

export function PendingAttachments({ urls, uploading, onRemove }: { urls: string[]; uploading: number; onRemove: (index: number) => void }) {
  if (!urls.length && !uploading) return null
  return (
    <div className="flex flex-wrap gap-2 px-4 pb-3">
      {urls.map((url, i) => (
        <span key={url} className="flex items-center gap-1.5 text-xs bg-muted/50 border px-2.5 py-1.5 rounded-full max-w-[240px]">
          <AttachmentIcon name={fileNameFromUrl(url)} /> <span className="truncate">{fileNameFromUrl(url)}</span>
          <button type="button" onClick={() => onRemove(i)} title="Remove" aria-label={`Remove ${fileNameFromUrl(url)}`} className="ml-0.5 text-muted-foreground hover:text-foreground"><X className="h-3 w-3" /></button>
        </span>
      ))}
      {uploading > 0 && (
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground px-2.5 py-1.5">
          <Loader2 className="h-3 w-3 animate-spin" /> Uploading {uploading} file{uploading > 1 ? 's' : ''}…
        </span>
      )}
    </div>
  )
}

export function DropOverlay() {
  return (
    <div className="absolute inset-2 z-20 rounded-xl border-2 border-dashed border-info bg-card/90 flex items-center justify-center pointer-events-none">
      <div className="text-center text-info">
        <Paperclip className="h-8 w-8 mx-auto mb-2" />
        <p className="text-sm font-medium">Drop files to attach</p>
        <p className="text-xs opacity-80">Images, PDF, video, documents — up to 20MB each</p>
        <p className="text-xs opacity-80 mt-1">Drop images onto the message text to place them inline</p>
      </div>
    </div>
  )
}
