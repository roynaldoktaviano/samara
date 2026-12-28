'use client'

import { useEffect, useState } from 'react'
import type { WhatsappBrand } from '@prisma/client'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ChevronLeft, ChevronRight, ExternalLink, Megaphone, RotateCw, Search, X } from 'lucide-react'
import { PageHeader } from '@/components/marketing/shared/MarketingUI'
import { nameInitials } from '@/components/leads/lead-ui'
import { WHATSAPP_BRANDS, WHATSAPP_BRAND_LABELS } from '@/lib/whatsapp-brands'
import { formatDate } from '@/lib/format'

// Marketing › Comments (Contacts tab, Roy 23 Dec 2026): public comments on the brands' Facebook /
// Instagram posts / ads. Not enquiries: no lead, no sales owner. Server: src/lib/social-comments.ts,
// GET /api/marketing/comments.

interface CommentRow {
  id: string
  source: 'META' | 'FRESHCHAT'
  platform: 'FACEBOOK' | 'INSTAGRAM'
  brand: WhatsappBrand | null
  commentId: string | null
  postId: string | null
  parentId: string | null
  postUrl: string | null
  postText: string | null
  postImageUrl: string | null
  isAd: boolean
  authorName: string | null
  message: string | null
  mediaUrl: string | null
  commentedAt: string
  removedAt: string | null
  lead: { id: string; name: string } | null
}

const PAGE_SIZE = 50

/** The comment itself: on Facebook the post's link pointed at the comment, else the bare comment
 *  id; Instagram has no link to one comment, so its post. */
function commentLink(r: CommentRow): string | null {
  if (!r.commentId) return null
  if (r.platform === 'INSTAGRAM') return r.postUrl
  const short = r.commentId.split('_').pop()
  if (r.postUrl) return `${r.postUrl}${r.postUrl.includes('?') ? '&' : '?'}comment_id=${short}`
  return `https://www.facebook.com/${r.commentId}`
}

export default function CommentsPage({ author, onClearAuthor, onOpenLead }: {
  /** Only this commenter (from a "Commenter" row in All contacts) */
  author?: string | null
  onClearAuthor?: () => void
  /** Only passed when the user can open Leads */
  onOpenLead?: (leadId: string) => void
} = {}) {
  const [rows, setRows] = useState<CommentRow[]>([])
  const [total, setTotal] = useState(0)
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [brand, setBrand] = useState('all')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    const t = setTimeout(() => { setQuery(search.trim()); setPage(1) }, 300)
    return () => clearTimeout(t)
  }, [search])
  useEffect(() => { setPage(1) }, [author, brand])

  useEffect(() => {
    let alive = true
    setLoading(true)
    const params = new URLSearchParams({ page: String(page), limit: String(PAGE_SIZE) })
    if (brand !== 'all') params.set('brand', brand)
    if (query) params.set('search', query)
    if (author) params.set('author', author)
    fetch(`/api/marketing/comments?${params}`)
      .then(r => r.ok ? r.json() : { rows: [], total: 0, counts: {} })
      .catch(() => ({ rows: [], total: 0, counts: {} }))
      .then(d => { if (!alive) return; setRows(d.rows ?? []); setTotal(d.total ?? 0); setCounts(d.counts ?? {}); setLoading(false) })
    return () => { alive = false }
  }, [page, brand, query, author, reload])

  const all = Object.values(counts).reduce((a, b) => a + b, 0)
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="MARKETING"
        title="Comments"
        subtitle="Public comments on the brands' Facebook and Instagram posts and ads. They aren't enquiries, so they get no lead and no sales owner. Commenters show in Contacts with the Commenter tag. Reply in Meta Business Suite › Comments (or the Instagram app)."
      />
      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2">
              Comments
              <Button type="button" variant="ghost" size="icon" onClick={() => setReload(n => n + 1)} title="Refresh" aria-label="Refresh" className="size-7 text-muted-foreground hover:text-foreground">
                <RotateCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              </Button>
            </CardTitle>
            <CardDescription>
              {total.toLocaleString()} comment(s){total !== all ? ` of ${all.toLocaleString()}` : ''}. Comments on Instagram posts are pulled from Instagram every 10 minutes, with their post. Comments on ads and on Facebook only come in through Freshchat for now, which doesn&apos;t say which post they&apos;re on.
            </CardDescription>
          </div>
          <Select value={brand} onValueChange={setBrand}>
            <SelectTrigger className="w-[160px]" aria-label="Brand"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All brands</SelectItem>
              {WHATSAPP_BRANDS.filter(b => counts[b]).map(b => (
                <SelectItem key={b} value={b}>{WHATSAPP_BRAND_LABELS[b]} ({counts[b]})</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
            <Input placeholder="Search name, comment or post…" aria-label="Search comments" value={search} onChange={e => setSearch(e.target.value)} className="max-w-sm" />
            {search && (
              <Button type="button" variant="ghost" size="icon" onClick={() => setSearch('')} aria-label="Clear search" className="size-8 shrink-0 text-muted-foreground">
                <X className="h-4 w-4" />
              </Button>
            )}
            {author && (
              <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-xs">
                By <b className="font-semibold">{author}</b>
                {onClearAuthor && (
                  <button type="button" onClick={onClearAuthor} aria-label="Show all commenters" className="ml-0.5 text-muted-foreground hover:text-foreground"><X className="h-3 w-3" /></button>
                )}
              </span>
            )}
          </div>

          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[200px]">Commenter</TableHead>
                  <TableHead>Comment</TableHead>
                  <TableHead className="w-[280px]">Post</TableHead>
                  <TableHead className="w-[140px]">Date</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading && !rows.length ? (
                  [...Array(6)].map((_, i) => (
                    <TableRow key={i}>
                      <TableCell><div className="flex items-center gap-3"><Skeleton className="h-8 w-8 rounded-full" /><Skeleton className="h-3.5 w-24" /></div></TableCell>
                      <TableCell><Skeleton className="h-3.5 w-64" /></TableCell>
                      <TableCell><Skeleton className="h-3.5 w-40" /></TableCell>
                      <TableCell><Skeleton className="h-3 w-20" /></TableCell>
                    </TableRow>
                  ))
                ) : rows.length === 0 ? (
                  <TableRow><TableCell colSpan={4} className="py-12 text-center text-muted-foreground">No comments yet</TableCell></TableRow>
                ) : rows.map(r => {
                  const link = commentLink(r)
                  return (
                    <TableRow key={r.id} className={loading ? 'opacity-60' : ''}>
                      <TableCell className="align-top">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold text-muted-foreground">
                            {nameInitials(r.authorName ?? '?')}
                          </div>
                          <div className="min-w-0">
                            <p className="font-medium truncate">{r.authorName ? (r.platform === 'INSTAGRAM' ? `@${r.authorName}` : r.authorName) : r.platform === 'INSTAGRAM' ? 'Instagram user' : 'Facebook user'}</p>
                            <p className="text-xs text-muted-foreground">{r.brand ? WHATSAPP_BRAND_LABELS[r.brand] : 'No brand'} · {r.platform === 'INSTAGRAM' ? 'Instagram' : 'Facebook'}</p>
                            {r.lead && (onOpenLead
                              ? <button type="button" onClick={() => onOpenLead(r.lead!.id)} className="text-xs text-primary hover:underline">Also a lead</button>
                              : <p className="text-xs text-muted-foreground">Also a lead</p>)}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="align-top">
                        <p className={`whitespace-pre-wrap break-words text-sm ${r.removedAt ? 'line-through text-muted-foreground' : ''}`}>{r.message || <span className="text-muted-foreground italic">(no text)</span>}</p>
                        {r.mediaUrl && <a href={r.mediaUrl} target="_blank" rel="noopener noreferrer" className="text-xs underline text-muted-foreground">Attachment</a>}
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          {r.parentId && <span>Reply to a comment</span>}
                          {r.removedAt && <span>Removed on {r.platform === 'INSTAGRAM' ? 'Instagram' : 'Facebook'}</span>}
                          {link && (
                            <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
                              Open on {r.platform === 'INSTAGRAM' ? 'Instagram' : 'Facebook'} <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="align-top">
                        {r.postId || r.postUrl ? (
                          <div className="flex gap-2 min-w-0">
                            {r.postImageUrl && (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={r.postImageUrl} alt="" className="h-12 w-12 shrink-0 rounded object-cover bg-muted" />
                            )}
                            <div className="min-w-0 text-xs">
                              {r.isAd && <span className="mb-0.5 inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-medium"><Megaphone className="h-3 w-3" />Ad</span>}
                              <p className="line-clamp-2 text-muted-foreground">{r.postText || 'Post'}</p>
                              {r.postUrl && <a href={r.postUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">View post <ExternalLink className="h-3 w-3" /></a>}
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground">{r.platform === 'INSTAGRAM' ? 'Unknown, likely an ad (copied in from Freshchat)' : 'Unknown, copied in from Freshchat'}</span>
                        )}
                      </TableCell>
                      <TableCell className="align-top text-xs text-muted-foreground whitespace-nowrap">{formatDate(r.commentedAt, 'datetime')}</TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between text-xs">
              <p className="text-muted-foreground">Page {page} of {totalPages.toLocaleString()}</p>
              <div className="flex items-center gap-1">
                <Button variant="outline" size="icon" className="size-8" disabled={page <= 1 || loading} onClick={() => setPage(p => p - 1)} aria-label="Previous page"><ChevronLeft className="h-4 w-4" /></Button>
                <span className="px-2 tabular-nums">{page}</span>
                <Button variant="outline" size="icon" className="size-8" disabled={page >= totalPages || loading} onClick={() => setPage(p => p + 1)} aria-label="Next page"><ChevronRight className="h-4 w-4" /></Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
