'use client'

import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, Download, Folder, HardDrive, Loader2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { canPreview, driveFileUrl, fileCategory, formatBytes, type DriveFolderLite, type DriveItem } from '@/lib/hr-drive'
import { cn } from '@/lib/utils'
import { DriveIcon, driveFetch } from './drive-ui'
import { SetupForm } from './DriveLockScreen'

// ── Move ──────────────────────────────────────────────────────────────────────────────

export function MoveDialog({ items, onClose, onMove, onLocked }: {
  items: DriveItem[] | null
  onClose: () => void
  onMove: (targetId: string | null) => Promise<void>
  onLocked: () => void
}) {
  const open = !!items?.length
  return (
    <Dialog open={open} onOpenChange={o => !o && onClose()}>
      <DialogContent className="max-w-md gap-0 p-0">
        {/* Mounted per opening, so it starts in the items' own folder with a fresh folder list. */}
        {open && <MoveBody items={items!} onClose={onClose} onMove={onMove} onLocked={onLocked} />}
      </DialogContent>
    </Dialog>
  )
}

function MoveBody({ items, onClose, onMove, onLocked }: {
  items: DriveItem[]
  onClose: () => void
  onMove: (targetId: string | null) => Promise<void>
  onLocked: () => void
}) {
  const [folders, setFolders] = useState<DriveFolderLite[] | null>(null)
  const [at, setAt] = useState<string | null>(items[0]?.parentId ?? null)
  const [busy, setBusy] = useState(false)
  const moving = useMemo(() => new Set(items.map(i => i.id)), [items])

  useEffect(() => {
    driveFetch('/api/hr/drive/items?view=folders', undefined, onLocked)
      .then(r => (r.ok ? r.json() : []))
      .then(setFolders)
      .catch(() => setFolders([]))
  }, [onLocked])

  const byId = useMemo(() => new Map((folders ?? []).map(f => [f.id, f])), [folders])
  const children = (folders ?? []).filter(f => (f.parentId ?? null) === at && !moving.has(f.id)).sort((a, b) => a.name.localeCompare(b.name))
  const current = at ? byId.get(at) : null
  const sameAsNow = items.every(i => (i.parentId ?? null) === at)

  async function confirm() {
    setBusy(true)
    try { await onMove(at) } finally { setBusy(false) }
  }

  const title = items.length === 1 ? `Move "${items[0].name}"` : `Move ${items.length} items`

  return (
    <>
      <DialogHeader className="px-5 pb-3 pt-5">
        <DialogTitle className="truncate pr-6">{title}</DialogTitle>
        <DialogDescription className="sr-only">Pick a destination folder</DialogDescription>
      </DialogHeader>
      <div className="flex items-center gap-1 border-y px-3 py-2 text-sm">
        {at ? (
          <button className="rounded-full p-1.5 hover:bg-muted" onClick={() => setAt(current?.parentId ?? null)} aria-label="Back">
            <ArrowLeft className="h-4 w-4" />
          </button>
        ) : <HardDrive className="mx-1.5 h-4 w-4 text-muted-foreground" />}
        <span className="truncate font-medium">{current?.name ?? 'My Drive'}</span>
      </div>
      <div className="h-72 overflow-y-auto py-1">
        {folders === null ? (
          <div className="flex h-full items-center justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : children.length === 0 ? (
          <p className="flex h-full items-center justify-center text-sm text-muted-foreground">No folders here</p>
        ) : children.map(f => (
          <button
            key={f.id}
            onClick={() => setAt(f.id)}
            className="flex w-full items-center gap-3 px-5 py-2 text-left text-sm hover:bg-muted"
          >
            <Folder className="h-5 w-5 text-muted-foreground" fill="currentColor" fillOpacity={0.85} strokeWidth={1.5} />
            <span className="flex-1 truncate">{f.name}</span>
            <ChevronRight className="h-4 w-4 text-muted-foreground" />
          </button>
        ))}
      </div>
      <div className="flex justify-end gap-2 border-t px-5 py-3">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button onClick={confirm} disabled={busy || sameAsNow}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Move here
        </Button>
      </div>
    </>
  )
}

// ── Change my drive password ──────────────────────────────────────────────────────────

export function ChangePasswordDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={o => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Change drive password</DialogTitle>
          <DialogDescription>Only your drive uses this password. Your other open sessions are locked out.</DialogDescription>
        </DialogHeader>
        {open && <SetupForm mode="change" onDone={onClose} />}
      </DialogContent>
    </Dialog>
  )
}

// ── Preview ───────────────────────────────────────────────────────────────────────────

export function PreviewOverlay({ item, files, onClose, onNavigate }: {
  item: DriveItem | null
  files: DriveItem[]
  onClose: () => void
  onNavigate: (item: DriveItem) => void
}) {
  const index = item ? files.findIndex(f => f.id === item.id) : -1
  const prev = index > 0 ? files[index - 1] : null
  const next = index >= 0 && index < files.length - 1 ? files[index + 1] : null

  useEffect(() => {
    if (!item) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowLeft' && prev) onNavigate(prev)
      else if (e.key === 'ArrowRight' && next) onNavigate(next)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [item, prev, next, onClose, onNavigate])

  if (!item) return null
  const src = driveFileUrl(item.id)
  const cat = fileCategory(item)

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/90 text-white" role="dialog" aria-modal="true" aria-label={item.name}>
      <div className="flex h-14 shrink-0 items-center gap-3 px-3">
        <button onClick={onClose} className="rounded-full p-2 hover:bg-white/10" aria-label="Close preview"><ArrowLeft className="h-5 w-5" /></button>
        <DriveIcon item={item} />
        <p className="min-w-0 flex-1 truncate text-sm font-medium">{item.name}</p>
        <a href={driveFileUrl(item.id, { download: true })} className="rounded-full p-2 hover:bg-white/10" aria-label="Download" title="Download">
          <Download className="h-5 w-5" />
        </a>
        <button onClick={onClose} className="rounded-full p-2 hover:bg-white/10" aria-label="Close"><X className="h-5 w-5" /></button>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center px-16 pb-6" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
        {!canPreview(item) ? (
          <div className="rounded-xl bg-neutral-800 px-10 py-8 text-center">
            <DriveIcon item={item} className="mx-auto mb-3 h-12 w-12" />
            <p className="text-sm font-medium">No preview available</p>
            <p className="mb-4 mt-1 text-xs text-white/60">{formatBytes(item.size)}</p>
            <Button asChild><a href={driveFileUrl(item.id, { download: true })}><Download className="mr-2 h-4 w-4" />Download</a></Button>
          </div>
        ) : cat === 'image' ? (
          <img key={item.id} src={src} alt={item.name} className="max-h-full max-w-full rounded object-contain shadow-2xl" />
        ) : cat === 'video' ? (
          <video key={item.id} src={src} controls autoPlay className="max-h-full max-w-full rounded shadow-2xl" />
        ) : cat === 'audio' ? (
          <audio key={item.id} src={src} controls autoPlay className="w-full max-w-lg" />
        ) : (
          <iframe key={item.id} src={src} title={item.name} className="h-full w-full max-w-5xl rounded bg-white shadow-2xl" />
        )}

        {prev && (
          <button onClick={() => onNavigate(prev)} className={navBtn('left-3')} aria-label="Previous file"><ChevronLeft className="h-6 w-6" /></button>
        )}
        {next && (
          <button onClick={() => onNavigate(next)} className={navBtn('right-3')} aria-label="Next file"><ChevronRight className="h-6 w-6" /></button>
        )}
      </div>
    </div>
  )
}

const navBtn = (side: string) => cn('absolute top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2.5 hover:bg-white/20', side)
