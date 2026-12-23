'use client'

import { useCallback, useRef, useState } from 'react'
import { CheckCircle2, ChevronDown, ChevronUp, Loader2, X, XCircle } from 'lucide-react'
import { HR_DRIVE_MAX_FILE_SIZE, formatBytes } from '@/lib/hr-drive'
import { cn } from '@/lib/utils'
import { DriveIcon, DriveLockedError, driveFetch, errorText } from './drive-ui'

export interface UploadInput { file: File; /** "Folder/Sub/file.pdf" for folder uploads */ relPath?: string }

interface UploadTask {
  id: string
  name: string
  size: number
  mime: string
  status: 'queued' | 'uploading' | 'done' | 'error' | 'canceled'
  progress: number
  error?: string
}

const CONCURRENCY = 3

/**
 * Upload queue: each file gets a presigned R2 PUT (/api/hr/drive/upload), is sent straight to R2
 * with progress, then registered (/api/hr/drive/files). Folder uploads create the folder tree
 * first (POST /folders with reuse, so two files in one folder share it).
 */
export function useDriveUploads({ onLocked, onUploaded }: { onLocked: () => void; onUploaded: () => void }) {
  const [tasks, setTasks] = useState<UploadTask[]>([])
  const [collapsed, setCollapsed] = useState(false)
  const xhrs = useRef(new Map<string, XMLHttpRequest>())

  const patch = useCallback((id: string, p: Partial<UploadTask>) => {
    setTasks(ts => ts.map(t => (t.id === id ? { ...t, ...p } : t)))
  }, [])

  const upload = useCallback(async (inputs: UploadInput[], parentId: string | null) => {
    if (!inputs.length) return
    const jobs = inputs.map(input => ({
      input,
      task: {
        id: crypto.randomUUID(),
        name: input.file.name,
        size: input.file.size,
        mime: input.file.type,
        status: 'queued' as const,
        progress: 0,
      },
    }))
    setCollapsed(false)
    setTasks(ts => [...jobs.map(j => j.task), ...ts])

    const folderCache = new Map<string, Promise<string | null>>()
    const ensureFolder = (parts: string[]): Promise<string | null> => {
      if (!parts.length) return Promise.resolve(parentId)
      const key = parts.join('/')
      if (!folderCache.has(key)) {
        folderCache.set(key, (async () => {
          const parent = await ensureFolder(parts.slice(0, -1))
          const res = await driveFetch('/api/hr/drive/folders', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: parts[parts.length - 1], parentId: parent, reuse: true }),
          }, onLocked)
          if (!res.ok) throw new Error(await errorText(res, 'Could not create folder'))
          return (await res.json()).id as string
        })())
      }
      return folderCache.get(key)!
    }

    let uploaded = 0
    const run = async ({ input, task }: (typeof jobs)[number]) => {
      const file = input.file
      if (file.size > HR_DRIVE_MAX_FILE_SIZE) { patch(task.id, { status: 'error', error: 'Over 500 MB' }); return }
      patch(task.id, { status: 'uploading' })
      try {
        const dirs = (input.relPath ?? '').split('/').slice(0, -1).filter(Boolean)
        const folderId = await ensureFolder(dirs)

        const signRes = await driveFetch('/api/hr/drive/upload', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: file.name, size: file.size, contentType: file.type || 'application/octet-stream' }),
        }, onLocked)
        if (!signRes.ok) throw new Error(await errorText(signRes, 'Upload failed'))
        const { url, key, contentType } = await signRes.json()

        await new Promise<void>((resolve, reject) => {
          const xhr = new XMLHttpRequest()
          xhrs.current.set(task.id, xhr)
          xhr.open('PUT', url)
          xhr.setRequestHeader('Content-Type', contentType)
          xhr.upload.onprogress = e => { if (e.lengthComputable) patch(task.id, { progress: e.loaded / e.total }) }
          xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Storage refused the file (${xhr.status})`)))
          xhr.onerror = () => reject(new Error('Network error while uploading'))
          xhr.onabort = () => reject(new Error('canceled'))
          xhr.send(file)
        }).finally(() => xhrs.current.delete(task.id))

        const saveRes = await driveFetch('/api/hr/drive/files', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key, name: file.name, size: file.size, mimeType: contentType, parentId: folderId }),
        }, onLocked)
        if (!saveRes.ok) throw new Error(await errorText(saveRes, 'Could not save the file'))
        patch(task.id, { status: 'done', progress: 1 })
        uploaded++
      } catch (e) {
        if (e instanceof DriveLockedError) { patch(task.id, { status: 'error', error: 'Drive locked' }); return }
        const msg = e instanceof Error ? e.message : 'Upload failed'
        patch(task.id, msg === 'canceled' ? { status: 'canceled' } : { status: 'error', error: msg })
      }
    }

    const queue = [...jobs]
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
      while (queue.length) await run(queue.shift()!)
    }))
    if (uploaded) onUploaded()
  }, [onLocked, onUploaded, patch])

  const cancel = useCallback((id: string) => xhrs.current.get(id)?.abort(), [])

  const active = tasks.filter(t => t.status === 'queued' || t.status === 'uploading').length
  const done = tasks.filter(t => t.status === 'done').length
  const failed = tasks.filter(t => t.status === 'error').length

  const panel = tasks.length > 0 && (
    <div className="fixed bottom-4 right-4 z-40 w-[340px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border bg-card shadow-2xl">
      <div className="flex items-center gap-2 bg-muted/70 px-4 py-3">
        <p className="flex-1 text-sm font-medium">
          {active ? `Uploading ${active} item${active === 1 ? '' : 's'}` : `${done} upload${done === 1 ? '' : 's'} complete${failed ? `, ${failed} failed` : ''}`}
        </p>
        <button onClick={() => setCollapsed(c => !c)} className="rounded-full p-1 hover:bg-background/60" aria-label={collapsed ? 'Expand' : 'Collapse'}>
          {collapsed ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </button>
        <button
          onClick={() => { if (!active) setTasks([]) }}
          disabled={!!active}
          className="rounded-full p-1 hover:bg-background/60 disabled:opacity-30"
          aria-label="Close"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      {!collapsed && (
        <ul className="max-h-72 divide-y overflow-y-auto">
          {tasks.map(t => (
            <li key={t.id} className="group flex items-center gap-3 px-4 py-2.5">
              <DriveIcon item={{ kind: 'FILE', name: t.name, mimeType: t.mime, color: null }} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{t.name}</p>
                <p className={cn('text-[11px]', t.status === 'error' ? 'text-destructive' : 'text-muted-foreground')}>
                  {t.status === 'error' ? t.error : t.status === 'canceled' ? 'Canceled' : t.status === 'uploading'
                    ? `${formatBytes(Math.round(t.size * t.progress))} of ${formatBytes(t.size)}` : formatBytes(t.size)}
                </p>
              </div>
              {t.status === 'done' && <CheckCircle2 className="h-5 w-5 text-green-600 dark:text-green-500" />}
              {t.status === 'error' && <XCircle className="h-5 w-5 text-destructive" />}
              {t.status === 'queued' && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
              {t.status === 'uploading' && (
                <button onClick={() => cancel(t.id)} className="relative h-6 w-6" aria-label="Cancel upload" title="Cancel upload">
                  <ProgressRing value={t.progress} className="group-hover:opacity-0" />
                  <X className="absolute inset-0 m-auto h-4 w-4 opacity-0 group-hover:opacity-100" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )

  return { upload, panel, uploading: active > 0 }
}

function ProgressRing({ value, className }: { value: number; className?: string }) {
  const r = 9
  const c = 2 * Math.PI * r
  return (
    <svg viewBox="0 0 24 24" className={cn('h-6 w-6 -rotate-90', className)}>
      <circle cx="12" cy="12" r={r} fill="none" strokeWidth="3" className="stroke-muted" />
      <circle cx="12" cy="12" r={r} fill="none" strokeWidth="3" strokeLinecap="round" className="stroke-primary transition-[stroke-dashoffset]"
        strokeDasharray={c} strokeDashoffset={c * (1 - value)} />
    </svg>
  )
}

/** Files (and folders, recursively) dropped from the desktop, with their relative paths. */
export async function filesFromDrop(dt: DataTransfer): Promise<UploadInput[]> {
  const entries = Array.from(dt.items ?? [])
    .map(i => (i.kind === 'file' ? (i as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }).webkitGetAsEntry?.() : null))
    .filter((e): e is FileSystemEntry => !!e)
  if (!entries.length) return Array.from(dt.files).map(file => ({ file }))

  const out: UploadInput[] = []
  const walk = async (entry: FileSystemEntry, path: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej))
      out.push({ file, relPath: path ? `${path}/${file.name}` : undefined })
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader()
      const dirPath = path ? `${path}/${entry.name}` : entry.name
      // readEntries returns at most 100 at a time: keep reading until it comes back empty.
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej))
        if (!batch.length) break
        for (const child of batch) await walk(child, dirPath)
      }
    }
  }
  for (const e of entries) await walk(e, '')
  return out
}
