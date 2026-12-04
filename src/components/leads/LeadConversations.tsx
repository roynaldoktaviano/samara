'use client'

import { useEffect, useRef, useState } from 'react'
import { ExternalLink, Facebook, Instagram, Mail, MessageCircle, MessagesSquare, Paperclip } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { formatDate } from '@/lib/format'
import { isHttpUrl } from '@/lib/url-safety'
import { WHATSAPP_BRAND_LABELS, type WhatsappBrand } from '@/lib/whatsapp-brands'
import type { ConversationKind, ConversationThread } from '@/app/api/leads/[id]/conversations/route'

export type OpenConversation = (target: NonNullable<ConversationThread['open']>) => void

const KIND: Record<ConversationKind, { label: string; Icon: typeof Mail; color: string }> = {
  WHATSAPP: { label: 'WhatsApp', Icon: MessageCircle, color: '#25D366' },
  INSTAGRAM: { label: 'Instagram', Icon: Instagram, color: '#E1306C' },
  MESSENGER: { label: 'Messenger', Icon: Facebook, color: '#0866FF' },
  EMAIL: { label: 'Email', Icon: Mail, color: 'currentColor' },
  FRESHCHAT: { label: 'Freshchat', Icon: MessagesSquare, color: 'currentColor' },
}

const fileName = (url: string) => decodeURIComponent(url.split('?')[0].split('/').pop() || 'attachment')
const linkable = (url: string | null): url is string => !!url && (url.startsWith('/') || isHttpUrl(url))

/**
 * Every conversation with a lead (WhatsApp, Instagram / Messenger, email, Freshchat history), read-only,
 * one thread at a time with chips to switch. "Open in Chat" hands off to the inbox to reply.
 */
export default function LeadConversations({ leadId, onOpen }: { leadId: string; onOpen?: OpenConversation }) {
  const [loaded, setLoaded] = useState<{ leadId: string; threads: ConversationThread[] | null; perThread: number } | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let alive = true
    fetch(`/api/leads/${leadId}/conversations`)
      .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
      .then(d => { if (alive) setLoaded({ leadId, threads: d.threads, perThread: d.perThread }) })
      .catch(() => { if (alive) setLoaded({ leadId, threads: null, perThread: 0 }) })
    return () => { alive = false }
  }, [leadId])

  const data = loaded?.leadId === leadId ? loaded : null
  const threads = data?.threads ?? []
  const thread = threads.find(t => `${t.kind}:${t.id}` === picked) ?? threads[0] ?? null

  // Land on the newest message of the open thread
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [thread])

  if (!data) return <p className="text-xs text-muted-foreground">Loading conversations…</p>
  if (!data.threads) return <p className="text-xs text-muted-foreground">Couldn’t load the conversations.</p>
  if (!threads.length || !thread) return <p className="text-xs text-muted-foreground">No WhatsApp, Instagram, Messenger or email conversation with this lead yet.</p>

  const { Icon, color, label } = KIND[thread.kind]
  return (
    <div className="space-y-2">
      {threads.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {threads.map(t => {
            const k = KIND[t.kind]
            const active = t === thread
            return (
              <button key={`${t.kind}:${t.id}`} type="button" onClick={() => setPicked(`${t.kind}:${t.id}`)}
                className={cn('flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] transition-colors',
                  active ? 'border-primary bg-primary/10 text-primary' : 'hover:bg-muted')}>
                <k.Icon className="h-3 w-3" style={active ? undefined : { color: k.color }} />
                {k.label}{t.brand ? ` ${WHATSAPP_BRAND_LABELS[t.brand as WhatsappBrand] ?? t.brand}` : ''}
                <span className="text-muted-foreground tabular-nums">· {t.total}</span>
              </button>
            )
          })}
        </div>
      )}

      <div className="rounded-lg border">
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <p className="flex items-center gap-1.5 min-w-0 text-xs font-medium">
            <Icon className="h-3.5 w-3.5 shrink-0" style={{ color }} />
            <span className="truncate">{label}{thread.brand ? ` ${WHATSAPP_BRAND_LABELS[thread.brand as WhatsappBrand] ?? thread.brand}` : ''} · {thread.title}</span>
          </p>
          {thread.open && onOpen && (
            <Button size="sm" variant="ghost" className="h-7 px-2 text-xs shrink-0" onClick={() => onOpen(thread.open!)}>
              <ExternalLink className="h-3.5 w-3.5" /> {thread.kind === 'EMAIL' ? 'Open in Email' : 'Open in Chat'}
            </Button>
          )}
        </div>
        <div ref={scrollRef} className="max-h-[22rem] overflow-y-auto px-3 py-3 space-y-2 bg-muted/20">
          {thread.total > thread.messages.length && (
            <p className="text-center text-[11px] text-muted-foreground">Showing the last {thread.messages.length} of {thread.total} messages{thread.open ? ' — open it for the full history' : ''}</p>
          )}
          {thread.messages.length === 0 && <p className="text-center text-xs text-muted-foreground">No messages</p>}
          {thread.messages.map(m => (
            <div key={m.id} className={cn('flex', m.dir === 'out' ? 'justify-end' : 'justify-start')}>
              <div className={cn('max-w-[85%] rounded-lg px-2.5 py-1.5 text-sm shadow-xs',
                m.dir === 'out' ? 'bg-primary/10' : 'bg-card border')}>
                {m.text && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{m.text}</p>}
                {m.media?.map((f, i) => linkable(f.url) ? (
                  <a key={i} href={f.url} target="_blank" rel="noopener noreferrer"
                    className="mt-0.5 flex items-center gap-1 text-xs text-primary underline [overflow-wrap:anywhere]">
                    <Paperclip className="h-3 w-3 shrink-0" /> {f.type ? `${f.type} · ` : ''}{fileName(f.url)}
                  </a>
                ) : (
                  <p key={i} className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground"><Paperclip className="h-3 w-3" /> {f.type ?? 'attachment'}</p>
                ))}
                {!m.text && !m.media?.length && <p className="text-xs italic text-muted-foreground">(empty message)</p>}
                <p className="mt-0.5 text-[10px] text-muted-foreground">
                  {formatDate(m.at, 'datetime')}{m.by ? ` · ${m.by}` : ''}
                </p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
