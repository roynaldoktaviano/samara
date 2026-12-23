'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Link2, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Textarea } from '@/components/ui/textarea'
import {
  SHARE_ROLES, driveItemPath, type DriveItem, type DrivePerson, type DriveShareRole, type DriveSharesResponse,
} from '@/lib/hr-drive'
import { cn } from '@/lib/utils'
import { DriveIcon, DriveLockedError, driveFetch, errorText } from './drive-ui'

// Drive › Share (Google-Drive style): add ERP users as Viewer / Editor, change or remove access,
// copy the link. Adding someone sends them a bell + push + email with the link
// (src/lib/drive-share-notify.ts). Only the owner changes anything; others see who has access.

export async function copyDriveLink(item: Pick<DriveItem, 'id'>) {
  const url = `${window.location.origin}${driveItemPath(item.id)}`
  try {
    await navigator.clipboard.writeText(url)
    toast.success('Link copied', { description: 'Only people with access can open it.' })
  } catch {
    toast.error('Could not copy the link', { description: url })
  }
}

export default function DriveShareDialog({ item, onClose, onChanged, onLocked }: {
  item: DriveItem | null
  onClose: () => void
  onChanged: () => void
  onLocked: () => void
}) {
  return (
    <Dialog open={!!item} onOpenChange={o => !o && onClose()}>
      <DialogContent className="max-w-lg gap-0 p-0">
        {item && <ShareBody item={item} onClose={onClose} onChanged={onChanged} onLocked={onLocked} />}
      </DialogContent>
    </Dialog>
  )
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('') || '?'
}

function Avatar({ name }: { name: string }) {
  return (
    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/20 text-xs font-semibold text-foreground">
      {initials(name)}
    </span>
  )
}

function ShareBody({ item, onClose, onChanged, onLocked }: {
  item: DriveItem
  onClose: () => void
  onChanged: () => void
  onLocked: () => void
}) {
  const [info, setInfo] = useState<DriveSharesResponse | null>(null)
  const [people, setPeople] = useState<DrivePerson[] | null>(null)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<DrivePerson[]>([])
  const [role, setRole] = useState<DriveShareRole>('VIEWER')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  const call = useCallback(async (url: string, init?: RequestInit) => {
    const res = await driveFetch(url, init, onLocked)
    if (!res.ok) throw new Error(await errorText(res))
    return res
  }, [onLocked])

  const loadInfo = useCallback(async () => {
    try {
      setInfo(await (await call(`/api/hr/drive/items/${item.id}/shares`)).json())
    } catch (e) {
      if (!(e instanceof DriveLockedError)) toast.error((e as Error).message)
    }
  }, [call, item.id])

  useEffect(() => {
    let cancelled = false
    call(`/api/hr/drive/items/${item.id}/shares`)
      .then(r => r.json())
      .then(body => { if (!cancelled) setInfo(body) })
      .catch(e => { if (!(e instanceof DriveLockedError)) toast.error((e as Error).message) })
    return () => { cancelled = true }
  }, [call, item.id])
  useEffect(() => {
    if (!info?.canManage || people) return
    call('/api/hr/drive/people').then(r => r.json()).then(setPeople).catch(() => setPeople([]))
  }, [call, info?.canManage, people])

  const hasAccess = useMemo(() => new Set([
    ...(info?.owner ? [info.owner.id] : []),
    ...(info?.shares ?? []).map(s => s.id),
  ]), [info])

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q || !people) return []
    return people
      .filter(p => !picked.some(x => x.id === p.id) && (p.name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q)))
      .slice(0, 8)
  }, [people, picked, query])

  function pick(p: DrivePerson) {
    setPicked(list => [...list, p])
    setQuery('')
    setActive(0)
    inputRef.current?.focus()
  }

  async function send() {
    if (!picked.length) return
    setBusy(true)
    try {
      await call(`/api/hr/drive/items/${item.id}/shares`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userIds: picked.map(p => p.id), role, message }),
      })
      toast.success(`Shared with ${picked.length === 1 ? picked[0].name : `${picked.length} people`}`, {
        description: 'They get a notification and an email with the link.',
      })
      setPicked([]); setMessage('')
      onChanged()
      await loadInfo()
    } catch (e) {
      if (!(e instanceof DriveLockedError)) toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function changeRole(userId: string, next: DriveShareRole | 'REMOVE') {
    try {
      if (next === 'REMOVE') {
        await call(`/api/hr/drive/items/${item.id}/shares?userId=${encodeURIComponent(userId)}`, { method: 'DELETE' })
      } else {
        await call(`/api/hr/drive/items/${item.id}/shares`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId, role: next }),
        })
      }
      onChanged()
      await loadInfo()
    } catch (e) {
      if (!(e instanceof DriveLockedError)) toast.error((e as Error).message)
    }
  }

  const roleLabel = (r: DriveShareRole) => SHARE_ROLES.find(x => x.id === r)!.label

  return (
    <>
      <DialogHeader className="px-6 pb-4 pt-6">
        <DialogTitle className="flex min-w-0 items-center gap-2 pr-6">
          <DriveIcon item={item} />
          <span className="truncate">Share &ldquo;{item.name}&rdquo;</span>
        </DialogTitle>
        <DialogDescription className="sr-only">Share with people in Samara ERP</DialogDescription>
      </DialogHeader>

      {info?.canManage && (
        <div className="space-y-3 px-6">
          <div className="flex items-start gap-2">
            <div className="relative min-w-0 flex-1">
              <div
                className="flex min-h-11 flex-wrap items-center gap-1.5 rounded-lg border bg-background px-2 py-1.5 focus-within:ring-2 focus-within:ring-ring"
                onClick={() => inputRef.current?.focus()}
              >
                {picked.map(p => (
                  <span key={p.id} className="flex items-center gap-1 rounded-full bg-muted py-0.5 pl-2.5 pr-1 text-xs">
                    {p.name}
                    <button onClick={() => setPicked(list => list.filter(x => x.id !== p.id))} className="rounded-full p-0.5 hover:bg-background" aria-label={`Remove ${p.name}`}>
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
                <input
                  ref={inputRef}
                  autoFocus
                  value={query}
                  onChange={e => { setQuery(e.target.value); setActive(0); setListOpen(true) }}
                  onFocus={() => setListOpen(true)}
                  onBlur={() => setTimeout(() => setListOpen(false), 150)}
                  onKeyDown={e => {
                    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(a + 1, matches.length - 1)) }
                    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(a - 1, 0)) }
                    else if (e.key === 'Enter' && matches[active]) { e.preventDefault(); pick(matches[active]) }
                    else if (e.key === 'Backspace' && !query && picked.length) setPicked(list => list.slice(0, -1))
                  }}
                  placeholder={picked.length ? '' : 'Add people by name or email'}
                  className="h-7 min-w-32 flex-1 bg-transparent px-1 text-sm outline-none placeholder:text-muted-foreground"
                />
              </div>
              {listOpen && matches.length > 0 && (
                <div className="absolute inset-x-0 top-full z-20 mt-1 max-h-64 overflow-y-auto rounded-lg border bg-popover py-1 shadow-lg">
                  {matches.map((p, i) => (
                    <button
                      key={p.id}
                      onMouseDown={e => { e.preventDefault(); pick(p) }}
                      onMouseEnter={() => setActive(i)}
                      className={cn('flex w-full items-center gap-3 px-3 py-2 text-left', i === active && 'bg-muted')}
                    >
                      <Avatar name={p.name} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm">{p.name}</span>
                        <span className="block truncate text-xs text-muted-foreground">{p.email}</span>
                      </span>
                      {hasAccess.has(p.id) && <span className="text-xs text-muted-foreground">Has access</span>}
                    </button>
                  ))}
                </div>
              )}
              {listOpen && query.trim() && people && matches.length === 0 && (
                <div className="absolute inset-x-0 top-full z-20 mt-1 rounded-lg border bg-popover px-3 py-3 text-sm text-muted-foreground shadow-lg">
                  No ERP user matches &ldquo;{query.trim()}&rdquo;
                </div>
              )}
            </div>
            {picked.length > 0 && <RolePicker value={role} onChange={setRole} />}
          </div>

          {picked.length > 0 && (
            <>
              <Textarea
                value={message}
                onChange={e => setMessage(e.target.value)}
                placeholder="Message (optional)"
                rows={3}
                maxLength={500}
              />
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => { setPicked([]); setMessage('') }}>Cancel</Button>
                <Button onClick={send} disabled={busy}>
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Send
                </Button>
              </div>
            </>
          )}
        </div>
      )}

      {picked.length === 0 && (
        <div className="px-6 pb-2 pt-5">
          <p className="mb-2 text-sm font-medium">People with access</p>
          {!info ? (
            <div className="flex h-24 items-center justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : (
            <div className="-mx-2 max-h-72 overflow-y-auto">
              {info.owner && (
                <PersonRow name={info.owner.name} email={info.owner.email}>
                  <span className="text-sm text-muted-foreground">Owner</span>
                </PersonRow>
              )}
              {info.shares.map(s => (
                <PersonRow key={s.id} name={s.name} email={s.email}>
                  {info.canManage ? (
                    <RolePicker value={s.role} onChange={r => changeRole(s.id, r)} onRemove={() => changeRole(s.id, 'REMOVE')} compact />
                  ) : (
                    <span className="text-sm text-muted-foreground">{roleLabel(s.role)}</span>
                  )}
                </PersonRow>
              ))}
              {info.inherited.map(s => (
                <PersonRow key={`in-${s.id}`} name={s.name} email={s.email}>
                  <span className="text-right text-xs text-muted-foreground">
                    {roleLabel(s.role)}<br />from &ldquo;{s.fromName}&rdquo;
                  </span>
                </PersonRow>
              ))}
              {info.shares.length === 0 && info.inherited.length === 0 && (
                <p className="px-2 py-2 text-sm text-muted-foreground">Not shared with anyone yet.</p>
              )}
            </div>
          )}
          {info && !info.canManage && (
            <p className="mt-2 text-xs text-muted-foreground">Only the owner can change who has access.</p>
          )}
        </div>
      )}

      <div className="mt-3 flex items-center justify-between gap-2 border-t px-6 py-4">
        <Button variant="outline" className="rounded-full" onClick={() => copyDriveLink(item)}>
          <Link2 className="mr-2 h-4 w-4" />Copy link
        </Button>
        <Button onClick={onClose}>Done</Button>
      </div>
    </>
  )
}

function PersonRow({ name, email, children }: { name: string; email: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-muted/50">
      <Avatar name={name} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">{name}</p>
        <p className="truncate text-xs text-muted-foreground">{email}</p>
      </div>
      {children}
    </div>
  )
}

function RolePicker({ value, onChange, onRemove, compact = false }: {
  value: DriveShareRole
  onChange: (role: DriveShareRole) => void
  onRemove?: () => void
  compact?: boolean
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button className={cn(
          'flex shrink-0 items-center gap-1 rounded-md text-sm hover:bg-muted',
          compact ? 'px-2 py-1 text-muted-foreground' : 'h-11 border px-3',
        )}>
          {SHARE_ROLES.find(r => r.id === value)!.label}<ChevronDown className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        {SHARE_ROLES.map(r => (
          <DropdownMenuItem key={r.id} onSelect={() => { if (r.id !== value) onChange(r.id) }} className="items-start">
            <Check className={cn('mr-2 mt-0.5 h-4 w-4', r.id !== value && 'invisible')} />
            <span>
              <span className="block">{r.label}</span>
              <span className="block text-xs text-muted-foreground">{r.hint}</span>
            </span>
          </DropdownMenuItem>
        ))}
        {onRemove && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={onRemove}>
              <X className="mr-2 h-4 w-4" />Remove access
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
