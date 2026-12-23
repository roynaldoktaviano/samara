'use client'

import {
  File, FileArchive, FileAudio, FileImage, FileSpreadsheet, FileText, FileVideo, Folder, Presentation,
  type LucideIcon,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { fileCategory, type DriveItem, type FileCategory } from '@/lib/hr-drive'

// File-type colours (not brand colours): the same hue per type everywhere in the drive,
// so a PDF or a spreadsheet is recognisable at a glance in both light and dark mode.
const TYPE_STYLE: Record<FileCategory, { icon: LucideIcon; color: string; label: string }> = {
  folder: { icon: Folder, color: '#8b949e', label: 'Folder' },
  pdf: { icon: FileText, color: '#e5534b', label: 'PDF' },
  image: { icon: FileImage, color: '#e5534b', label: 'Image' },
  video: { icon: FileVideo, color: '#e5534b', label: 'Video' },
  audio: { icon: FileAudio, color: '#a371f7', label: 'Audio' },
  doc: { icon: FileText, color: '#4493f8', label: 'Document' },
  sheet: { icon: FileSpreadsheet, color: '#3fb950', label: 'Spreadsheet' },
  slides: { icon: Presentation, color: '#d29922', label: 'Presentation' },
  archive: { icon: FileArchive, color: '#8b949e', label: 'Archive' },
  text: { icon: FileText, color: '#8b949e', label: 'Text' },
  other: { icon: File, color: '#8b949e', label: 'File' },
}

export function typeLabel(item: Pick<DriveItem, 'kind' | 'mimeType' | 'name'>): string {
  return TYPE_STYLE[fileCategory(item)].label
}

export function DriveIcon({ item, className }: { item: Pick<DriveItem, 'kind' | 'mimeType' | 'name' | 'color'>; className?: string }) {
  const style = TYPE_STYLE[fileCategory(item)]
  const Icon = style.icon
  const color = item.kind === 'FOLDER' ? item.color ?? undefined : style.color
  return (
    <Icon
      className={cn('h-5 w-5 shrink-0', item.kind === 'FOLDER' && !item.color && 'text-muted-foreground', className)}
      style={color ? { color } : undefined}
      fill={item.kind === 'FOLDER' ? 'currentColor' : 'none'}
      fillOpacity={item.kind === 'FOLDER' ? 0.85 : undefined}
      strokeWidth={item.kind === 'FOLDER' ? 1.5 : 1.75}
    />
  )
}

/** fetch for drive routes: a 423 means the unlock expired or was revoked, so go back to the lock screen. */
export async function driveFetch(url: string, init: RequestInit | undefined, onLocked: () => void): Promise<Response> {
  const res = await fetch(url, init)
  if (res.status === 423) {
    onLocked()
    throw new DriveLockedError()
  }
  return res
}

export class DriveLockedError extends Error {
  constructor() { super('HR Drive is locked') }
}

export async function errorText(res: Response, fallback = 'Something went wrong'): Promise<string> {
  return (await res.json().catch(() => null))?.error ?? fallback
}

const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const timeFmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })

/** Drive-style date: time for today, "23 Dec" this year, full date otherwise. */
export function driveDate(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return timeFmt.format(d)
  const s = dateFmt.format(d)
  return d.getFullYear() === now.getFullYear() ? s.replace(/ \d{4}$/, '') : s
}
