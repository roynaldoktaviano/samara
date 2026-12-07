'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Building2, Check, Link2, Loader2, Plus, Search, Truck, Unlink, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { ChatIdentity, LinkedVendor, VendorKind, VendorLinkChannel, VendorOption } from '@/lib/chat-vendor-link'

const KIND_LABEL: Record<VendorKind, string> = { AGENT: 'Agent', SUPPLIER: 'Supplier' }

function KindBadge({ type }: { type: VendorKind }) {
  return (
    <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${type === 'AGENT' ? 'bg-warning/10 text-warning' : 'bg-info/10 text-info'}`}>
      {KIND_LABEL[type]}
    </span>
  )
}

/**
 * "Vendor / Agent" beside a chat — shown once the chat is sorted as Vendor / Agent (Email, WhatsApp)
 * or always on Instagram / Messenger. Search our Agents + Suppliers, pick one, or create a new one
 * right here; linking saves the chat's email / number / IG handle on that vendor's contacts.
 * API: /api/chat/vendor-link (src/lib/chat-vendor-link.ts).
 */
export default function ChatVendorLink({ channel, conversationId, onChanged, compact = false }: {
  channel: VendorLinkChannel
  conversationId: string
  onChanged?: () => void
  // Instagram / Messenger: starts as a single "Link to vendor / agent" button (most DMs are guests)
  compact?: boolean
}) {
  const [loaded, setLoaded] = useState(false)
  const [linked, setLinked] = useState<LinkedVendor | null>(null)
  const [identity, setIdentity] = useState<ChatIdentity | null>(null)
  const [options, setOptions] = useState<VendorOption[]>([])
  const [picking, setPicking] = useState(false)
  const [q, setQ] = useState('')
  const [searching, setSearching] = useState(false)
  const [saving, setSaving] = useState(false)
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState({ type: 'AGENT' as VendorKind, name: '', email: '', phone: '', country: '' })
  const reqId = useRef(0)

  const load = useCallback(async (query: string) => {
    const id = ++reqId.current
    const params = new URLSearchParams({ channel, conversationId, q: query })
    const res = await fetch(`/api/chat/vendor-link?${params}`).catch(() => null)
    if (id !== reqId.current) return
    setSearching(false)
    if (!res?.ok) { setLoaded(true); return }
    const body: { linked: LinkedVendor | null; options: VendorOption[]; identity: ChatIdentity } = await res.json()
    setLinked(body.linked)
    setOptions(body.options)
    setIdentity(body.identity)
    setLoaded(true)
  }, [channel, conversationId])

  // Mounted per chat (callers pass key={conversationId}), so a new chat starts over
  useEffect(() => { load('') }, [load])

  // Debounced search while the picker is open
  useEffect(() => {
    if (!picking) return
    const t = setTimeout(() => load(q), 250)
    return () => clearTimeout(t)
  }, [q, picking, load])

  async function link(payload: { type: VendorKind; id: string } | { create: typeof form }) {
    setSaving(true)
    const res = await fetch('/api/chat/vendor-link', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel, conversationId, ...payload }),
    }).catch(() => null)
    setSaving(false)
    if (!res?.ok) {
      const err = await res?.json().catch(() => null)
      toast.error(err?.error ?? 'Could not link vendor / agent')
      return
    }
    const body: { linked: LinkedVendor | null; created: boolean } = await res.json()
    setLinked(body.linked)
    setPicking(false); setCreating(false); setQ('')
    const kind = body.linked ? KIND_LABEL[body.linked.type].toLowerCase() : 'vendor'
    toast.success(body.created ? `New ${kind} ${body.linked?.name} created and linked` : `Linked to ${body.linked?.name} — contact saved on the ${kind}`)
    onChanged?.()
  }

  async function unlink() {
    setSaving(true)
    const params = new URLSearchParams({ channel, conversationId })
    const res = await fetch(`/api/chat/vendor-link?${params}`, { method: 'DELETE' }).catch(() => null)
    setSaving(false)
    if (!res?.ok) { toast.error('Could not unlink'); return }
    setLinked(null)
    toast.success('Unlinked — the contact stays on the vendor / agent')
    onChanged?.()
  }

  function startCreate() {
    setForm({
      type: 'AGENT',
      name: q.trim(),
      email: identity?.email ?? '',
      phone: identity?.phone ?? '',
      country: '',
    })
    setCreating(true)
  }

  function openPicker() {
    setPicking(true)
    setCreating(false)
    setQ('')
  }

  if (!loaded) {
    return <div className="flex justify-center py-4"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
  }

  const contactLabel = identity?.email || identity?.phone || (identity?.instagram ? `@${identity.instagram}` : null) || identity?.name

  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        <Building2 className="h-3 w-3" /> Vendor / Agent
      </h3>

      {/* Linked */}
      {linked && !picking && (
        <div className="rounded-md border p-3 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-medium truncate">{linked.name}</p>
              {(linked.email || linked.phone) && (
                <p className="text-[11px] text-muted-foreground truncate">{[linked.email, linked.phone].filter(Boolean).join(' · ')}</p>
              )}
            </div>
            <KindBadge type={linked.type} />
          </div>
          {contactLabel && (
            <p className="flex items-center gap-1 text-[11px] text-success">
              <Check className="h-3 w-3 shrink-0" />
              <span className="truncate">{linked.type === 'AGENT' ? `${contactLabel} saved in this agent's contacts` : `Connected to this supplier`}</span>
            </p>
          )}
          <div className="flex gap-1.5">
            <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={openPicker} disabled={saving}>Change</Button>
            <Button type="button" size="sm" variant="ghost" className="h-7 text-xs text-muted-foreground" onClick={unlink} disabled={saving}>
              {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Unlink className="h-3 w-3" />} Unlink
            </Button>
          </div>
        </div>
      )}

      {/* Not linked yet */}
      {!linked && !picking && (
        compact ? (
          <Button type="button" size="sm" variant="outline" className="w-full h-8 text-xs" onClick={openPicker}>
            <Link2 className="h-3.5 w-3.5" /> Link to vendor / agent
          </Button>
        ) : (
          <div className="rounded-md border border-dashed p-3 space-y-2">
            <p className="text-xs text-muted-foreground">Not a customer, so no lead or deal. Connect it to the agent or supplier it comes from.</p>
            {options.some(o => o.match) && (
              <div className="space-y-1">
                <p className="text-[11px] text-muted-foreground">Already known as:</p>
                {options.filter(o => o.match).map(o => (
                  <button key={`${o.type}:${o.id}`} type="button" disabled={saving} onClick={() => link({ type: o.type, id: o.id })}
                    className="w-full flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-left hover:bg-muted/50 disabled:opacity-60">
                    <span className="text-xs font-medium truncate">{o.name}</span>
                    <KindBadge type={o.type} />
                  </button>
                ))}
              </div>
            )}
            <Button type="button" size="sm" className="w-full h-8 text-xs" onClick={openPicker}>
              <Link2 className="h-3.5 w-3.5" /> Choose vendor / agent
            </Button>
          </div>
        )
      )}

      {/* Picker */}
      {picking && !creating && (
        <div className="rounded-md border p-2 space-y-2">
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input autoFocus value={q} onChange={e => { setQ(e.target.value); setSearching(true) }} placeholder="Search agent or supplier…" className="h-8 pl-7 text-xs" />
            </div>
            <Button type="button" variant="ghost" size="icon" className="size-8 text-muted-foreground" onClick={() => { setPicking(false); setQ('') }} title="Cancel" aria-label="Cancel">
              <X className="h-4 w-4" />
            </Button>
          </div>
          <div className="max-h-64 overflow-y-auto -mx-1 px-1 space-y-0.5">
            {searching && options.length === 0 ? (
              <div className="flex justify-center py-3"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
            ) : options.length === 0 ? (
              <p className="py-2 text-center text-xs text-muted-foreground">{q.trim() ? `No agent or supplier matches “${q.trim()}”.` : 'No agents or suppliers yet.'}</p>
            ) : options.map(o => {
              const current = linked?.type === o.type && linked.id === o.id
              return (
                <button key={`${o.type}:${o.id}`} type="button" disabled={saving || current} onClick={() => link({ type: o.type, id: o.id })}
                  className="w-full flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted/60 disabled:opacity-60 disabled:hover:bg-transparent">
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5">
                      <span className="text-xs font-medium truncate">{o.name}</span>
                      {o.match && <span className="shrink-0 rounded bg-success/10 px-1 py-px text-[9px] font-medium text-success">Match</span>}
                      {current && <Check className="h-3 w-3 text-success shrink-0" />}
                    </span>
                    {(o.email || o.phone) && <span className="block text-[10px] text-muted-foreground truncate">{[o.email, o.phone].filter(Boolean).join(' · ')}</span>}
                  </span>
                  <KindBadge type={o.type} />
                </button>
              )
            })}
          </div>
          <Button type="button" variant="outline" size="sm" className="w-full h-8 text-xs" onClick={startCreate} disabled={saving}>
            <Plus className="h-3.5 w-3.5" /> {q.trim() ? `Create “${q.trim()}”` : 'Create new agent / supplier'}
          </Button>
        </div>
      )}

      {/* Create inline */}
      {picking && creating && (
        <form className="rounded-md border p-3 space-y-2.5"
          onSubmit={e => { e.preventDefault(); if (form.name.trim()) link({ create: form }) }}>
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium">New vendor / agent</p>
            <Button type="button" variant="ghost" size="icon" className="size-7 -mr-1 text-muted-foreground" onClick={() => setCreating(false)} title="Back" aria-label="Back">
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
          <div className="grid grid-cols-2 gap-1 rounded-md bg-muted p-0.5">
            {(['AGENT', 'SUPPLIER'] as const).map(t => (
              <button key={t} type="button" aria-pressed={form.type === t} onClick={() => setForm(f => ({ ...f, type: t }))}
                className={`flex items-center justify-center gap-1 rounded px-2 py-1 text-xs transition-colors ${form.type === t ? 'bg-card shadow-sm font-medium' : 'text-muted-foreground hover:text-foreground'}`}>
                {t === 'AGENT' ? <Building2 className="h-3 w-3" /> : <Truck className="h-3 w-3" />} {KIND_LABEL[t]}
              </button>
            ))}
          </div>
          <div className="space-y-1">
            <Label className="text-[11px]">{form.type === 'AGENT' ? 'Agent / company name' : 'Supplier name'} <span className="text-destructive">*</span></Label>
            <Input autoFocus value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} className="h-8 text-xs" placeholder="e.g. Catur Expediciones" />
          </div>
          <div className="space-y-1">
            <Label className="text-[11px]">Email</Label>
            <Input type="email" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} className="h-8 text-xs" />
          </div>
          <div className="space-y-1">
            <Label className="text-[11px]">{form.type === 'AGENT' ? 'WhatsApp' : 'Phone'}</Label>
            <Input value={form.phone} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} className="h-8 text-xs" />
          </div>
          {form.type === 'AGENT' && (
            <div className="space-y-1">
              <Label className="text-[11px]">Country</Label>
              <Input value={form.country} onChange={e => setForm(f => ({ ...f, country: e.target.value }))} className="h-8 text-xs" />
            </div>
          )}
          <p className="text-[10px] text-muted-foreground">
            {form.type === 'AGENT' ? 'Commission and other details can be filled later in Agents.' : 'Locations and other details can be filled later in Suppliers.'}
          </p>
          <Button type="submit" size="sm" className="w-full h-8 text-xs" disabled={saving || !form.name.trim()}>
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} Create &amp; link
          </Button>
        </form>
      )}
    </section>
  )
}
