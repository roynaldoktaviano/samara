'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, X } from 'lucide-react'
import { downloadDataUrl, extFromDataUrl, isPdfDataUrl } from '@/lib/fileUpload'

// Downloads without leaving the page. Data URLs and private HR refs (/api/files/private/…,
// which set Content-Disposition from ?download=) work with a plain <a download>; any other
// cross-origin URL ignores `download` and would navigate away, so fetch it as a blob first.
async function downloadFile(src: string, filename: string) {
  if (src.startsWith('data:') || src.startsWith('/api/files/private/')) {
    downloadDataUrl(src, filename)
    return
  }
  try {
    const res = await fetch(src)
    if (!res.ok) throw new Error()
    const url = URL.createObjectURL(await res.blob())
    downloadDataUrl(url, filename)
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  } catch {
    downloadDataUrl(src, filename)
  }
}

// Shared full-screen photo/PDF viewer used wherever a Timeline step (or any other purchasing
// UI) links to a proof photo — dispatch/receipt photos, payment notas, transfer proofs.
// Portalled to <body> with pointer events re-enabled, so it also works when opened from
// inside a Radix <Dialog> (which disables pointer events on everything outside itself).
// Escape closes the lightbox first without also closing the dialog underneath.
export function PhotoLightbox({ photoKey, onClose, zIndexClass = 'z-60', downloadName }: {
  photoKey: string
  onClose: () => void
  zIndexClass?: string
  /** File name (without extension) used by the Download button. */
  downloadName?: string
}) {
  const isPdf = isPdfDataUrl(photoKey)
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const filename = `${(downloadName || (isPdf ? 'document' : 'photo')).replace(/[^a-z0-9._-]+/gi, '-')}.${isPdf ? 'pdf' : extFromDataUrl(photoKey)}`

  if (!mounted) return null
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isPdf ? 'PDF preview' : 'Photo preview'}
      className={`pointer-events-auto fixed inset-0 bg-black/70 ${zIndexClass} flex items-center justify-center p-4`}
      onClick={onClose}
    >
      <div className={`relative w-full ${isPdf ? 'max-w-4xl' : 'max-w-3xl'}`} onClick={e => e.stopPropagation()}>
        <div className="flex justify-end gap-2 mb-2">
          <button type="button" onClick={() => downloadFile(photoKey, filename)}
            className="inline-flex items-center gap-1.5 rounded-full bg-white/90 text-gray-900 px-3 py-1.5 text-xs font-medium hover:bg-white">
            <Download className="h-3.5 w-3.5" /> Download
          </button>
          <button type="button" onClick={onClose} aria-label="Close preview" className="bg-white/90 text-gray-900 rounded-full p-1.5 hover:bg-white">
            <X className="h-4 w-4" />
          </button>
        </div>
        {isPdf ? (
          <iframe src={photoKey} title="PDF preview" className="w-full h-[80vh] rounded-xl bg-white shadow-2xl" />
        ) : (
          <img src={photoKey} alt="Preview" className="w-full rounded-xl shadow-2xl object-contain max-h-[80vh]" />
        )}
        <p className="text-center text-white/60 text-xs mt-3">Click outside or press Esc to close</p>
      </div>
    </div>,
    document.body,
  )
}
