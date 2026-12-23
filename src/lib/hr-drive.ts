// Drive (was HR Drive; every account has its own): shared types and helpers, safe to import
// from client components. Server side: src/lib/hr-drive-server.ts. API: src/app/api/hr/drive/*.

export type DriveKind = 'FOLDER' | 'FILE'
export type DriveView = 'drive' | 'shared' | 'recent' | 'starred' | 'trash' | 'search'

/** What the signed-in user may do with an item: their own, or what a share gives them. */
export type DriveAccess = 'OWNER' | 'EDITOR' | 'VIEWER'
export type DriveShareRole = 'VIEWER' | 'EDITOR'

export const SHARE_ROLES: { id: DriveShareRole; label: string; hint: string }[] = [
  { id: 'VIEWER', label: 'Viewer', hint: 'Can open and download' },
  { id: 'EDITOR', label: 'Editor', hint: 'Can also rename, upload and move to trash' },
]

export const canEdit = (access: DriveAccess | null | undefined) => access === 'OWNER' || access === 'EDITOR'

export interface DriveItem {
  id: string
  kind: DriveKind
  name: string
  parentId: string | null
  /** Name of the containing folder (null = My Drive), for Recent / Starred / Search / Trash. */
  locationName: string | null
  mimeType: string | null
  size: number | null
  color: string | null
  starred: boolean
  trashedAt: string | null
  createdByName: string | null
  updatedByName: string | null
  createdAt: string
  updatedAt: string
  access: DriveAccess
  /** Whose drive it is in (null = mine). */
  ownerName: string | null
  /** How many people the item itself is shared with (owner's view; 0 for others). */
  shareCount: number
}

export interface DriveCrumb { id: string; name: string }
export interface DriveFolderLite { id: string; name: string; parentId: string | null }

export interface DriveListResponse {
  items: DriveItem[]
  /** Breadcrumb from the root to the open folder (empty at My Drive). For a shared folder it
   *  starts at the topmost folder shared with me. */
  path: DriveCrumb[]
  /** My access to the open folder (null in lists that are not a folder, e.g. Shared with me). */
  folderAccess: DriveAccess | null
  /** Where the open folder lives: my own drive, or someone else's shared with me. */
  root: 'mine' | 'shared'
  usage: { bytes: number; files: number }
}

export interface DrivePerson { id: string; name: string; email: string }
export interface DriveShareEntry extends DrivePerson { role: DriveShareRole; sharedByName: string | null }
export interface DriveSharesResponse {
  owner: DrivePerson | null
  shares: DriveShareEntry[]
  /** Shares on folders above this item (read-only here, managed on that folder). */
  inherited: (DriveShareEntry & { fromName: string })[]
  canManage: boolean
}

export const HR_DRIVE_MAX_FILE_SIZE = 500 * 1024 * 1024 // must fit HrDriveItem.size (INTEGER)
export const HR_DRIVE_TRASH_DAYS = 30
export const HR_DRIVE_MIN_PASSWORD = 6

export const FOLDER_COLORS = [
  { id: 'default', label: 'Default', value: null },
  { id: 'gold', label: 'Gold', value: '#bdac7e' },
  { id: 'red', label: 'Red', value: '#e5534b' },
  { id: 'orange', label: 'Orange', value: '#f0883e' },
  { id: 'green', label: 'Green', value: '#3fb950' },
  { id: 'blue', label: 'Blue', value: '#4493f8' },
  { id: 'purple', label: 'Purple', value: '#a371f7' },
  { id: 'gray', label: 'Gray', value: '#8b949e' },
] as const

export type FileCategory = 'folder' | 'pdf' | 'image' | 'video' | 'audio' | 'doc' | 'sheet' | 'slides' | 'archive' | 'text' | 'other'

export function fileCategory(item: Pick<DriveItem, 'kind' | 'mimeType' | 'name'>): FileCategory {
  if (item.kind === 'FOLDER') return 'folder'
  const mime = (item.mimeType ?? '').toLowerCase()
  const ext = item.name.split('.').pop()?.toLowerCase() ?? ''
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf'
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  if (/spreadsheet|excel|csv/.test(mime) || ['xls', 'xlsx', 'csv', 'ods'].includes(ext)) return 'sheet'
  if (/presentation|powerpoint/.test(mime) || ['ppt', 'pptx', 'odp', 'key'].includes(ext)) return 'slides'
  if (/word|opendocument\.text|rtf/.test(mime) || ['doc', 'docx', 'odt', 'rtf', 'pages'].includes(ext)) return 'doc'
  if (/zip|rar|7z|tar|gzip/.test(mime) || ['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return 'archive'
  if (mime.startsWith('text/') || ['txt', 'md', 'json'].includes(ext)) return 'text'
  return 'other'
}

/** Files the browser can show inline in the preview overlay. */
export function canPreview(item: Pick<DriveItem, 'kind' | 'mimeType' | 'name'>): boolean {
  const c = fileCategory(item)
  return c === 'pdf' || c === 'image' || c === 'video' || c === 'audio' || c === 'text'
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null) return '—'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = bytes / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`
}

/** Link that opens an item in the ERP (notification, email, "Copy link"): page.tsx reads `?open=drive:<id>`. */
export function driveItemPath(id: string): string {
  return `/?open=${encodeURIComponent(`drive:${id}`)}`
}

export function parseDriveLink(link: string | null | undefined): string | null {
  return link?.match(/^drive:(.+)$/)?.[1] ?? null
}

export function driveFileUrl(id: string, opts: { download?: boolean } = {}): string {
  return `/api/hr/drive/items/${encodeURIComponent(id)}/file${opts.download ? '?download=1' : ''}`
}
