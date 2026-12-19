'use client'

import { useDetailHistory } from '@/components/marketing/shared/DetailPage'
import ContactProfile from '@/components/contacts/ContactProfile'
import { useState, useEffect, useCallback } from 'react'
import { useSession } from 'next-auth/react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button, buttonVariants } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { StatusBadge, BookingStatusBadge } from '@/components/ui/status-badge'
import { Checkbox } from '@/components/ui/checkbox'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Users, Plus, Edit, Search, Mail, Phone, Ship, ChevronRight, ChevronLeft, Trash2, X, CreditCard, Calendar, RotateCw, Download, Target } from 'lucide-react'
import GuestEditSheet from '@/components/customers/GuestEditSheet'
import FreshsalesImportModal from '@/components/shared/FreshsalesImportModal'
import { formatDate, formatDateRange, formatMoney } from '@/lib/format'

/* ─── Types ─────────────────────────────────────────────────────────────── */
interface Guest {
  id: string
  name: string
  firstName?: string
  lastName?: string
  gender?: string
  email?: string
  phone?: string
  passport?: string
  dateOfBirth?: string
  isChild?: boolean
  address?: string
  nationality?: string
  dietaryRequirements?: string
  allergies?: string
  equipmentSizes?: string
  operationalNotes?: string
  totalBookings: number
  totalSpent: number
  createdAt: string
  isSubscribed: boolean | null
  ownerId?: string | null
  owner?: { id: string; name: string } | null
}

/* ─── Main Component ─────────────────────────────────────────────────────── */
export default function Guests({ deepLinkId, onDeepLinkHandled, onOpenBooking, onOpenWhatsapp, onOpenMetaChat, onOpenEmail, onOpenLeadMagnet, onOpenDeal }: {
  // Opens this guest's Contact profile straight away (Sales Pipeline / Leads "Guest profile" link).
  deepLinkId?: string | null
  onDeepLinkHandled?: () => void
  onOpenBooking?: (bookingId: string) => void
  /** A deal's page on Sales Pipeline (from the contact profile's Deals) */
  onOpenDeal?: (dealId: string) => void
  // Contact profile hand-offs (chats / lead magnet), same as on Leads
  onOpenWhatsapp?: (conversationId: string) => void
  onOpenMetaChat?: (conversationId: string) => void
  onOpenEmail?: (conversationId: string) => void
  onOpenLeadMagnet?: (sendId: string) => void
} = {}) {
  const { data: session } = useSession()
  const isAdmin = (session?.user as { role?: string })?.role === 'ADMIN'
  const role = (session?.user as { role?: string })?.role ?? ''
  const canExportGoogleAds = ['ADMIN', 'MARKETING', 'SUPER_ADMIN'].includes(role)
  const [exportingGoogleAds, setExportingGoogleAds] = useState(false)

  const [guests, setGuests] = useState<Guest[]>([])
  const [totalGuests, setTotalGuests] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [sheetOpen, setSheetOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [sheetGuestId, setSheetGuestId] = useState<string | null>(null)
  // Contact profile (src/components/contacts/ContactProfile.tsx) of this guest, shown instead of the list.
  // In browser history, so the phone / browser Back button returns to the list.
  const [profileGuestId, setProfileGuestId, closeProfile] = useDetailHistory('contactGuest')

  // single delete
  const [deleteTarget, setDeleteTarget] = useState<Guest | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')

  // bulk delete
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false)
  const [bulkDeleting, setBulkDeleting] = useState(false)
  const [bulkErrors, setBulkErrors] = useState<string[]>([])

  const PAGE_SIZE = 20

  const fetchGuests = useCallback(async (p = 1) => {
    setLoading(true)
    try {
      const params = new URLSearchParams({ page: String(p), limit: String(PAGE_SIZE) })
      if (search) params.set('search', search)
      const res = await fetch(`/api/customers?${params}`)
      if (res.ok) {
        setGuests(await res.json())
        setTotalGuests(Number(res.headers.get('X-Total-Count')) || 0)
      }
    } finally {
      setLoading(false)
    }
  }, [search])

  useEffect(() => { setPage(1); fetchGuests(1) }, [fetchGuests])

  const totalPages = Math.max(1, Math.ceil(totalGuests / PAGE_SIZE))
  const goToPage = (p: number) => { setPage(p); fetchGuests(p) }

  // clear selection when list changes
  useEffect(() => { setSelectedIds(new Set()) }, [guests])

  const openDetail = (g: Guest) => setProfileGuestId(g.id)

  useEffect(() => {
    if (!deepLinkId) return
    setProfileGuestId(deepLinkId)
    onDeepLinkHandled?.()
  }, [deepLinkId, onDeepLinkHandled, setProfileGuestId])

  const openEdit = (g: Guest, e: React.MouseEvent) => {
    e.stopPropagation()
    setSheetGuestId(g.id)
    setSheetOpen(true)
  }

  /* ── checkbox helpers ── */
  const allSelected  = guests.length > 0 && selectedIds.size === guests.length
  const someSelected = selectedIds.size > 0 && selectedIds.size < guests.length

  const toggleAll = () => {
    if (allSelected) setSelectedIds(new Set())
    else setSelectedIds(new Set(guests.map(g => g.id)))
  }

  const toggleOne = (id: string, e: React.MouseEvent) => {
    e.stopPropagation()
    setSelectedIds(prev => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  /* ── single delete ── */
  const confirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    setDeleteError('')
    try {
      const res = await fetch(`/api/customers/${deleteTarget.id}`, { method: 'DELETE' })
      if (!res.ok) { const d = await res.json(); setDeleteError(d.error ?? 'Failed to delete'); return }
      setDeleteTarget(null)
      fetchGuests()
    } finally {
      setDeleting(false)
    }
  }

  /* ── bulk delete ── */
  const confirmBulkDelete = async () => {
    setBulkDeleting(true)
    setBulkErrors([])
    const errors: string[] = []
    for (const id of selectedIds) {
      const res = await fetch(`/api/customers/${id}`, { method: 'DELETE' })
      if (!res.ok) {
        const d = await res.json()
        const g = guests.find(x => x.id === id)
        errors.push(`${g?.name ?? id}: ${d.error ?? 'Failed'}`)
      }
    }
    setBulkDeleting(false)
    if (errors.length > 0) {
      setBulkErrors(errors)
    } else {
      setBulkDeleteOpen(false)
      setSelectedIds(new Set())
      fetchGuests()
    }
  }

  /* ── Google Ads guest export ── */
  // Guests who clicked a Google Ads ad (have a gclid on their own inquiry) —
  // see api/customers/google-ads-export. Guest-only, no Lead lookup.
  const handleExportGoogleAds = async () => {
    setExportingGoogleAds(true)
    try {
      const res = await fetch('/api/customers/google-ads-export')
      if (!res.ok) return
      const blob = await res.blob()
      const url  = URL.createObjectURL(blob)
      const a    = document.createElement('a')
      a.href     = url
      a.download = `guests-google-ads-${new Date().toISOString().split('T')[0]}.csv`
      a.click()
      URL.revokeObjectURL(url)
    } finally { setExportingGoogleAds(false) }
  }

  return (
    <div className="space-y-6">
      {!profileGuestId && <>
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-2xl font-bold tracking-tight">Guest Management</h3>
            <Button type="button" variant="ghost" size="icon" onClick={() => fetchGuests()} title="Refresh" aria-label="Refresh" className="size-8 text-muted-foreground hover:text-foreground">
              <RotateCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </Button>
          </div>
          <p className="text-muted-foreground">Manage guest profiles and view trip history</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canExportGoogleAds && (
            <Button variant="outline" loading={exportingGoogleAds} onClick={handleExportGoogleAds} title="Guests who clicked a Google Ads ad (have a Google Click ID)">
              {!exportingGoogleAds && <Download className="h-4 w-4" />}
              Google Ads CSV
            </Button>
          )}
          <Button variant="outline" onClick={() => setImportOpen(true)}>
            <Download className="h-4 w-4" /> Import from Freshsales
          </Button>
          <Button onClick={() => { setSheetGuestId(null); setSheetOpen(true) }}>
            <Plus className="h-4 w-4" /> Add Guest
          </Button>
        </div>
      </div>

      {/* Table card */}
      <Card>
        <CardHeader>
          <CardTitle>All Guests</CardTitle>
          <CardDescription>{totalGuests} guest(s) registered</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap items-center gap-2 mb-4">
            <div className="flex w-full sm:w-auto sm:flex-1 min-w-0 items-center gap-2">
              <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
              <Input
                placeholder="Search by name, email, phone, passport…"
                aria-label="Search guests"
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="max-w-sm"
              />
              {search && (
                <Button type="button" variant="ghost" size="icon" onClick={() => setSearch('')} aria-label="Clear search" className="size-8 shrink-0 text-muted-foreground">
                  <X className="h-4 w-4" />
                </Button>
              )}
            </div>

            {/* Bulk action bar */}
            {isAdmin && selectedIds.size > 0 && (
              <div className="ml-auto flex items-center gap-2">
                <span className="text-sm text-muted-foreground">{selectedIds.size} selected</span>
                <Button
                  variant="destructive" size="sm"
                  onClick={() => { setBulkErrors([]); setBulkDeleteOpen(true) }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete {selectedIds.size}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setSelectedIds(new Set())}>
                  <X className="h-3.5 w-3.5" /> Clear
                </Button>
              </div>
            )}
          </div>
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  {isAdmin && (
                    <TableHead className="w-10">
                      <Checkbox
                        checked={allSelected}
                        ref={el => { if (el) (el as HTMLButtonElement).dataset.indeterminate = someSelected ? 'true' : 'false' }}
                        onCheckedChange={toggleAll}
                        aria-label="Select all"
                        className={someSelected ? 'opacity-70' : ''}
                      />
                    </TableHead>
                  )}
                  <TableHead>Name</TableHead>
                  <TableHead>Contact</TableHead>
                  <TableHead>Subscribed</TableHead>
                  <TableHead>Passport</TableHead>
                  <TableHead>Date of Birth</TableHead>
                  <TableHead>Trips</TableHead>
                  <TableHead>Sales Owner</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  [...Array(6)].map((_, i) => (
                    <TableRow key={i}>
                      {isAdmin && <TableCell><Skeleton className="h-4 w-4 rounded" /></TableCell>}
                      <TableCell>
                        <div className="flex items-center gap-3">
                          <Skeleton className="h-9 w-9 rounded-full shrink-0" />
                          <div className="space-y-1.5">
                            <Skeleton className="h-3.5 w-28" />
                            <Skeleton className="h-3 w-16" />
                          </div>
                        </div>
                      </TableCell>
                      <TableCell><div className="space-y-1.5"><Skeleton className="h-3 w-36" /><Skeleton className="h-3 w-24" /></div></TableCell>
                      <TableCell><Skeleton className="h-3 w-16" /></TableCell>
                      <TableCell><Skeleton className="h-3 w-24" /></TableCell>
                      <TableCell><Skeleton className="h-3 w-20" /></TableCell>
                      <TableCell><Skeleton className="h-3 w-8" /></TableCell>
                      <TableCell><Skeleton className="h-3 w-16" /></TableCell>
                      <TableCell><div className="flex justify-end gap-1"><Skeleton className="h-8 w-8 rounded-md" /><Skeleton className="h-8 w-8 rounded-md" /></div></TableCell>
                    </TableRow>
                  ))
                ) : guests.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={isAdmin ? 9 : 8} className="py-12 text-center text-muted-foreground">No guests found</TableCell>
                  </TableRow>
                ) : guests.map(g => (
                  <TableRow
                    key={g.id}
                    className={`cursor-pointer hover:bg-muted/50 ${selectedIds.has(g.id) ? 'bg-muted/40' : ''}`}
                    onClick={() => openDetail(g)}
                  >
                    {isAdmin && (
                      <TableCell onClick={e => toggleOne(g.id, e)}>
                        <Checkbox
                          checked={selectedIds.has(g.id)}
                          onCheckedChange={() => {}}
                          aria-label={`Select ${g.name}`}
                        />
                      </TableCell>
                    )}
                    <TableCell>
                      <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/10 shrink-0">
                          <Users className="h-4 w-4" />
                        </div>
                        <div>
                          <div className="flex items-center gap-1.5">
                            <p className="font-medium text-sm">{g.name}</p>
                            {g.isChild && <span className="text-[9px] font-semibold bg-info/15 text-info px-1.5 py-0.5 rounded-full">Child</span>}
                          </div>
                          {g.gender && <p className="text-xs text-muted-foreground">{g.gender}</p>}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="space-y-0.5">
                        {g.email && <div className="flex items-center gap-1 text-xs"><Mail className="h-3 w-3 text-muted-foreground" />{g.email}</div>}
                        {g.phone && <div className="flex items-center gap-1 text-xs"><Phone className="h-3 w-3 text-muted-foreground" />{g.phone}</div>}
                      </div>
                    </TableCell>
                    <TableCell>
                      {g.isSubscribed === null ? (
                        <span className="text-muted-foreground text-xs">—</span>
                      ) : g.isSubscribed ? (
                        <StatusBadge tone="success">Subscribed</StatusBadge>
                      ) : (
                        <StatusBadge tone="neutral">Unsubscribed</StatusBadge>
                      )}
                    </TableCell>
                    <TableCell>
                      {g.passport ? <div className="flex items-center gap-1 text-xs"><CreditCard className="h-3 w-3 text-muted-foreground" />{g.passport}</div> : <span className="text-muted-foreground text-xs">—</span>}
                    </TableCell>
                    <TableCell className="text-sm">{g.dateOfBirth ? formatDate(g.dateOfBirth) : <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1.5">
                        <Ship className="h-3.5 w-3.5 text-muted-foreground" />
                        <span className="text-sm font-medium">{g.totalBookings}</span>
                      </div>
                    </TableCell>
                    <TableCell>
                      {g.owner ? <span className="text-xs whitespace-nowrap">{g.owner.name}</span> : <span className="text-muted-foreground text-xs">—</span>}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button variant="ghost" size="icon" onClick={e => openEdit(g, e)} aria-label="Edit guest"><Edit className="h-4 w-4" /></Button>
                        {isAdmin && (
                          <Button
                            variant="ghost" size="icon"
                            className="text-destructive hover:text-destructive hover:bg-destructive/10"
                            aria-label="Delete guest"
                            onClick={e => { e.stopPropagation(); setDeleteError(''); setDeleteTarget(g) }}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                        <Button variant="ghost" size="icon" onClick={e => { e.stopPropagation(); openDetail(g) }} aria-label="View guest details"><ChevronRight className="h-4 w-4" /></Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm pt-4">
              <p className="text-muted-foreground text-xs">Page {page} of {totalPages} · {totalGuests} guest(s)</p>
              <div className="flex flex-wrap items-center gap-1">
                <Button variant="outline" size="icon" className="size-8" disabled={page <= 1} onClick={() => goToPage(1)} aria-label="First page">
                  <ChevronLeft className="h-3 w-3" /><ChevronLeft className="h-3 w-3 -ml-2" />
                </Button>
                <Button variant="outline" size="icon" className="size-8" disabled={page <= 1} onClick={() => goToPage(page - 1)} aria-label="Previous page">
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                {Array.from({ length: totalPages }, (_, i) => i + 1)
                  .filter(p => p === 1 || p === totalPages || Math.abs(p - page) <= 1)
                  .reduce<(number | '...')[]>((acc, p, i, arr) => {
                    if (i > 0 && (p as number) - (arr[i - 1] as number) > 1) acc.push('...')
                    acc.push(p)
                    return acc
                  }, [])
                  .map((p, i) =>
                    p === '...' ? (
                      <span key={`ellipsis-${i}`} className="px-1 text-muted-foreground text-xs">…</span>
                    ) : (
                      <Button
                        key={p}
                        variant={page === p ? 'default' : 'outline'}
                        size="icon" className="size-8 text-xs"
                        aria-label={`Page ${p}`}
                        aria-current={page === p ? 'page' : undefined}
                        onClick={() => goToPage(p as number)}
                      >
                        {p}
                      </Button>
                    )
                  )}
                <Button variant="outline" size="icon" className="size-8" disabled={page >= totalPages} onClick={() => goToPage(page + 1)} aria-label="Next page">
                  <ChevronRight className="h-4 w-4" />
                </Button>
                <Button variant="outline" size="icon" className="size-8" disabled={page >= totalPages} onClick={() => goToPage(totalPages)} aria-label="Last page">
                  <ChevronRight className="h-3 w-3" /><ChevronRight className="h-3 w-3 -ml-2" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      </>}

      {/* ── Add / Edit Guest Sheet ─────────────────────────────────────────── */}
      <GuestEditSheet
        open={sheetOpen}
        guestId={sheetGuestId}
        onClose={() => { setSheetOpen(false); setSheetGuestId(null) }}
        onSaved={() => fetchGuests()}
      />

      <FreshsalesImportModal open={importOpen} onOpenChange={setImportOpen} onImported={() => fetchGuests()} />

      {/* ── Contact profile: guest + lead(s) + marketing in one page ─────────── */}
      {profileGuestId && (
        <ContactProfile
          customerId={profileGuestId}
          backLabel="Guests"
          onBack={closeProfile}
          onChanged={() => fetchGuests(page)}
          onOpenWhatsapp={onOpenWhatsapp}
          onOpenMetaChat={onOpenMetaChat}
          onOpenEmail={onOpenEmail}
          onOpenLeadMagnet={onOpenLeadMagnet}
          onOpenBooking={onOpenBooking}
          onOpenDeal={onOpenDeal}
        />
      )}

      {/* ── Single Delete Confirmation ────────────────────────────────────── */}
      <AlertDialog open={!!deleteTarget} onOpenChange={open => { if (!open) { setDeleteTarget(null); setDeleteError('') } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Guest</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete <strong>{deleteTarget?.name}</strong>? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && (
            <p className="text-xs text-destructive bg-destructive/8 border border-destructive/20 rounded-lg px-3 py-2">{deleteError}</p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              disabled={deleting}
              onClick={e => { e.preventDefault(); confirmDelete() }}
            >
              {deleting ? 'Deleting…' : 'Delete Guest'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Bulk Delete Confirmation ──────────────────────────────────────── */}
      <AlertDialog open={bulkDeleteOpen} onOpenChange={open => { if (!open) { setBulkDeleteOpen(false); setBulkErrors([]) } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {selectedIds.size} Guest{selectedIds.size > 1 ? 's' : ''}</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete {selectedIds.size} selected guest{selectedIds.size > 1 ? 's' : ''}? This action cannot be undone.
              Guests that have existing bookings will be skipped.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {bulkErrors.length > 0 && (
            <div className="text-xs text-destructive bg-destructive/8 border border-destructive/20 rounded-lg px-3 py-2 space-y-0.5">
              <p className="font-semibold mb-1">Some guests could not be deleted:</p>
              {bulkErrors.map((e, i) => <p key={i}>• {e}</p>)}
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={bulkDeleting} onClick={() => { if (bulkErrors.length > 0) { setBulkDeleteOpen(false); setBulkErrors([]); setSelectedIds(new Set()); fetchGuests() } }}>
              {bulkErrors.length > 0 ? 'Close' : 'Cancel'}
            </AlertDialogCancel>
            {bulkErrors.length === 0 && (
              <AlertDialogAction
                className={buttonVariants({ variant: 'destructive' })}
                disabled={bulkDeleting}
                onClick={e => { e.preventDefault(); confirmBulkDelete() }}
              >
                {bulkDeleting ? 'Deleting…' : `Delete ${selectedIds.size}`}
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
