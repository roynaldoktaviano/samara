'use client'

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown, ArrowUp, ChevronDown, ChevronRight, Clock, Download, Eye, FileUp, FolderInput, FolderPlus, FolderUp,
  HardDrive, KeyRound, LayoutGrid, Link2, List, Loader2, Lock, MoreVertical, Palette, Pencil, Plus, RotateCcw, Search,
  Star, StarOff, Trash2, Upload, UserPlus, Users, X,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent,
  ContextMenuSubTrigger, ContextMenuTrigger,
} from '@/components/ui/context-menu'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useConfirm, usePrompt } from '@/components/ui/confirm-dialog'
import {
  FOLDER_COLORS, HR_DRIVE_TRASH_DAYS, canEdit, driveFileUrl, fileCategory, formatBytes,
  type DriveItem, type DriveListResponse,
} from '@/lib/hr-drive'
import { cn } from '@/lib/utils'
import { DriveIcon, DriveLockedError, driveDate, driveFetch, errorText } from './drive-ui'
import { ChangePasswordDialog, MoveDialog, PreviewOverlay } from './DriveDialogs'
import DriveShareDialog, { copyDriveLink } from './DriveShareDialog'
import { filesFromDrop, useDriveUploads, type UploadInput } from './useDriveUploads'

type NavView = 'drive' | 'shared' | 'recent' | 'starred' | 'trash'
type SortKey = 'name' | 'updatedAt' | 'size' | 'trashedAt'
type Sort = { key: SortKey; dir: 'asc' | 'desc' }

const DRAG_MIME = 'application/x-hr-drive'
const LAYOUT_KEY = 'hr-drive-layout'

const NAV: { id: NavView; label: string; icon: typeof HardDrive }[] = [
  { id: 'drive', label: 'My Drive', icon: HardDrive },
  { id: 'shared', label: 'Shared with me', icon: Users },
  { id: 'recent', label: 'Recent', icon: Clock },
  { id: 'starred', label: 'Starred', icon: Star },
  { id: 'trash', label: 'Trash', icon: Trash2 },
]

const DEFAULT_SORT: Record<NavView | 'search', Sort> = {
  drive: { key: 'name', dir: 'asc' },
  shared: { key: 'updatedAt', dir: 'desc' },
  recent: { key: 'updatedAt', dir: 'desc' },
  starred: { key: 'name', dir: 'asc' },
  search: { key: 'name', dir: 'asc' },
  trash: { key: 'trashedAt', dir: 'desc' },
}

interface MenuAction {
  key: string
  label: string
  icon: typeof HardDrive
  onSelect?: () => void
  destructive?: boolean
  separatorBefore?: boolean
  colors?: (value: string | null) => void
}

// Each account's own drive plus what others shared with it. Folders and files carry `access`
// (OWNER / EDITOR / VIEWER) and the menus offer only what that allows; the API enforces it.
// nav.view 'shared' with a folderId = browsing inside someone else's shared folder.
export default function DriveExplorer({ onLocked, onLock, openItemId, onOpenItemHandled }: {
  onLocked: () => void
  onLock: () => void
  /** An item to open once (from a share notice / copied link): its folder, or a file's preview. */
  openItemId?: string | null
  onOpenItemHandled?: () => void
}) {
  const confirm = useConfirm()
  const prompt = usePrompt()

  const [nav, setNav] = useState<{ view: NavView; folderId: string | null }>({ view: 'drive', folderId: null })
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const searching = debounced.trim().length > 0
  const viewKey = searching ? 'search' : nav.view

  const [data, setData] = useState<DriveListResponse | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [loadedKey, setLoadedKey] = useState<string | null>(null)
  const reload = useCallback(() => setReloadKey(k => k + 1), [])

  // Rendered only after the unlock (client side), so localStorage is safe to read here.
  const [layout, setLayout] = useState<'grid' | 'list'>(() => (localStorage.getItem(LAYOUT_KEY) === 'list' ? 'list' : 'grid'))
  // A picked sort only applies to the view it was picked in; every other view uses its default.
  const [sortPick, setSortPick] = useState<{ view: string; sort: Sort } | null>(null)
  const sort = sortPick?.view === viewKey ? sortPick.sort : DEFAULT_SORT[viewKey]
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const anchor = useRef<string | null>(null)

  const [moveItems, setMoveItems] = useState<DriveItem[] | null>(null)
  const [preview, setPreview] = useState<DriveItem | null>(null)
  const [changePw, setChangePw] = useState(false)
  const [shareItem, setShareItem] = useState<DriveItem | null>(null)
  const [osDrag, setOsDrag] = useState(false)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const osDragDepth = useRef(0)
  const fileInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)

  const { upload, panel } = useDriveUploads({ onLocked, onUploaded: reload })

  // ── Loading ───────────────────────────────────────────────────────────────────────

  useEffect(() => { localStorage.setItem(LAYOUT_KEY, layout) }, [layout])

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 300)
    return () => clearTimeout(t)
  }, [query])

  const params = new URLSearchParams(
    searching ? { view: 'search', q: debounced.trim() }
      : nav.folderId ? { view: 'drive', folderId: nav.folderId }
        : { view: nav.view },
  ).toString()
  const requestKey = `${params}#${reloadKey}`
  const loading = loadedKey !== requestKey

  useEffect(() => {
    const ctrl = new AbortController()
    driveFetch(`/api/hr/drive/items?${params}`, { signal: ctrl.signal }, onLocked)
      .then(async res => {
        if (res.status === 404 && nav.folderId) {
          toast.error(await errorText(res))
          setNav(n => ({ view: n.view, folderId: null }))
          return
        }
        if (!res.ok) throw new Error(await errorText(res, 'Could not load the drive'))
        const body: DriveListResponse = await res.json()
        setData(body)
        setSelected(sel => new Set([...sel].filter(id => body.items.some(i => i.id === id))))
      })
      .catch(e => {
        if (e instanceof DriveLockedError || (e as Error).name === 'AbortError') return
        toast.error((e as Error).message)
      })
      .finally(() => { if (!ctrl.signal.aborted) setLoadedKey(requestKey) })
    return () => ctrl.abort()
  }, [params, requestKey, nav.folderId, onLocked])

  // ── Derived lists ─────────────────────────────────────────────────────────────────

  const items = useMemo(() => {
    const list = [...(data?.items ?? [])]
    const mul = sort.dir === 'asc' ? 1 : -1
    list.sort((a, b) => {
      if (a.kind !== b.kind && viewKey !== 'recent') return a.kind === 'FOLDER' ? -1 : 1
      const va = sort.key === 'name' ? a.name.toLowerCase() : sort.key === 'size' ? a.size ?? -1 : (a[sort.key] ?? '')
      const vb = sort.key === 'name' ? b.name.toLowerCase() : sort.key === 'size' ? b.size ?? -1 : (b[sort.key] ?? '')
      if (va < vb) return -1 * mul
      if (va > vb) return 1 * mul
      return a.name.localeCompare(b.name)
    })
    return list
  }, [data, sort, viewKey])

  const folders = items.filter(i => i.kind === 'FOLDER')
  const files = items.filter(i => i.kind === 'FILE')
  const ordered = layout === 'grid' ? [...folders, ...files] : items
  const selectedItems = ordered.filter(i => selected.has(i.id))
  const inTrash = viewKey === 'trash'
  // Inside a folder (mine or shared with me): uploads go there. Recent / Starred / Search upload to
  // My Drive. Shared with me (top level), Trash, and folders I can only view take no uploads.
  const inFolderView = !searching && (nav.view === 'drive' || (nav.view === 'shared' && !!nav.folderId))
  const uploadTarget = inFolderView ? nav.folderId : null
  const canUpload = inTrash || (nav.view === 'shared' && !searching && !nav.folderId) ? false
    : inFolderView ? canEdit(loading && nav.folderId ? null : data?.folderAccess ?? (nav.folderId ? null : 'OWNER'))
      : true
  const rootName = nav.view === 'shared' ? 'Shared with me' : 'My Drive'
  const currentFolderName = data?.path.at(-1)?.name ?? rootName

  // ── Mutations ─────────────────────────────────────────────────────────────────────

  const patch = useCallback(async (targets: DriveItem[], body: Record<string, unknown>) => {
    const results = await Promise.all(targets.map(t => driveFetch(`/api/hr/drive/items/${t.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }, onLocked).then(async r => (r.ok ? null : errorText(r)))))
    const failed = results.filter(Boolean)
    if (failed.length) toast.error(failed[0] as string)
    reload()
    return failed.length === 0
  }, [onLocked, reload])

  const run = useCallback(async (fn: () => Promise<unknown>) => {
    try { await fn() } catch (e) { if (!(e instanceof DriveLockedError)) toast.error((e as Error).message) }
  }, [])

  const label = (targets: DriveItem[]) => (targets.length === 1 ? `"${targets[0].name}"` : `${targets.length} items`)

  const actions = useMemo(() => ({
    open(item: DriveItem) {
      if (item.kind === 'FOLDER') {
        if (inTrash) { toast('Restore this folder to open it'); return }
        setQuery(''); setDebounced('')
        setNav({ view: item.access === 'OWNER' ? 'drive' : 'shared', folderId: item.id })
      } else setPreview(item)
    },
    share: (item: DriveItem) => setShareItem(item),
    newFolder: () => run(async () => {
      const name = await prompt({ title: 'New folder', label: 'Folder name', defaultValue: 'Untitled folder', confirmLabel: 'Create' })
      if (!name?.trim()) return
      const res = await driveFetch('/api/hr/drive/folders', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, parentId: uploadTarget }),
      }, onLocked)
      if (!res.ok) throw new Error(await errorText(res))
      reload()
    }),
    rename: (item: DriveItem) => run(async () => {
      const name = await prompt({ title: 'Rename', defaultValue: item.name, confirmLabel: 'OK' })
      if (!name?.trim() || name === item.name) return
      await patch([item], { name })
    }),
    download(targets: DriveItem[]) {
      const fileTargets = targets.filter(t => t.kind === 'FILE')
      if (fileTargets.length < targets.length) toast('Folders can\'t be downloaded as a whole yet. Open the folder and select its files.')
      fileTargets.forEach((f, i) => setTimeout(() => {
        const a = document.createElement('a')
        a.href = driveFileUrl(f.id, { download: true })
        a.rel = 'noopener'
        document.body.appendChild(a)
        a.click()
        a.remove()
      }, i * 400))
    },
    move: (targets: DriveItem[]) => setMoveItems(targets),
    star: (targets: DriveItem[]) => run(async () => {
      const starred = !targets.every(t => t.starred)
      if (await patch(targets, { starred })) toast(starred ? `Added ${label(targets)} to Starred` : `Removed ${label(targets)} from Starred`)
    }),
    color: (targets: DriveItem[], color: string | null) => run(() => patch(targets.filter(t => t.kind === 'FOLDER'), { color })),
    trash: (targets: DriveItem[]) => run(async () => {
      if (!(await patch(targets, { trashed: true }))) return
      setSelected(new Set())
      toast(`${targets.length === 1 ? `"${targets[0].name}" was` : `${targets.length} items were`} moved to Trash`, {
        action: { label: 'Undo', onClick: () => { void patch(targets, { trashed: false }) } },
      })
    }),
    restore: (targets: DriveItem[]) => run(async () => {
      if (await patch(targets, { trashed: false })) toast(`Restored ${label(targets)}`)
    }),
    deleteForever: (targets: DriveItem[]) => run(async () => {
      const ok = await confirm({
        title: `Delete ${label(targets)} forever?`,
        description: 'Everything inside will be deleted too. You can\'t undo this.',
        confirmLabel: 'Delete forever',
        destructive: true,
      })
      if (!ok) return
      for (const t of targets) {
        const res = await driveFetch(`/api/hr/drive/items/${t.id}`, { method: 'DELETE' }, onLocked)
        if (!res.ok) toast.error(await errorText(res))
      }
      setSelected(new Set())
      reload()
    }),
    emptyTrash: () => run(async () => {
      const ok = await confirm({
        title: 'Empty trash?',
        description: 'All items in the trash will be deleted forever and you won\'t be able to restore them.',
        confirmLabel: 'Empty trash',
        destructive: true,
      })
      if (!ok) return
      const res = await driveFetch('/api/hr/drive/trash', { method: 'DELETE' }, onLocked)
      if (!res.ok) throw new Error(await errorText(res))
      reload()
    }),
  }), [confirm, inTrash, onLocked, patch, prompt, reload, run, uploadTarget])

  // Open an item from a share notice / copied link once the drive is unlocked.
  const openHandled = useRef(onOpenItemHandled)
  useEffect(() => { openHandled.current = onOpenItemHandled })
  useEffect(() => {
    if (!openItemId) return
    let cancelled = false
    driveFetch(`/api/hr/drive/items/${encodeURIComponent(openItemId)}`, undefined, onLocked)
      .then(async res => {
        if (!res.ok) { toast.error(await errorText(res, 'You don\'t have access to this item')); return }
        const item: DriveItem & { hidden?: boolean } = await res.json()
        if (cancelled) return
        setQuery(''); setDebounced('')
        const view: NavView = item.hidden ? 'trash' : item.access === 'OWNER' ? 'drive' : 'shared'
        if (item.kind === 'FOLDER' && !item.hidden) setNav({ view, folderId: item.id })
        else {
          // A file: open the folder it is in when I can open that folder too, then preview it.
          const parentOpen = !item.hidden && item.parentId && (item.access === 'OWNER' || item.locationName)
          setNav({ view, folderId: parentOpen ? item.parentId : null })
          if (item.kind === 'FILE') setPreview(item)
        }
      })
      .catch(e => { if (!(e instanceof DriveLockedError)) toast.error((e as Error).message) })
      .finally(() => { if (!cancelled) openHandled.current?.() })
    return () => { cancelled = true }
  }, [openItemId, onLocked])

  const moveTo = useCallback(async (targets: DriveItem[], parentId: string | null) => {
    const movable = targets.filter(t => t.access === 'OWNER' && t.id !== parentId && (t.parentId ?? null) !== parentId)
    if (!movable.length) return
    if (await patch(movable, { parentId })) toast(`Moved ${label(movable)}`)
  }, [patch])

  // ── Selection + keyboard ──────────────────────────────────────────────────────────

  function select(item: DriveItem, e: React.MouseEvent) {
    if (e.shiftKey && anchor.current) {
      const a = ordered.findIndex(i => i.id === anchor.current)
      const b = ordered.findIndex(i => i.id === item.id)
      const [from, to] = a < b ? [a, b] : [b, a]
      setSelected(new Set(ordered.slice(from, to + 1).map(i => i.id)))
      return
    }
    anchor.current = item.id
    if (e.metaKey || e.ctrlKey) {
      setSelected(sel => {
        const next = new Set(sel)
        if (next.has(item.id)) next.delete(item.id)
        else next.add(item.id)
        return next
      })
    } else setSelected(new Set([item.id]))
  }

  /** The items a menu on `item` acts on: the whole selection if it is part of it. */
  const targetsFor = (item: DriveItem) => (selected.has(item.id) ? selectedItems : [item])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (preview || moveItems || el.closest('input, textarea, [role="dialog"], [role="menu"]')) return
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedItems.length && !inTrash && selectedItems.every(i => canEdit(i.access))) { e.preventDefault(); actions.trash(selectedItems) }
      else if (e.key === 'Enter' && selectedItems.length === 1) actions.open(selectedItems[0])
      else if (e.key === 'Escape') setSelected(new Set())
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); setSelected(new Set(ordered.map(i => i.id))) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [actions, inTrash, moveItems, ordered, preview, selectedItems])

  // ── Menus (same entries for right-click and the ⋮ button) ─────────────────────────

  function menuFor(item: DriveItem): MenuAction[] {
    const t = targetsFor(item)
    const single = t.length === 1
    if (inTrash) {
      return [
        { key: 'restore', label: 'Restore', icon: RotateCcw, onSelect: () => actions.restore(t) },
        { key: 'delete', label: 'Delete forever', icon: Trash2, destructive: true, onSelect: () => actions.deleteForever(t) },
      ]
    }
    const allFolders = t.every(x => x.kind === 'FOLDER')
    const owns = t.every(x => x.access === 'OWNER')
    const edits = t.every(x => canEdit(x.access))
    const list: MenuAction[] = []
    if (single) list.push({ key: 'open', label: item.kind === 'FOLDER' ? 'Open' : 'Preview', icon: item.kind === 'FOLDER' ? FolderInput : Eye, onSelect: () => actions.open(item) })
    if (t.some(x => x.kind === 'FILE')) list.push({ key: 'download', label: 'Download', icon: Download, onSelect: () => actions.download(t) })
    if (single) {
      list.push({ key: 'share', label: owns ? 'Share' : 'Who has access', icon: owns ? UserPlus : Users, onSelect: () => actions.share(item), separatorBefore: true })
      list.push({ key: 'link', label: 'Copy link', icon: Link2, onSelect: () => copyDriveLink(item) })
    }
    const group: MenuAction[] = []
    if (single && edits) group.push({ key: 'rename', label: 'Rename', icon: Pencil, onSelect: () => actions.rename(item) })
    if (owns) group.push({ key: 'move', label: 'Move', icon: FolderInput, onSelect: () => actions.move(t) })
    group.push(t.every(x => x.starred)
      ? { key: 'star', label: 'Remove from Starred', icon: StarOff, onSelect: () => actions.star(t) }
      : { key: 'star', label: 'Add to Starred', icon: Star, onSelect: () => actions.star(t) })
    if (allFolders && edits) group.push({ key: 'color', label: 'Folder colour', icon: Palette, colors: c => actions.color(t, c) })
    group[0].separatorBefore = list.length > 0
    list.push(...group)
    if (edits) list.push({ key: 'trash', label: 'Move to trash', icon: Trash2, onSelect: () => actions.trash(t), separatorBefore: true })
    return list
  }

  function renderMenu(kind: 'context' | 'dropdown', list: MenuAction[]) {
    const Item = kind === 'context' ? ContextMenuItem : DropdownMenuItem
    const Sep = kind === 'context' ? ContextMenuSeparator : DropdownMenuSeparator
    const Sub = kind === 'context' ? ContextMenuSub : DropdownMenuSub
    const SubTrigger = kind === 'context' ? ContextMenuSubTrigger : DropdownMenuSubTrigger
    const SubContent = kind === 'context' ? ContextMenuSubContent : DropdownMenuSubContent
    return list.map(a => (
      <Fragment key={a.key}>
        {a.separatorBefore && <Sep />}
        {a.colors ? (
          <Sub>
            <SubTrigger><a.icon className="mr-2 h-4 w-4" />{a.label}</SubTrigger>
            <SubContent className="p-2">
              <div className="grid grid-cols-4 gap-1.5">
                {FOLDER_COLORS.map(c => (
                  <button
                    key={c.id}
                    title={c.label}
                    onClick={() => a.colors!(c.value)}
                    className="h-7 w-7 rounded-full border ring-offset-2 ring-offset-popover hover:ring-2 hover:ring-ring"
                    style={{ background: c.value ?? 'var(--muted-foreground)' }}
                  />
                ))}
              </div>
            </SubContent>
          </Sub>
        ) : (
          <Item onSelect={a.onSelect} variant={a.destructive ? 'destructive' : 'default'}>
            <a.icon className="mr-2 h-4 w-4" />{a.label}
          </Item>
        )}
      </Fragment>
    ))
  }

  function newMenuItems(kind: 'context' | 'dropdown') {
    const Item = kind === 'context' ? ContextMenuItem : DropdownMenuItem
    const Sep = kind === 'context' ? ContextMenuSeparator : DropdownMenuSeparator
    return (
      <>
        <Item onSelect={() => actions.newFolder()}><FolderPlus className="mr-2 h-4 w-4" />New folder</Item>
        <Sep />
        <Item onSelect={() => fileInput.current?.click()}><FileUp className="mr-2 h-4 w-4" />File upload</Item>
        <Item onSelect={() => folderInput.current?.click()}><FolderUp className="mr-2 h-4 w-4" />Folder upload</Item>
      </>
    )
  }

  // ── Drag & drop ───────────────────────────────────────────────────────────────────

  const isOsDrag = (e: React.DragEvent) => e.dataTransfer.types.includes('Files') && !e.dataTransfer.types.includes(DRAG_MIME)
  const isItemDrag = (e: React.DragEvent) => e.dataTransfer.types.includes(DRAG_MIME)

  // Only the owner moves things, and only inside their own drive.
  const canDrag = (item: DriveItem) => !inTrash && item.access === 'OWNER'
  const canDropOn = (item: DriveItem) => !inTrash && item.kind === 'FOLDER' && item.access === 'OWNER' && !selected.has(item.id)

  function onItemDragStart(item: DriveItem, e: React.DragEvent) {
    const t = targetsFor(item)
    if (!selected.has(item.id)) setSelected(new Set([item.id]))
    e.dataTransfer.setData(DRAG_MIME, JSON.stringify(t.map(x => x.id)))
    e.dataTransfer.effectAllowed = 'move'
  }

  function dropProps(targetId: string | null, enabled = true) {
    if (!enabled) return {}
    const id = targetId ?? '__root__'
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!isItemDrag(e)) return
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = 'move'
        if (dropTarget !== id) setDropTarget(id)
      },
      onDragLeave: () => setDropTarget(d => (d === id ? null : d)),
      onDrop: (e: React.DragEvent) => {
        if (!isItemDrag(e)) return
        e.preventDefault()
        e.stopPropagation()
        setDropTarget(null)
        const ids: string[] = JSON.parse(e.dataTransfer.getData(DRAG_MIME) || '[]')
        const dragged = (data?.items ?? []).filter(i => ids.includes(i.id) && i.id !== targetId)
        void moveTo(dragged, targetId)
      },
    }
  }

  const contentDropProps = {
    onDragEnter: (e: React.DragEvent) => { if (isOsDrag(e)) { osDragDepth.current++; setOsDrag(true) } },
    onDragOver: (e: React.DragEvent) => { if (isOsDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' } },
    onDragLeave: (e: React.DragEvent) => { if (isOsDrag(e) && --osDragDepth.current <= 0) { osDragDepth.current = 0; setOsDrag(false) } },
    onDrop: async (e: React.DragEvent) => {
      if (!isOsDrag(e)) return
      e.preventDefault()
      osDragDepth.current = 0
      setOsDrag(false)
      if (inTrash) { toast('You can\'t upload into Trash'); return }
      if (!canUpload) { toast(nav.view === 'shared' && nav.folderId ? 'You can only view this folder' : 'Open a folder to upload into it'); return }
      const inputs = await filesFromDrop(e.dataTransfer)
      void upload(inputs, uploadTarget)
    },
  }

  function onPick(e: React.ChangeEvent<HTMLInputElement>, folder: boolean) {
    const list = Array.from(e.target.files ?? [])
    e.target.value = ''
    const inputs: UploadInput[] = list.map(file => ({ file, relPath: folder ? file.webkitRelativePath || undefined : undefined }))
    if (canUpload) void upload(inputs, uploadTarget)
  }

  // ── Render ────────────────────────────────────────────────────────────────────────

  function goNav(view: NavView) {
    setQuery(''); setDebounced('')
    setNav({ view, folderId: null })
  }

  const title = searching ? 'Search results' : NAV.find(n => n.id === nav.view)!.label

  return (
    <div className="flex h-full gap-3">
      <input ref={fileInput} type="file" multiple hidden onChange={e => onPick(e, false)} />
      <input
        ref={folderInput}
        type="file"
        hidden
        onChange={e => onPick(e, true)}
        {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
      />

      {/* ── Left rail ── */}
      <aside className="hidden w-56 shrink-0 flex-col md:flex">
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={!canUpload}>
            <button className="mb-4 flex h-14 w-fit items-center gap-3 rounded-2xl border bg-card pl-4 pr-6 text-sm font-medium shadow-sm transition-shadow hover:bg-muted/60 hover:shadow-md disabled:pointer-events-none disabled:opacity-50">
              <Plus className="h-6 w-6 text-primary" strokeWidth={2.25} />
              New
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">{newMenuItems('dropdown')}</DropdownMenuContent>
        </DropdownMenu>

        <nav className="space-y-0.5">
          {NAV.map(n => {
            const active = !searching && nav.view === n.id
            return (
              <button
                key={n.id}
                onClick={() => goNav(n.id)}
                {...dropProps(null, n.id === 'drive')}
                className={cn(
                  'flex h-9 w-full items-center gap-4 rounded-full px-4 text-sm transition-colors',
                  active ? 'bg-primary/20 font-semibold text-foreground' : 'text-foreground/80 hover:bg-muted',
                  n.id === 'drive' && dropTarget === '__root__' && 'ring-2 ring-primary',
                )}
              >
                <n.icon className={cn('h-[18px] w-[18px]', active && n.id === 'starred' && 'fill-current')} />
                {n.label}
              </button>
            )
          })}
        </nav>

        <div className="mt-4 border-t px-4 pt-4">
          <p className="flex items-center gap-2 text-sm"><HardDrive className="h-4 w-4 text-muted-foreground" />Storage</p>
          <p className="mt-1.5 text-xs text-muted-foreground">
            {data ? `${formatBytes(data.usage.bytes)} used · ${data.usage.files} file${data.usage.files === 1 ? '' : 's'}` : '—'}
          </p>
        </div>

        <div className="mt-auto space-y-0.5 pt-4">
          <button onClick={() => setChangePw(true)} className="flex h-9 w-full items-center gap-4 rounded-full px-4 text-sm text-foreground/80 hover:bg-muted">
            <KeyRound className="h-[18px] w-[18px]" />Drive password
          </button>
          <button onClick={onLock} className="flex h-9 w-full items-center gap-4 rounded-full px-4 text-sm text-foreground/80 hover:bg-muted">
            <Lock className="h-[18px] w-[18px]" />Lock drive
          </button>
        </div>
      </aside>

      {/* ── Main panel ── */}
      <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border bg-card">
        {/* Search + layout */}
        <div className="flex items-center gap-2 px-4 pb-2 pt-3">
          <div className="relative max-w-2xl flex-1">
            <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => { if (e.key === 'Escape') { setQuery(''); setDebounced('') } }}
              placeholder="Search in Drive"
              className="h-11 w-full rounded-full bg-muted/70 pl-11 pr-10 text-sm outline-none transition-colors placeholder:text-muted-foreground focus:bg-background focus:shadow-md focus:ring-1 focus:ring-border"
            />
            {query && (
              <button onClick={() => { setQuery(''); setDebounced('') }} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1.5 hover:bg-muted" aria-label="Clear search">
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <div className="ml-auto flex rounded-full border p-0.5">
            {(['list', 'grid'] as const).map(l => (
              <button
                key={l}
                onClick={() => setLayout(l)}
                className={cn('flex h-8 w-10 items-center justify-center rounded-full', layout === l ? 'bg-primary/20 text-foreground' : 'text-muted-foreground hover:bg-muted')}
                aria-label={l === 'list' ? 'List layout' : 'Grid layout'}
                title={l === 'list' ? 'List layout' : 'Grid layout'}
              >
                {l === 'list' ? <List className="h-4 w-4" /> : <LayoutGrid className="h-4 w-4" />}
              </button>
            ))}
          </div>
        </div>

        {/* Mobile nav */}
        <div className="flex items-center gap-1 overflow-x-auto px-3 pb-1 md:hidden">
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button size="sm" className="rounded-full" disabled={!canUpload}><Plus className="mr-1 h-4 w-4" />New</Button></DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">{newMenuItems('dropdown')}</DropdownMenuContent>
          </DropdownMenu>
          {NAV.map(n => (
            <button key={n.id} onClick={() => goNav(n.id)} className={cn('shrink-0 rounded-full px-3 py-1.5 text-xs', !searching && nav.view === n.id ? 'bg-primary/20 font-semibold' : 'hover:bg-muted')}>
              {n.label}
            </button>
          ))}
          <button onClick={onLock} className="ml-auto shrink-0 rounded-full p-2 hover:bg-muted" aria-label="Lock drive"><Lock className="h-4 w-4" /></button>
        </div>

        {/* Title / breadcrumb */}
        <div className="flex min-h-14 items-center gap-1 px-3">
          {inFolderView ? (
            <div className="flex min-w-0 items-center">
              {[{ id: null as string | null, name: rootName }, ...(data?.path ?? [])].map((c, i, arr) => {
                const last = i === arr.length - 1
                return (
                  <Fragment key={c.id ?? 'root'}>
                    {i > 0 && <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" />}
                    {last && !canUpload ? (
                      <span className="min-w-0 truncate px-3 py-1.5 text-xl">{c.name}</span>
                    ) : last ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button className="flex min-w-0 items-center gap-1 rounded-full px-3 py-1.5 text-xl hover:bg-muted">
                            <span className="truncate">{c.name}</span><ChevronDown className="h-4 w-4 shrink-0" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className="w-56">{newMenuItems('dropdown')}</DropdownMenuContent>
                      </DropdownMenu>
                    ) : (
                      <button
                        onClick={() => setNav({ view: nav.view, folderId: c.id })}
                        {...dropProps(c.id, nav.view === 'drive')}
                        className={cn('max-w-48 truncate rounded-full px-3 py-1.5 text-xl text-muted-foreground hover:bg-muted', dropTarget === (c.id ?? '__root__') && 'ring-2 ring-primary')}
                      >
                        {c.name}
                      </button>
                    )}
                  </Fragment>
                )
              })}
            </div>
          ) : (
            <h2 className="px-3 text-xl">{title}</h2>
          )}
          {loading && <Loader2 className="ml-2 h-4 w-4 animate-spin text-muted-foreground" />}
        </div>

        {/* Selection bar / trash notice */}
        <div className="px-4 pb-2">
          {selectedItems.length > 0 ? (
            <div className="flex h-10 items-center gap-1 rounded-full bg-muted/80 px-1.5">
              <button onClick={() => setSelected(new Set())} className="rounded-full p-2 hover:bg-background/70" aria-label="Clear selection"><X className="h-4 w-4" /></button>
              <span className="mr-2 text-sm">{selectedItems.length} selected</span>
              {inTrash ? (
                <>
                  <BarButton icon={RotateCcw} label="Restore" onClick={() => actions.restore(selectedItems)} />
                  <BarButton icon={Trash2} label="Delete forever" onClick={() => actions.deleteForever(selectedItems)} />
                </>
              ) : (
                <>
                  {selectedItems.some(i => i.kind === 'FILE') && <BarButton icon={Download} label="Download" onClick={() => actions.download(selectedItems)} />}
                  {selectedItems.length === 1 && selectedItems[0].access === 'OWNER' && <BarButton icon={UserPlus} label="Share" onClick={() => actions.share(selectedItems[0])} />}
                  {selectedItems.length === 1 && <BarButton icon={Link2} label="Copy link" onClick={() => copyDriveLink(selectedItems[0])} />}
                  {selectedItems.every(i => i.access === 'OWNER') && <BarButton icon={FolderInput} label="Move" onClick={() => actions.move(selectedItems)} />}
                  {selectedItems.every(i => canEdit(i.access)) && <BarButton icon={Trash2} label="Move to trash" onClick={() => actions.trash(selectedItems)} />}
                  <BarButton icon={selectedItems.every(i => i.starred) ? StarOff : Star} label="Star" onClick={() => actions.star(selectedItems)} />
                </>
              )}
            </div>
          ) : inTrash && (data?.items.length ?? 0) > 0 ? (
            <div className="flex h-10 items-center gap-3 rounded-lg bg-muted/80 px-4 text-sm">
              <span className="flex-1 text-muted-foreground">Items in trash are deleted forever after {HR_DRIVE_TRASH_DAYS} days</span>
              <button onClick={actions.emptyTrash} className="rounded-full px-3 py-1 font-medium text-primary hover:bg-background/70">Empty trash</button>
            </div>
          ) : <div className="h-10" />}
        </div>

        {/* Content */}
        <ContextMenu>
          <ContextMenuTrigger asChild disabled={!inFolderView || !canUpload}>
            <div
              className="relative min-h-0 flex-1 overflow-y-auto px-4 pb-6"
              onClick={e => { if (e.target === e.currentTarget) setSelected(new Set()) }}
              {...contentDropProps}
            >
              {data && items.length === 0 && !loading ? (
                <EmptyState view={inFolderView ? 'drive' : viewKey} canUpload={canUpload} onUpload={() => fileInput.current?.click()} />
              ) : layout === 'grid' ? (
                <div onClick={e => { if (e.target === e.currentTarget) setSelected(new Set()) }}>
                  {folders.length > 0 && (
                    <>
                      <SectionLabel>Folders</SectionLabel>
                      <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-3" onClick={e => { if (e.target === e.currentTarget) setSelected(new Set()) }}>
                        {folders.map(f => (
                          <ItemShell key={f.id} item={f} menu={menuFor(f)} renderMenu={renderMenu}>
                            <div
                              draggable={canDrag(f)}
                              onDragStart={e => onItemDragStart(f, e)}
                              {...dropProps(f.id, canDropOn(f))}
                              onClick={e => select(f, e)}
                              onDoubleClick={() => actions.open(f)}
                              className={cn(
                                'group flex h-12 cursor-default select-none items-center gap-3 rounded-xl pl-4 pr-1 text-sm transition-colors',
                                selected.has(f.id) ? 'bg-primary/25' : 'bg-muted/60 hover:bg-muted',
                                dropTarget === f.id && 'ring-2 ring-primary',
                              )}
                            >
                              <DriveIcon item={f} />
                              <span className="flex-1 truncate font-medium">{f.name}</span>
                              <SharedMark item={f} />
                              {f.starred && <Star className="h-3.5 w-3.5 shrink-0 fill-current text-muted-foreground" />}
                              <KebabMenu item={f} menu={menuFor(f)} renderMenu={renderMenu} onOpen={() => { if (!selected.has(f.id)) setSelected(new Set([f.id])) }} />
                            </div>
                          </ItemShell>
                        ))}
                      </div>
                    </>
                  )}
                  {files.length > 0 && (
                    <>
                      <SectionLabel>Files</SectionLabel>
                      <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-3" onClick={e => { if (e.target === e.currentTarget) setSelected(new Set()) }}>
                        {files.map(f => (
                          <ItemShell key={f.id} item={f} menu={menuFor(f)} renderMenu={renderMenu}>
                            <div
                              draggable={canDrag(f)}
                              onDragStart={e => onItemDragStart(f, e)}
                              onClick={e => select(f, e)}
                              onDoubleClick={() => actions.open(f)}
                              className={cn(
                                'group flex cursor-default select-none flex-col rounded-xl px-2.5 pb-2.5 transition-colors',
                                selected.has(f.id) ? 'bg-primary/25' : 'bg-muted/60 hover:bg-muted',
                              )}
                            >
                              <div className="flex h-11 items-center gap-2.5 pl-1.5">
                                <DriveIcon item={f} className="h-4 w-4" />
                                <span className="flex-1 truncate text-sm font-medium">{f.name}</span>
                                <SharedMark item={f} />
                                <KebabMenu item={f} menu={menuFor(f)} renderMenu={renderMenu} onOpen={() => { if (!selected.has(f.id)) setSelected(new Set([f.id])) }} />
                              </div>
                              <Thumb item={f} />
                              <p className="mt-2 truncate px-1 text-xs text-muted-foreground">
                                {inTrash ? `Trashed ${driveDate(f.trashedAt)}` : `${f.ownerName ?? f.updatedByName ?? f.createdByName ?? '—'} · ${driveDate(f.updatedAt)}`}
                                {f.starred && ' · ★'}
                              </p>
                            </div>
                          </ItemShell>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <ListView
                  items={items}
                  viewKey={viewKey}
                  showLocation={!inFolderView}
                  sort={sort}
                  onSort={key => setSortPick({ view: viewKey, sort: sort.key === key ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'name' ? 'asc' : 'desc' } })}
                  renderRow={(item, cells) => (
                    <ItemShell key={item.id} item={item} menu={menuFor(item)} renderMenu={renderMenu}>
                      <div
                        draggable={canDrag(item)}
                        onDragStart={e => onItemDragStart(item, e)}
                        {...dropProps(item.id, canDropOn(item))}
                        onClick={e => select(item, e)}
                        onDoubleClick={() => actions.open(item)}
                        className={cn(
                          'group grid h-12 cursor-default select-none items-center gap-4 border-b px-3 text-sm transition-colors',
                          cells.template,
                          selected.has(item.id) ? 'bg-primary/25' : 'hover:bg-muted/70',
                          dropTarget === item.id && 'ring-2 ring-inset ring-primary',
                        )}
                      >
                        {cells.nodes}
                        <KebabMenu item={item} menu={menuFor(item)} renderMenu={renderMenu} onOpen={() => { if (!selected.has(item.id)) setSelected(new Set([item.id])) }} />
                      </div>
                    </ItemShell>
                  )}
                />
              )}

              {osDrag && (
                <div className="pointer-events-none absolute inset-0 z-10 flex items-end justify-center rounded-b-2xl border-2 border-primary bg-primary/10 pb-10">
                  <div className="flex items-center gap-3 rounded-full bg-primary px-5 py-3 text-sm text-primary-foreground shadow-lg">
                    <Upload className="h-4 w-4" />
                    {inTrash ? 'You can\'t upload into Trash'
                      : !canUpload ? (nav.view === 'shared' && nav.folderId ? 'You can only view this folder' : 'Open a folder to upload into it')
                        : <>Drop files to upload them to <b>{uploadTarget ? currentFolderName : 'My Drive'}</b></>}
                  </div>
                </div>
              )}
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent className="w-56">{newMenuItems('context')}</ContextMenuContent>
        </ContextMenu>
      </section>

      <MoveDialog
        items={moveItems}
        onClose={() => setMoveItems(null)}
        onLocked={onLocked}
        onMove={async target => { if (moveItems) await moveTo(moveItems, target); setMoveItems(null) }}
      />
      <PreviewOverlay item={preview} files={files} onClose={() => setPreview(null)} onNavigate={setPreview} />
      <ChangePasswordDialog open={changePw} onClose={() => setChangePw(false)} />
      <DriveShareDialog item={shareItem} onClose={() => setShareItem(null)} onChanged={reload} onLocked={onLocked} />
      {panel}
    </div>
  )
}

// ── Pieces ─────────────────────────────────────────────────────────────────────────

type RenderMenu = (kind: 'context' | 'dropdown', list: MenuAction[]) => React.ReactNode

function ItemShell({ item, menu, renderMenu, children }: { item: DriveItem; menu: MenuAction[]; renderMenu: RenderMenu; children: React.ReactElement }) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-60" aria-label={item.name} onClick={e => e.stopPropagation()}>
        {renderMenu('context', menu)}
      </ContextMenuContent>
    </ContextMenu>
  )
}

function KebabMenu({ item, menu, renderMenu, onOpen }: { item: DriveItem; menu: MenuAction[]; renderMenu: RenderMenu; onOpen: () => void }) {
  return (
    <DropdownMenu onOpenChange={o => { if (o) onOpen() }}>
      <DropdownMenuTrigger asChild>
        <button
          onClick={e => e.stopPropagation()}
          onDoubleClick={e => e.stopPropagation()}
          className="rounded-full p-1.5 text-muted-foreground opacity-70 hover:bg-background/70 hover:text-foreground group-hover:opacity-100"
          aria-label={`More actions for ${item.name}`}
        >
          <MoreVertical className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">{renderMenu('dropdown', menu)}</DropdownMenuContent>
    </DropdownMenu>
  )
}

function Thumb({ item }: { item: DriveItem }) {
  const [failed, setFailed] = useState(false)
  const isImage = fileCategory(item) === 'image' && !failed
  return (
    <div className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded-lg bg-background">
      {isImage ? (
        <img src={driveFileUrl(item.id)} alt="" loading="lazy" draggable={false} onError={() => setFailed(true)} className="h-full w-full object-cover" />
      ) : (
        <DriveIcon item={item} className="h-14 w-14" />
      )}
    </div>
  )
}

/** People icon on an item I own that is shared with someone. */
function SharedMark({ item }: { item: DriveItem }) {
  if (!item.shareCount) return null
  return (
    <span title={`Shared with ${item.shareCount} ${item.shareCount === 1 ? 'person' : 'people'}`} className="shrink-0 text-muted-foreground">
      <Users className="h-3.5 w-3.5" />
    </span>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <p className="mb-3 mt-4 text-sm font-medium first:mt-1">{children}</p>
}

function BarButton({ icon: Icon, label, onClick }: { icon: typeof HardDrive; label: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="rounded-full p-2 hover:bg-background/70" aria-label={label} title={label}>
      <Icon className="h-4 w-4" />
    </button>
  )
}

function ListView({ items, viewKey, showLocation, sort, onSort, renderRow }: {
  items: DriveItem[]
  viewKey: NavView | 'search'
  showLocation: boolean
  sort: Sort
  onSort: (key: SortKey) => void
  renderRow: (item: DriveItem, cells: { template: string; nodes: React.ReactNode }) => React.ReactNode
}) {
  const dateKey: SortKey = viewKey === 'trash' ? 'trashedAt' : 'updatedAt'
  const template = showLocation
    ? 'grid-cols-[minmax(0,1fr)_32px] md:grid-cols-[minmax(0,1fr)_150px_150px_120px_90px_32px]'
    : 'grid-cols-[minmax(0,1fr)_32px] md:grid-cols-[minmax(0,1fr)_170px_140px_100px_32px]'

  const head = (key: SortKey | null, text: string, cls = '') => (
    <button
      disabled={!key}
      onClick={() => key && onSort(key)}
      className={cn('flex items-center gap-1 text-left font-medium disabled:cursor-default', cls)}
    >
      {text}
      {key && sort.key === key && (sort.dir === 'asc' ? <ArrowUp className="h-3.5 w-3.5" /> : <ArrowDown className="h-3.5 w-3.5" />)}
    </button>
  )

  return (
    <div className="text-sm">
      <div className={cn('sticky top-0 z-[1] grid h-12 items-center gap-4 border-b bg-card px-3 text-muted-foreground', template)}>
        {head('name', 'Name')}
        {head(null, 'Owner', 'hidden md:flex')}
        {showLocation && head(null, 'Location', 'hidden md:flex')}
        {head(dateKey, viewKey === 'trash' ? 'Date trashed' : 'Last modified', 'hidden md:flex')}
        {head('size', 'File size', 'hidden md:flex')}
        <span />
      </div>
      {items.map(item => renderRow(item, {
        template,
        nodes: (
          <>
            <div className="flex min-w-0 items-center gap-3">
              <DriveIcon item={item} />
              <span className="truncate font-medium">{item.name}</span>
              <SharedMark item={item} />
              {item.starred && <Star className="h-3.5 w-3.5 shrink-0 fill-current text-muted-foreground" />}
            </div>
            <span className="hidden truncate text-muted-foreground md:block">{item.access === 'OWNER' ? 'me' : item.ownerName ?? '—'}</span>
            {showLocation && (
              <span className="hidden items-center gap-1.5 truncate text-muted-foreground md:flex">
                {item.parentId ? <DriveIcon item={{ kind: 'FOLDER', name: '', mimeType: null, color: null }} className="h-4 w-4" /> : <HardDrive className="h-4 w-4 shrink-0" />}
                <span className="truncate">{item.locationName ?? (item.access === 'OWNER' ? 'My Drive' : 'Shared with me')}</span>
              </span>
            )}
            <span className="hidden truncate text-muted-foreground md:block">
              {driveDate(viewKey === 'trash' ? item.trashedAt : item.updatedAt)}
              {viewKey !== 'trash' && item.updatedByName && <span className="text-xs"> · {item.updatedByName.split(' ')[0]}</span>}
            </span>
            <span className="hidden text-muted-foreground md:block">{item.kind === 'FOLDER' ? '—' : formatBytes(item.size)}</span>
          </>
        ),
      }))}
    </div>
  )
}

function EmptyState({ view, canUpload, onUpload }: { view: NavView | 'search'; canUpload: boolean; onUpload: () => void }) {
  const copy = {
    drive: canUpload
      ? { icon: FolderUp, title: 'Drop files here', text: 'or use the "New" button.' }
      : { icon: FolderUp, title: 'This folder is empty', text: 'You can view this folder, not add to it.' },
    shared: { icon: Users, title: 'Nothing shared with you yet', text: 'Files and folders other people share with you show up here.' },
    recent: { icon: Clock, title: 'No recent files', text: 'Files you upload or change show up here.' },
    starred: { icon: Star, title: 'No starred files', text: 'Add stars to things you want to find easily later.' },
    trash: { icon: Trash2, title: 'Trash is empty', text: `Items moved to the trash are deleted forever after ${HR_DRIVE_TRASH_DAYS} days.` },
    search: { icon: Search, title: 'No results', text: 'Try another name.' },
  }[view]
  return (
    <div className="flex h-full min-h-72 flex-col items-center justify-center text-center">
      <div className="mb-5 flex h-28 w-28 items-center justify-center rounded-full bg-muted/70">
        <copy.icon className="h-12 w-12 text-muted-foreground/60" strokeWidth={1.25} />
      </div>
      <p className="text-lg font-medium">{copy.title}</p>
      <p className="mt-1 text-sm text-muted-foreground">{copy.text}</p>
      {view === 'drive' && canUpload && <Button variant="outline" className="mt-5 rounded-full" onClick={onUpload}><Upload className="mr-2 h-4 w-4" />Upload files</Button>}
    </div>
  )
}
