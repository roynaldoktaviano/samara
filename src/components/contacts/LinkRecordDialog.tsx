'use client'

import { useEffect, useState } from 'react'
import { Loader2, Search } from 'lucide-react'
import { toast } from 'sonner'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { formatDate } from '@/lib/format'

type Row = { id: string; name: string; email?: string | null; phone?: string | null; createdAt: string }

/**
 * Tie a lead to a guest by hand (PUT /api/leads/[id]/customer) — from a lead's profile pick the guest,
 * from a guest's profile pick the lead. Manual links stick (src/lib/customer-lead-link.ts).
 */
export default function LinkRecordDialog({ mode, leadId, customerId, defaultSearch, onClose, onLinked }: {
  /** 'guest' = pick a guest for `leadId`; 'lead' = pick a lead for `customerId`. Null = closed. */
  mode: 'guest' | 'lead' | null
  leadId?: string | null
  customerId?: string | null
  defaultSearch?: string
  onClose: () => void
  onLinked: () => void
}) {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<Row[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => { if (mode) { setQ(defaultSearch ?? ''); setRows(null) } }, [mode, defaultSearch])

  useEffect(() => {
    if (!mode) return
    const term = q.trim()
    if (term.length < 2) { setRows([]); return }
    const ctl = new AbortController()
    const t = setTimeout(() => {
      setRows(null)
      const url = mode === 'guest'
        ? `/api/customers?search=${encodeURIComponent(term)}&limit=8`
        : `/api/leads?search=${encodeURIComponent(term)}&limit=8`
      fetch(url, { signal: ctl.signal })
        .then(r => r.ok ? r.json() : [])
        .then((d: Row[] | { leads?: Row[] }) => setRows(Array.isArray(d) ? d : d.leads ?? []))
        .catch(() => { if (!ctl.signal.aborted) setRows([]) })
    }, 250)
    return () => { clearTimeout(t); ctl.abort() }
  }, [q, mode])

  const pick = async (row: Row) => {
    const lead = mode === 'guest' ? leadId : row.id
    const guest = mode === 'guest' ? row.id : customerId
    if (!lead || !guest) return
    setBusy(row.id)
    try {
      const res = await fetch(`/api/leads/${lead}/customer`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customerId: guest }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data?.error ?? 'Failed to link'); return }
      toast.success(mode === 'guest' ? `Linked to guest ${row.name}` : `Linked lead ${row.name}`)
      onLinked()
    } finally {
      setBusy(null)
    }
  }

  return (
    <Dialog open={!!mode} onOpenChange={v => { if (!v) onClose() }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{mode === 'guest' ? 'Link to a guest' : 'Link a lead'}</DialogTitle>
          <DialogDescription>
            {mode === 'guest'
              ? 'Pick the guest profile this lead is. Their trips, guest form and marketing data then show on one profile.'
              : 'Pick the lead (enquiry / chat) that is this guest. Its deals, chats and website visits then show on this profile.'}
          </DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Search by name, email or phone" className="pl-8" />
        </div>
        <div className="max-h-80 overflow-y-auto space-y-1.5">
          {rows === null ? (
            <div className="flex justify-center py-6"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
          ) : rows.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">{q.trim().length < 2 ? 'Type at least 2 characters' : 'No match'}</p>
          ) : rows.map(r => (
            <button key={r.id} type="button" disabled={!!busy} onClick={() => pick(r)}
              className="w-full text-left rounded-lg border px-3 py-2 hover:bg-muted/40 transition-colors disabled:opacity-60">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-sm truncate">{r.name}</span>
                {busy === r.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <span className="text-[11px] text-muted-foreground shrink-0">since {formatDate(r.createdAt)}</span>}
              </div>
              <p className="text-xs text-muted-foreground truncate">{[r.email, r.phone].filter(Boolean).join(' · ') || '—'}</p>
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
