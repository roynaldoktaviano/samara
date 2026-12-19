'use client'

import { useEffect, useState } from 'react'
import { Loader2, Search, UserRound } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { ContactTagPills } from '@/components/contacts/ContactTagPills'
import type { ContactTag } from '@/lib/contact-tags'

export type DealContactTarget = { leadId: string | null; customerId: string | null; name: string }

type Row = {
  key: string
  leadId: string | null
  customerId: string | null
  name: string
  email: string | null
  phone: string | null
  tags: ContactTag[]
  owner: { id: string; name: string | null } | null
}

/**
 * Step 1 of "New deal" on the Sales Pipeline board: pick the contact (one person = one contact —
 * lead, guest or both; GET /api/contacts, already scoped to what the user may open). Step 2 is
 * NewDealDialog. A subscriber-only row has no lead / guest yet, so it can't hold a deal.
 * Render it only while open.
 */
export default function NewDealContactPicker({ onClose, onPick }: {
  onClose: () => void
  onPick: (target: DealContactTarget) => void
}) {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<Row[] | null>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    let alive = true
    const term = q.trim()
    const t = setTimeout(() => {
      if (term.length < 2) { setRows(null); setLoading(false); return }
      setLoading(true)
      fetch(`/api/contacts?search=${encodeURIComponent(term)}&limit=10`)
        .then(r => (r.ok ? r.json() : { rows: [] }))
        .then((d: { rows?: Row[] }) => { if (alive) setRows(d.rows ?? []) })
        .catch(() => { if (alive) setRows([]) })
        .finally(() => { if (alive) setLoading(false) })
    }, 250)
    return () => { alive = false; clearTimeout(t) }
  }, [q])

  // Still waiting for the first answer of this search (older results stay up while the next one loads)
  const searching = q.trim().length >= 2 && (rows === null || (loading && rows.length === 0))

  return (
    <Dialog open onOpenChange={v => { if (!v) onClose() }}>
      <DialogContent className="sm:max-w-md max-h-[90dvh] flex flex-col">
        <DialogHeader>
          <DialogTitle>New deal — pick the contact</DialogTitle>
          <DialogDescription>Search by name, email or phone. A contact can hold several deals; this one is added next to theirs.</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          <Input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Name / email / phone" aria-label="Search contacts" className="pl-9 h-10" />
        </div>
        <div className="min-h-24 overflow-y-auto -mx-1 px-1 space-y-1.5">
          {q.trim().length < 2 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">Type at least 2 characters</p>
          ) : searching ? (
            <p className="py-6 flex justify-center"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></p>
          ) : rows!.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">No contact found — add them first with Add Lead.</p>
          ) : rows!.map(r => {
            const usable = !!(r.leadId || r.customerId)
            return (
              <button key={r.key} type="button" disabled={!usable}
                onClick={() => onPick({ leadId: r.leadId, customerId: r.customerId, name: r.name })}
                className="w-full text-left rounded-lg border bg-card px-3 py-2.5 flex items-start gap-3 transition-colors enabled:hover:bg-muted/40 enabled:hover:border-info/30 disabled:opacity-60">
                <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"><UserRound className="h-4 w-4" /></span>
                <span className="min-w-0 flex-1 space-y-1">
                  <span className="block text-sm font-medium text-info truncate">{r.name}</span>
                  <span className="block text-xs text-muted-foreground truncate">
                    {[r.email, r.phone].filter(Boolean).join(' · ') || 'No email / phone'}
                    {r.owner?.name ? ` · ${r.owner.name}` : ''}
                  </span>
                  <span className="flex flex-wrap gap-1"><ContactTagPills tags={r.tags} /></span>
                  {!usable && <span className="block text-[11px] text-muted-foreground">Subscriber only — add them as a lead first</span>}
                </span>
              </button>
            )
          })}
        </div>
      </DialogContent>
    </Dialog>
  )
}
