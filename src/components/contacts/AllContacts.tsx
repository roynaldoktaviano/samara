'use client'

import { useCallback, useEffect, useState } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ChevronLeft, ChevronRight, Mail, Phone, RotateCw, Search, X } from 'lucide-react'
import { useDetailHistory } from '@/components/marketing/shared/DetailPage'
import ContactProfile from '@/components/contacts/ContactProfile'
import { nameInitials } from '@/components/leads/lead-ui'
import { CONTACT_TAGS, CONTACT_TAG_CLASS, CONTACT_TAG_LABEL, type ContactTag } from '@/lib/contact-tags'
import { LEAD_STAGE_COLOR, LEAD_STAGE_LABEL, type LeadStage } from '@/lib/lead-pipeline'
import { formatDate } from '@/lib/format'
import { ContactTagPills } from './ContactTagPills'

type ContactRow = {
  key: string
  customerId: string | null
  leadId: string | null
  subscriberId: string | null
  /** commenter: a Facebook / Instagram commenter with no lead / guest — opens Contacts › Comments */
  open: { customerId?: string | null; leadId?: string; subscriberId?: string; commenter?: string }
  name: string
  email: string | null
  phone: string | null
  tags: ContactTag[]
  owner: { id: string; name: string | null } | null
  stage: string | null
  leadCount: number
  /** Duplicate records of this person folded into the row */
  records: number
  trips: number
  sortAt: string
}
type ContactsResponse = { rows: ContactRow[]; total: number; all: number; counts: Record<ContactTag, number> }

const PAGE_SIZE = 50

// The profile anchor kept in browser history: "c:<customerId>" | "l:<leadId>" | "s:<subscriberId>"
const anchorOf = (o: ContactRow['open']) =>
  o.customerId ? `c:${o.customerId}` : o.leadId ? `l:${o.leadId}` : o.subscriberId ? `s:${o.subscriberId}` : null

/**
 * Contacts › All contacts — everyone the business knows, one row per person (GET /api/contacts):
 * leads, guests, lead-magnet downloaders and newsletter subscribers, tagged with all that apply.
 * A row opens the Contact profile (ContactProfile.tsx).
 */
export default function AllContacts({ onOpenWhatsapp, onOpenMetaChat, onOpenEmail, onOpenLeadMagnet, onOpenBooking, onOpenDeal, onOpenComments }: {
  onOpenWhatsapp?: (conversationId: string) => void
  onOpenMetaChat?: (conversationId: string) => void
  onOpenEmail?: (conversationId: string) => void
  onOpenLeadMagnet?: (sendId: string) => void
  onOpenBooking?: (bookingId: string) => void
  /** A deal's page on Sales Pipeline (from the contact profile's Deals) */
  onOpenDeal?: (dealId: string) => void
  /** Contacts › Comments for one commenter (only passed to Admin / Marketing) */
  onOpenComments?: (authorName: string) => void
}) {
  const [data, setData] = useState<ContactsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [tags, setTags] = useState<ContactTag[]>([])
  const [page, setPage] = useState(1)
  const [profile, openProfile, closeProfile] = useDetailHistory('contact')

  // Typing waits a moment before searching (the list spans every lead + guest)
  useEffect(() => {
    const t = setTimeout(() => { setQuery(search.trim()); setPage(1) }, 300)
    return () => clearTimeout(t)
  }, [search])

  const fetchContacts = useCallback(async (p: number) => {
    setLoading(true)
    setError(null)
    try {
      const params = new URLSearchParams({ page: String(p), limit: String(PAGE_SIZE) })
      if (query) params.set('search', query)
      if (tags.length) params.set('tags', tags.join(','))
      const res = await fetch(`/api/contacts?${params}`)
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? 'Failed to load contacts')
      setData(await res.json())
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load contacts')
    } finally {
      setLoading(false)
    }
  }, [query, tags])

  // A new search / tag filter starts again from page 1 (the handlers reset `page`)
  useEffect(() => { fetchContacts(1) }, [fetchContacts])

  const goToPage = (p: number) => { setPage(p); fetchContacts(p) }
  const toggleTag = (t: ContactTag) => { setPage(1); setTags(prev => prev.includes(t) ? prev.filter(x => x !== t) : [...prev, t]) }

  if (profile) {
    const [kind, id] = [profile.slice(0, 1), profile.slice(2)]
    return (
      <ContactProfile
        customerId={kind === 'c' ? id : null}
        leadId={kind === 'l' ? id : null}
        subscriberId={kind === 's' ? id : null}
        backLabel="Contacts"
        onBack={closeProfile}
        onChanged={() => fetchContacts(page)}
        onOpenWhatsapp={onOpenWhatsapp}
        onOpenMetaChat={onOpenMetaChat}
        onOpenEmail={onOpenEmail}
        onOpenLeadMagnet={onOpenLeadMagnet}
        onOpenBooking={onOpenBooking}
        onOpenDeal={onOpenDeal}
      />
    )
  }

  const rows = data?.rows ?? []
  const total = data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center gap-2">
          <h3 className="text-2xl font-bold tracking-tight">Contacts</h3>
          <Button type="button" variant="ghost" size="icon" onClick={() => fetchContacts(page)} title="Refresh" aria-label="Refresh" className="size-8 text-muted-foreground hover:text-foreground">
            <RotateCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
        <p className="text-muted-foreground max-sm:text-sm">Everyone in one list: leads, guests, lead magnet downloads, subscribers and Facebook / Instagram commenters</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>All contacts</CardTitle>
          <CardDescription>
            {data ? (tags.length || query ? `${total.toLocaleString()} of ${data.all.toLocaleString()} contact(s)` : `${data.all.toLocaleString()} contact(s)`) : 'Loading…'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex w-full items-center gap-2">
            <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
            <Input
              placeholder="Search by name, email, phone…"
              aria-label="Search contacts"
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

          {/* Tag filter: several picked = contacts carrying all of them */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground mr-1">Tags</span>
            {CONTACT_TAGS.map(t => {
              const on = tags.includes(t)
              return (
                <button
                  key={t}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleTag(t)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                    on ? `${CONTACT_TAG_CLASS[t]} border-transparent ring-1 ring-current/30` : 'text-muted-foreground hover:text-foreground hover:bg-muted'
                  }`}
                >
                  {CONTACT_TAG_LABEL[t]}
                  {data && <span className="tabular-nums opacity-70">{(data.counts[t] ?? 0).toLocaleString()}</span>}
                </button>
              )
            })}
            {tags.length > 0 && (
              <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => { setPage(1); setTags([]) }}>
                <X className="h-3 w-3" /> Clear
              </Button>
            )}
          </div>

          {error && <p className="text-sm text-destructive">{error}</p>}

          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Contact</TableHead>
                  <TableHead>Tags</TableHead>
                  <TableHead>Owner</TableHead>
                  <TableHead>Stage</TableHead>
                  <TableHead className="text-right">Trips</TableHead>
                  <TableHead>Added</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading && !data ? (
                  [...Array(8)].map((_, i) => (
                    <TableRow key={i}>
                      <TableCell><div className="flex items-center gap-3"><Skeleton className="h-9 w-9 rounded-full shrink-0" /><Skeleton className="h-3.5 w-28" /></div></TableCell>
                      <TableCell><div className="space-y-1.5"><Skeleton className="h-3 w-36" /><Skeleton className="h-3 w-24" /></div></TableCell>
                      <TableCell><Skeleton className="h-5 w-20 rounded-full" /></TableCell>
                      <TableCell><Skeleton className="h-3 w-16" /></TableCell>
                      <TableCell><Skeleton className="h-5 w-24 rounded-full" /></TableCell>
                      <TableCell><Skeleton className="h-3 w-6 ml-auto" /></TableCell>
                      <TableCell><Skeleton className="h-3 w-20" /></TableCell>
                      <TableCell />
                    </TableRow>
                  ))
                ) : rows.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="py-12 text-center text-muted-foreground">No contacts found</TableCell>
                  </TableRow>
                ) : rows.map(r => {
                  const anchor = anchorOf(r.open)
                  const commenter = !anchor && r.open.commenter && onOpenComments ? r.open.commenter : null
                  const clickable = !!anchor || !!commenter
                  const stage = r.stage as LeadStage | null
                  return (
                    <TableRow
                      key={r.key}
                      className={`${clickable ? 'cursor-pointer hover:bg-muted/50' : ''} ${loading ? 'opacity-60' : ''}`}
                      onClick={() => anchor ? openProfile(anchor) : commenter && onOpenComments?.(commenter)}
                    >
                      <TableCell>
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground">
                            {nameInitials(r.name)}
                          </div>
                          <div className="min-w-0">
                            <p className="font-medium truncate max-w-[220px]">{r.name || '—'}</p>
                            {(r.leadCount > 1 || r.records > 1) && (
                              <p className="text-xs text-muted-foreground">
                                {[r.leadCount > 1 && `${r.leadCount} leads`, r.customerId && r.records > 1 && `${r.records} guest profiles`].filter(Boolean).join(' · ')}
                              </p>
                            )}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="space-y-0.5 text-xs">
                          {r.email && <p className="flex items-center gap-1.5 truncate max-w-[240px]"><Mail className="h-3 w-3 shrink-0 text-muted-foreground" />{r.email}</p>}
                          {r.phone && <p className="flex items-center gap-1.5 text-muted-foreground"><Phone className="h-3 w-3 shrink-0" />{r.phone}</p>}
                          {!r.email && !r.phone && <span className="text-muted-foreground">—</span>}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          <ContactTagPills tags={r.tags} />
                        </div>
                      </TableCell>
                      <TableCell className="text-sm whitespace-nowrap">{r.owner?.name ?? <span className="text-muted-foreground">—</span>}</TableCell>
                      <TableCell>
                        {stage && LEAD_STAGE_LABEL[stage]
                          ? <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${LEAD_STAGE_COLOR[stage]}`}>{LEAD_STAGE_LABEL[stage]}</span>
                          : <span className="text-muted-foreground">—</span>}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{r.trips || <span className="text-muted-foreground">—</span>}</TableCell>
                      <TableCell className="text-xs text-muted-foreground whitespace-nowrap">{formatDate(r.sortAt)}</TableCell>
                      <TableCell>{clickable && <ChevronRight className="h-4 w-4 text-muted-foreground" />}</TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>

          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <p className="text-muted-foreground text-xs">Page {page} of {totalPages.toLocaleString()} · {total.toLocaleString()} contact(s)</p>
              <div className="flex items-center gap-1">
                <Button variant="outline" size="icon" className="size-8" disabled={page <= 1 || loading} onClick={() => goToPage(1)} aria-label="First page">
                  <ChevronLeft className="h-3 w-3" /><ChevronLeft className="h-3 w-3 -ml-2" />
                </Button>
                <Button variant="outline" size="icon" className="size-8" disabled={page <= 1 || loading} onClick={() => goToPage(page - 1)} aria-label="Previous page">
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <span className="px-2 text-xs tabular-nums">{page}</span>
                <Button variant="outline" size="icon" className="size-8" disabled={page >= totalPages || loading} onClick={() => goToPage(page + 1)} aria-label="Next page">
                  <ChevronRight className="h-4 w-4" />
                </Button>
                <Button variant="outline" size="icon" className="size-8" disabled={page >= totalPages || loading} onClick={() => goToPage(totalPages)} aria-label="Last page">
                  <ChevronRight className="h-3 w-3" /><ChevronRight className="h-3 w-3 -ml-2" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
