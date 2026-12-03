'use client'

import { useState, useRef } from 'react'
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
const MAX_TOTAL_BYTES = 35 * 1024 * 1024 // Resend rejects emails over ~40MB once encoded

/** Uploads any number of files to R2 in parallel; keeps their public URLs in order of completion. */
export function useAttachmentUploads(pathPrefix: string, initial: string[] = []) {
  const [urls, setUrls] = useState<string[]>(initial)
  const [uploading, setUploading] = useState(0)
  const totalBytes = useRef(0)

  async function upload(files: File[]) {
    const accepted = files.filter(f => {
      if (f.size > MAX_FILE_BYTES) { toast.error(`${f.name} is over 20MB — share it as a link instead`); return false }
      if (totalBytes.current + f.size > MAX_TOTAL_BYTES) { toast.error(`${f.name} would make this email larger than 35MB`); return false }
      totalBytes.current += f.size
      return true
    })
    if (!accepted.length) return
    setUploading(n => n + accepted.length)
    await Promise.all(accepted.map(async f => {
      try {
        const { url } = await uploadToR2('/api/email-inbox/upload', `${pathPrefix}/${Date.now()}-${f.name}`, f)
        setUrls(prev => [...prev, url])
      } catch {
        totalBytes.current -= f.size
        toast.error(`Failed to upload ${f.name}`)
      } finally {
        setUploading(n => n - 1)
      }
    }))
  }
  function reset(next: string[] = []) { setUrls(next); totalBytes.current = 0 }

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
      </div>
    </div>
  )
}
