'use client'

import { ChatText } from '@/components/chat/ChatText'
import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react'
import { uploadToR2 } from '@/lib/r2-client'
import { Loader2, Image as ImageIcon, Heart, Reply, X, ArrowLeft, AlertCircle, Clock, RotateCcw, PanelRight, UserPlus, MessageSquareReply } from 'lucide-react'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import { chatInboxRole } from '@/lib/role-utils'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import type { SalesUserOption } from '@/components/whatsapp/WhatsAppThread'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { isHttpUrl } from '@/lib/url-safety'
import { WHATSAPP_BRAND_LABELS, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { formatDate } from '@/lib/format'
import { chatDisplayName } from '@/lib/chat-display-name'
import ChatLeadSection, { CHAT_LEAD_PANEL_KEY as PANEL_PREF_KEY } from '@/components/chat/ChatLeadSection'
import ChatVendorLink from '@/components/chat/ChatVendorLink'
import { LEAD_STAGE_COLOR, LEAD_STAGE_LABEL, type LeadStage } from '@/lib/lead-pipeline'
import { useChatPresence } from '@/lib/use-chat-presence'
import { useMessageJump, flashRowClass, flashBubbleClass } from '@/components/chat/useMessageJump'
import { commentChatState } from '@/lib/meta-comment-chat'

const IG_BLUE = '#3897F0'
const MESSENGER_BLUE = '#0866FF'
const DAY_MS = 24 * 60 * 60 * 1000

// Must match src/lib/meta-dm.ts STORY_REPLY_LABEL (that module is server-only).
const STORY_REPLY_LABEL = '↩️ Replied to your story'
// Reactions saved before they were attached to the reacted-to bubble — a separate "Reacted ❤️"
// row whose target is unknown, so it's shown as a small note rather than a full bubble.
const LEGACY_REACTION = /^Reacted (\S{1,16})$/u

interface QuotedMessage { id: string; body: string | null; direction: 'IN' | 'OUT'; mediaType: string | null }
interface Message {
  id: string
  direction: 'IN' | 'OUT'
  body: string | null
  mediaUrl: string | null
  mediaType: string | null
  status: 'PENDING' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED'
  createdAt: string
  errorMessage: string | null
  sentByName: string | null
  replyTo: QuotedMessage | null
  reactionIn?: string | null
  reactionOut?: string | null
}
interface ConversationDetail {
  id: string; igUsername: string | null; displayName: string | null; profilePicUrl: string | null
  platform: 'INSTAGRAM' | 'MESSENGER'
  brand: WhatsappBrand | null
  lastInboundAt: string | null
  externalUserId: string | null
  ourAccountUsername: string | null
  assignedToId: string | null
  assignedTo: { id: string; name: string | null; email: string } | null
  leadId: string | null
  lead: { id: string; name: string; stage: LeadStage } | null
  messages: Message[]
}

interface SendPayload { body?: string; mediaUrl?: string; mediaType?: string; replyToId?: string }
// An optimistic bubble: `match` finds its saved row on refresh; `retry` is set once it failed
// without ever reaching the server (no connection) so it can be sent again.
interface PendingMessage extends Message {
  match: { body: string | null; mediaUrl: string | null } | null
  retry?: SendPayload
  uploading?: boolean
}

function initials(name: string | null, username: string | null) {
  if (name?.trim()) return name.trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase()
  return (username ?? '?').slice(0, 2).toUpperCase()
}
// Meta's send errors are long and technical ("(#10) Cannot message users who are not admins…") —
// shown once as a plain-language banner above the composer instead of under every failed bubble.
function friendlySendError(raw: string, isMessenger: boolean) {
  const platform = isMessenger ? 'Messenger' : 'Instagram'
  if (/pages_messaging|not admins, developers or testers/i.test(raw))
    return `${platform} replies from the ERP are blocked until Meta approves the app's messaging permission. Reply from Meta Business Suite for now.`
  if (/outside of allowed window|24 hour|messaging window/i.test(raw))
    return "Outside Meta's reply window — the customer has to message again before a reply can be delivered."
  if (/#551|not available/i.test(raw)) return 'This person can\'t receive messages right now.'
  if (/#190|access token|session has expired|OAuthException/i.test(raw))
    return `The ${platform} connection has expired — an admin needs to reconnect it in Settings.`
  return raw
}

function quoteSnippet(q: QuotedMessage) {
  if (q.body) return q.body
  if (q.mediaType?.startsWith('image/')) return '📷 Photo'
  return '📎 Attachment'
}

/**
 * The message-thread half of the old standalone Instagram page
 * (src/components/instagram/InstagramPage.tsx, now removed) — split out so the unified inbox
 * (src/components/chat/UnifiedInbox.tsx) can drop it into its own right-hand pane next to a
 * shared conversation list, instead of Instagram needing its own separate screen.
 */
const UNASSIGNED = '__unassigned__'

export default function InstagramThread({ conversationId, onConversationUpdate, salesUsers = [], onBack }: {
  conversationId: string; onConversationUpdate: () => void
  // ADMIN only — the reps a chat can be assigned to from the header.
  salesUsers?: SalesUserOption[]
  onBack?: () => void
}) {
  const { data: session } = useSession()
  const isAdmin = chatInboxRole((session?.user as { role?: string })?.role) === 'ADMIN'
  const [assigning, setAssigning] = useState(false)
  const [detail, setDetail] = useState<ConversationDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(true)
  const [draft, setDraft] = useState('')
  // Optimistic bubbles — shown the moment the rep hits Send, swapped for the saved row once
  // the server answers (sending never blocks the composer).
  const [pending, setPending] = useState<PendingMessage[]>([])
  const [replyTo, setReplyTo] = useState<Message | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  // Click a quoted reply → scroll to + flash the original (the whole DM thread is loaded at once).
  const { highlightId, jump } = useMessageJump(scrollRef)
  const isMessenger = detail?.platform === 'MESSENGER'
  const accent = isMessenger ? MESSENGER_BLUE : IG_BLUE
  const contactName = chatDisplayName(detail?.lead?.name, detail?.displayName || (detail?.igUsername ? `@${detail.igUsername}` : isMessenger ? 'Facebook user' : 'Instagram user'))
  // Meta's reply window: free within 24h of the customer's last message, Human Agent tag up to
  // 7 days, then closed until they message again (enforced server-side too, src/lib/meta-dm.ts).
  const sinceInbound = detail?.lastInboundAt ? Date.now() - new Date(detail.lastInboundAt).getTime() : null
  const replyWindow = !detail ? null
    : !detail.externalUserId ? 'imported'
      : sinceInbound === null || sinceInbound > 7 * DAY_MS ? 'closed'
        : sinceInbound > DAY_MS ? 'tagged' : null
  const canReply = replyWindow !== 'closed' && replyWindow !== 'imported'
  // A recent Messenger / Instagram chat that only came in through Freshchat: Meta would have given
  // a real DM its id within seconds (Messenger poller, src/lib/messenger-sync.ts; the IG webhook
  // even lands before Freshchat), so this is a public comment on a post / ad that Freshchat's
  // Facebook / Instagram channel also pulls in. Meta needs the comment id to answer it, which
  // neither Freshchat nor our app has. New ones no longer open a chat (src/lib/freshchat-mirror.ts),
  // this covers threads made before that.
  const isComment = replyWindow === 'imported' && sinceInbound !== null && sinceInbound <= 7 * DAY_MS

  const messages = detail?.messages ?? []
  // Hide an optimistic bubble once a refresh already brought in its saved row (the server
  // saves the row before calling Meta, so this can land before the POST returns) — otherwise
  // the same message would show twice.
  const visiblePending = pending.filter(p => p.retry || !p.match || !messages.some(m =>
    m.direction === 'OUT' && m.body === p.match!.body && m.mediaUrl === p.match!.mediaUrl &&
    Date.parse(m.createdAt) >= Date.parse(p.createdAt) - 60_000))
  const thread: (Message | PendingMessage)[] = [...messages, ...visiblePending]

  // Banner only while the most recent reply is the one that failed — once a later reply goes
  // through, old failures just keep their small "Not sent" tag.
  const lastOut = thread.findLast(m => m.direction === 'OUT')
  const sendError = lastOut?.status === 'FAILED' ? lastOut.errorMessage ?? 'Message could not be sent.' : null
  // Messenger chat Facebook opened from a post comment (src/lib/meta-comment-chat.ts) — the
  // next message goes out as the one Private Reply to that comment. A #551 from before this
  // existed is explained by the comment banner instead.
  const commentState = isMessenger ? commentChatState(messages) : null
  const showSendError = !!sendError && !(commentState === 'needs-private-reply' && /#551/.test(sendError))

  const loadDetail = useCallback(async () => {
    try {
      const res = await fetch(`/api/instagram/conversations/${conversationId}`)
      if (res.ok) setDetail(await res.json())
    } catch { /* offline — keep what's on screen */ }
  }, [conversationId])

  // ADMIN: assign/reassign/release. SALES: claim an unassigned chat for themselves.
  async function assignTo(assignedToId: string | null) {
    setAssigning(true)
    try {
      const res = await fetch(`/api/instagram/conversations/${conversationId}/assign`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ assignedToId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data?.error ?? 'Failed to update assignment'); return }
      await loadDetail()
      onConversationUpdate()
    } catch {
      toast.error('No connection — assignment not changed')
    } finally {
      setAssigning(false)
    }
  }

  // Lead panel on the right — open by default on desktop (remembered per browser, shared with
  // the WhatsApp thread); a full-screen overlay on a phone, so it starts closed there.
  const isPhone = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches
  const [panelOpen, setPanelOpen] = useState(() => {
    if (isPhone()) return false
    try { return localStorage.getItem(PANEL_PREF_KEY) !== '0' } catch { return true }
  })
  function togglePanel(open: boolean) {
    setPanelOpen(open)
    if (isPhone()) return
    try { localStorage.setItem(PANEL_PREF_KEY, open ? '1' : '0') } catch { /* storage blocked */ }
  }

  useEffect(() => {
    let cancelled = false
    setDetail(null)
    setDetailLoading(true)
    setReplyTo(null)
    setPending([])
    stickToBottom.current = true
    ;(async () => {
      await loadDetail()
      if (cancelled) return
      setDetailLoading(false)
      fetch(`/api/instagram/conversations/${conversationId}`, { method: 'PATCH' }).catch(() => {})
      onConversationUpdate()
    })()
    return () => { cancelled = true }
  }, [conversationId])

  // Presence heartbeat while the rep is actually on this thread — src/lib/meta-dm.ts then skips the
  // bell + phone push for each DM in it (same as WhatsApp, src/lib/use-chat-presence.ts).
  useChatPresence(conversationId)

  // Realtime: page.tsx re-dispatches the server's 'chat' SSE topic as 'chat-changed' the moment a
  // DM lands (webhook or the Messenger poller), so new messages show without waiting on a poll.
  // The slow poll is only a safety net for a dropped SSE connection.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = () => { clearTimeout(timer); timer = setTimeout(loadDetail, 150) }
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    window.addEventListener('chat-changed', refresh)
    document.addEventListener('visibilitychange', onVisible)
    const poll = setInterval(loadDetail, 10_000)
    return () => {
      clearTimeout(timer); clearInterval(poll)
      window.removeEventListener('chat-changed', refresh)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [loadDetail])

  // Grow the composer with its content (up to max-h) — Enter adds a new line.
  useLayoutEffect(() => {
    const el = composerRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [draft])

  // Follow new messages only when the rep is already at the bottom (or just sent one) —
  // never yank them away from older messages they're reading.
  const lastId = thread[thread.length - 1]?.id
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
  }, [lastId, thread.length, detailLoading])
  function onScroll() {
    const el = scrollRef.current
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
  }

  function addPending(payload: SendPayload, extra?: Partial<PendingMessage>): string {
    const id = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const quoted = payload.replyToId ? thread.find(m => m.id === payload.replyToId) : null
    stickToBottom.current = true
    setPending(p => [...p, {
      id, direction: 'OUT', body: payload.body ?? null, mediaUrl: payload.mediaUrl ?? null, mediaType: payload.mediaType ?? null,
      status: 'PENDING', createdAt: new Date().toISOString(), errorMessage: null, sentByName: null,
      replyTo: quoted ? { id: quoted.id, body: quoted.body, direction: quoted.direction, mediaType: quoted.mediaType } : null,
      match: { body: payload.body ?? null, mediaUrl: payload.mediaUrl ?? null },
      ...extra,
    }])
    return id
  }

  async function postMessage(payload: SendPayload, tempId: string) {
    const fail = (error: string) => {
      setPending(p => p.map(m => m.id === tempId ? { ...m, status: 'FAILED', errorMessage: error, retry: payload, uploading: false } : m))
    }
    let res: Response
    try {
      res = await fetch(`/api/instagram/conversations/${conversationId}/messages`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      })
    } catch {
      return fail('No connection — message not sent')
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data?.message) return fail(data?.error ?? 'Failed to send message')
    stickToBottom.current = true
    // Upsert by id — a refresh may already have brought this row in while Meta was answering.
    setDetail(prev => prev ? {
      ...prev,
      messages: prev.messages.some(m => m.id === data.message.id)
        ? prev.messages.map(m => m.id === data.message.id ? data.message : m)
        : [...prev.messages, data.message],
    } : prev)
    setPending(p => p.filter(m => m.id !== tempId))
    onConversationUpdate()
  }

  function sendMessage() {
    const text = draft.trim()
    if (!text || !canReply) return
    const payload: SendPayload = { body: text, replyToId: replyTo?.id }
    const tempId = addPending(payload)
    setDraft('')
    setReplyTo(null)
    postMessage(payload, tempId)
  }

  function retry(m: PendingMessage) {
    if (!m.retry) return
    setPending(p => p.filter(x => x.id !== m.id))
    postMessage(m.retry, addPending(m.retry))
  }

  async function handleFilePicked(file: File) {
    if (!canReply) return
    const replyToId = replyTo?.id
    setReplyTo(null)
    const previewUrl = URL.createObjectURL(file)
    const tempId = addPending({ mediaType: file.type, replyToId }, { mediaUrl: previewUrl, match: null, uploading: true })
    let url: string
    try {
      url = (await uploadToR2('/api/instagram/upload', `instagram/${conversationId}/${Date.now()}-${file.name}`, file)).url
    } catch (e) {
      console.error(e)
      setPending(p => p.map(m => m.id === tempId ? { ...m, status: 'FAILED', uploading: false, errorMessage: 'Upload failed — pick the file again' } : m))
      return
    }
    const payload: SendPayload = { mediaUrl: url, mediaType: file.type, replyToId }
    setPending(p => p.map(m => m.id === tempId ? { ...m, uploading: false, match: { body: null, mediaUrl: url } } : m))
    await postMessage(payload, tempId)
  }

  return (
    <div className="flex-1 flex min-w-0 min-h-0">
    <div className="flex-1 flex flex-col min-w-0 bg-card">
      <div className="px-3 md:px-5 py-3 border-b bg-card flex items-center gap-3 shrink-0">
        {onBack && (
          <button onClick={onBack} title="Back to chats" className="md:hidden -ml-1 h-8 w-8 shrink-0 rounded-full flex items-center justify-center hover:bg-muted">
            <ArrowLeft className="h-5 w-5" />
          </button>
        )}
        <Avatar>
          {detail?.profilePicUrl && <AvatarImage src={detail.profilePicUrl} alt={contactName} />}
          <AvatarFallback className="text-xs font-semibold bg-muted">{initials(chatDisplayName(detail?.lead?.name, detail?.displayName ?? '') || null, detail?.igUsername ?? null)}</AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold truncate">{contactName}</p>
          <p className="text-xs text-muted-foreground">
            {isMessenger ? 'Facebook Messenger' : detail?.igUsername && detail.displayName ? `@${detail.igUsername} · Instagram` : 'Instagram'}
          </p>
        </div>
        {detail?.lead && (
          <span className={`shrink-0 text-[11px] font-medium rounded-full px-2 py-0.5 ${LEAD_STAGE_COLOR[detail.lead.stage]}`} title="Lead stage">
            {LEAD_STAGE_LABEL[detail.lead.stage]}
          </span>
        )}
        {(detail?.brand || detail?.ourAccountUsername) && (
          <p className="hidden sm:block text-xs text-muted-foreground shrink-0">
            To: <span className="font-medium text-foreground">{detail.brand ? WHATSAPP_BRAND_LABELS[detail.brand] : `@${detail.ourAccountUsername}`}</span>
          </p>
        )}
        {detail && isAdmin && (
          <Select value={detail.assignedToId ?? UNASSIGNED} onValueChange={v => assignTo(v === UNASSIGNED ? null : v)} disabled={assigning}>
            <SelectTrigger aria-label="Sales rep handling this chat" title="Sales rep handling this chat"
              className={`h-8 w-36 md:w-48 shrink-0 text-xs ${detail.assignedToId ? '' : 'border-warning text-warning'}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={UNASSIGNED}>Unassigned</SelectItem>
              {/* Keep the current holder selectable even if they've since lost the SALES role. */}
              {detail.assignedTo && !salesUsers.some(u => u.id === detail.assignedToId) && (
                <SelectItem value={detail.assignedTo.id}>{detail.assignedTo.name ?? detail.assignedTo.email}</SelectItem>
              )}
              {salesUsers.map(u => <SelectItem key={u.id} value={u.id}>{u.name ?? u.email}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        {!panelOpen && (
          <button type="button" onClick={() => togglePanel(true)} title="Show lead" aria-label="Show lead"
            className="h-8 w-8 shrink-0 rounded-full flex items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground">
            <PanelRight className="h-4 w-4" />
          </button>
        )}
      </div>

      {detail && !isAdmin && detail.assignedToId === null && (
        <div className="px-5 py-2 bg-warning/10 border-b text-xs flex items-center justify-between gap-2 shrink-0">
          <span className="text-warning">No sales rep is handling this chat yet. Take it to add it to your list (replying also takes it automatically).</span>
          <Button size="sm" variant="outline" className="h-7 shrink-0" loading={assigning} onClick={() => session?.user?.id && assignTo(session.user.id)}>
            {!assigning && <UserPlus className="size-3.5" />} Take chat
          </Button>
        </div>
      )}

      <div ref={scrollRef} onScroll={onScroll} className="flex-1 overflow-y-auto px-3 md:px-6 py-4 space-y-2.5">
        {detailLoading ? (
          <div className="flex flex-col items-center gap-2 pt-10 text-xs text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" />Loading messages…
          </div>
        ) : thread.map(m => {
          const isPending = 'match' in m
          const failed = m.status === 'FAILED'
          // Blob preview of an image still uploading from this browser.
          const rawUrl: string | null = m.mediaUrl
          const mediaSrc = (isPending && rawUrl?.startsWith('blob:')) || isHttpUrl(rawUrl) ? rawUrl : null
          // Reply to one of our stories: label, then the story itself, then their text (src/lib/meta-dm.ts).
          const storyReply = m.direction === 'IN' && !!m.body?.startsWith(STORY_REPLY_LABEL)
          const bodyText = storyReply ? m.body!.slice(STORY_REPLY_LABEL.length).replace(/^\n/, '') : m.body
          const legacyReaction = !isPending && !m.mediaType && !m.replyTo ? m.body?.match(LEGACY_REACTION)?.[1] : undefined
          if (legacyReaction) return (
            <p key={m.id} className={`text-[11px] text-muted-foreground px-1 ${m.direction === 'OUT' ? 'text-right' : ''}`}>
              {m.direction === 'OUT' ? 'You' : contactName} reacted {legacyReaction} to a message · <span className="tabular-nums">{formatDate(m.createdAt, 'datetime')}</span>
            </p>
          )
          const reactions = [m.reactionIn, m.reactionOut].filter(Boolean) as string[]
          return (
          <div key={m.id} data-msg-id={m.id} className={`group flex items-center gap-1.5 ${m.direction === 'OUT' ? 'justify-end' : 'justify-start'} ${flashRowClass(highlightId === m.id)}`}>
            {m.direction === 'OUT' && !isPending && (
              <button onClick={() => setReplyTo(m)} title="Reply"
                className="opacity-0 group-hover:opacity-100 text-muted-foreground hover:text-foreground transition-opacity shrink-0">
                <Reply className="h-3.5 w-3.5" />
              </button>
            )}
            <div className={`max-w-[65%] flex flex-col ${m.direction === 'OUT' ? 'items-end' : 'items-start'}`}>
            <div className={`rounded-3xl px-4 py-2 text-sm ${flashBubbleClass(highlightId === m.id)} ${m.direction === 'OUT' ? 'text-white' : 'bg-muted text-foreground'} ${failed ? 'opacity-60' : m.status === 'PENDING' ? 'opacity-75' : ''}`}
              style={m.direction === 'OUT' ? { backgroundColor: accent } : undefined}>
              {m.replyTo && (
                <button type="button" title="Go to the original message"
                  onClick={() => { if (!jump(m.replyTo!.id)) toast.info('The original message is not in this chat') }}
                  className={`block w-full text-left rounded-2xl px-3 py-1.5 mb-1.5 border-l-2 text-xs cursor-pointer ${m.direction === 'OUT' ? 'bg-black/15 hover:bg-black/25 border-white/50 text-white/80' : 'bg-foreground/5 hover:bg-foreground/10 border-[#3897F0] text-muted-foreground'}`}>
                  <p className="font-medium">{m.replyTo.direction === 'OUT' ? 'You' : contactName}</p>
                  <p className="truncate">{quoteSnippet(m.replyTo)}</p>
                </button>
              )}
              {storyReply && (
                <p className="flex items-center gap-1 text-xs text-muted-foreground mb-1 pl-2 border-l-2 border-[#3897F0]">Replied to your story</p>
              )}
              {mediaSrc && (
                m.mediaType?.startsWith('image/')
                  ? <a href={mediaSrc} target="_blank" rel="noopener noreferrer"><img src={mediaSrc} alt={storyReply ? 'Story' : 'Attachment'} className={`rounded-2xl mb-1 w-full object-cover ${storyReply ? 'max-h-64 max-w-[160px]' : 'max-h-80 max-w-[280px]'}`} /></a>
                  : m.mediaType?.startsWith('video/')
                    ? <video src={mediaSrc} controls playsInline preload="metadata" className={`rounded-2xl mb-1 w-full bg-black ${storyReply ? 'max-h-64 max-w-[160px]' : 'max-h-80 max-w-[280px]'}`} />
                    : m.mediaType?.startsWith('audio/')
                      ? <audio src={mediaSrc} controls className="mb-1 max-w-[260px]" />
                      : <a href={mediaSrc} target="_blank" rel="noopener noreferrer" className="underline text-xs">Attachment</a>
              )}
              {!mediaSrc && m.mediaType && m.direction === 'IN' && !m.errorMessage && (
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" />Loading {storyReply ? 'story' : 'attachment'}…</p>
              )}
              {bodyText && <p className="whitespace-pre-wrap break-words"><ChatText text={bodyText} /></p>}
            </div>
            {/* Reactions sit on the bubble's lower edge, like Instagram. */}
            {reactions.length > 0 && (
              <span className="relative z-10 -mt-2 mx-3 rounded-full bg-card border shadow-sm px-1.5 text-sm leading-5 select-none"
                title={[m.reactionIn && `${contactName} reacted ${m.reactionIn}`, m.reactionOut && `You reacted ${m.reactionOut}`].filter(Boolean).join(' · ')}>
                {reactions.join('')}
              </span>
            )}
            {failed ? (
              <p className="flex items-center gap-1 text-[10px] text-destructive mt-0.5 px-1">
                <span className="inline-flex items-center gap-1 cursor-help" title={m.errorMessage ?? undefined}><AlertCircle className="h-3 w-3 shrink-0" />Not sent</span>
                {isPending && m.retry && (
                  <button type="button" onClick={() => retry(m)} className="inline-flex items-center gap-0.5 font-medium underline ml-1">
                    <RotateCcw className="h-2.5 w-2.5" />Retry
                  </button>
                )}
                {isPending && (
                  <button type="button" onClick={() => setPending(p => p.filter(x => x.id !== m.id))} title="Dismiss" aria-label="Dismiss" className="ml-1 hover:text-foreground">
                    <X className="h-3 w-3" />
                  </button>
                )}
              </p>
            ) : m.status === 'PENDING' ? (
              <p className="flex items-center gap-1 text-[10px] text-muted-foreground mt-0.5 px-1">
                <Loader2 className="h-3 w-3 animate-spin" />{isPending && m.uploading ? 'Uploading…' : 'Sending…'}
              </p>
            ) : (
              <>
                {/* Date + time right under every bubble (plus who sent it / Seen on ours). */}
                <p className="text-[10px] text-muted-foreground mt-0.5 px-1 tabular-nums">
                  {formatDate(m.createdAt, 'datetime')}
                  {m.direction === 'OUT' && m.sentByName ? ` · ${m.sentByName}` : ''}
                  {m.direction === 'OUT' && m.status === 'READ' ? ' · Seen' : ''}
                </p>
                {m.direction === 'IN' && m.errorMessage && (
                  <p className="text-[11px] text-muted-foreground px-1">{m.errorMessage}</p>
                )}
              </>
            )}
            </div>
            {m.direction === 'IN' && (
              <button onClick={() => setReplyTo(m)} title="Reply"
                className="opacity-0 group-hover:opacity-100 text-muted-foreground hover:text-foreground transition-opacity shrink-0">
                <Reply className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          )
        })}
      </div>

      <div className="border-t bg-card shrink-0">
        {/* One banner at a time: a closed window explains every failure, so it replaces the send error. */}
        {!canReply ? (
          <div className="mx-3 mt-2.5 flex items-start gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <Clock className="h-3.5 w-3.5 shrink-0 mt-px" />
            <span>
              {isComment
                ? <>This is a <b className="font-semibold">public comment</b> on {isMessenger ? 'a Facebook post or ad, not a Messenger message' : 'an Instagram post or ad, not a direct message'}. The ERP can&apos;t reply to comments yet. Reply to it in{' '}
                    <a href="https://business.facebook.com/latest/inbox/all" target="_blank" rel="noopener noreferrer" className="font-semibold underline">Meta Business Suite</a>, under Comments{isMessenger ? '' : ', or in the Instagram app'}.</>
                : replyWindow === 'imported'
                ? 'This chat was copied in from Freshchat, not received through Meta, so it can\'t be replied to from the ERP. It can be answered here once the customer messages the Page again.'
                : <>Reply window closed — the customer last messaged {detail?.lastInboundAt ? <>on <b className="font-semibold">{formatDate(detail.lastInboundAt, 'datetime')}</b></> : 'more than 7 days ago'}. Meta only allows replies up to 7 days after their last message, so wait for them to message again.</>}
            </span>
          </div>
        ) : showSendError && sendError ? (
          <div className="mx-3 mt-2.5 flex items-start gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive" title={sendError}>
            <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-px" />
            <span>{friendlySendError(sendError, isMessenger)}</span>
          </div>
        ) : commentState === 'needs-private-reply' ? (
          <div className="mx-3 mt-2.5 flex items-start gap-2 rounded-lg bg-primary/10 px-3 py-2 text-xs text-primary">
            <MessageSquareReply className="h-3.5 w-3.5 shrink-0 mt-px" />
            <span>
              <b className="font-semibold">{contactName}</b> commented on your Facebook post but hasn't messaged the Page. Your next message is sent as a <b className="font-semibold">private reply</b> to that comment — Facebook allows only <b className="font-semibold">one</b>, <b className="font-semibold">text only</b>, within 7 days of the comment. End it with a question so they reply; the chat continues normally once they do.
            </span>
          </div>
        ) : commentState === 'awaiting-answer' ? (
          <div className="mx-3 mt-2.5 flex items-start gap-2 rounded-lg bg-warning/10 px-3 py-2 text-xs text-warning">
            <Clock className="h-3.5 w-3.5 shrink-0 mt-px" />
            <span>Private reply sent to <b className="font-semibold">{contactName}</b>'s comment. Facebook won't deliver another message until they answer in Messenger.</span>
          </div>
        ) : replyWindow === 'tagged' && (
          <p className="flex items-center gap-1.5 px-4 pt-2 text-xs text-warning">
            <Clock className="h-3.5 w-3.5 shrink-0" />
            Customer's last message was over 24h ago — replies are sent as Human Agent (allowed up to 7 days after it).
          </p>
        )}
        {replyTo && canReply && (
          <div className="flex items-center gap-2 px-3 pt-2.5">
            <div className="flex-1 min-w-0 flex items-center gap-2 bg-muted/60 rounded-2xl px-3 py-1.5 border-l-2" style={{ borderColor: accent }}>
              <div className="min-w-0">
                <p className="text-xs font-medium">Replying to {replyTo.direction === 'OUT' ? 'yourself' : contactName}</p>
                <p className="text-xs text-muted-foreground truncate">{quoteSnippet(replyTo)}</p>
              </div>
            </div>
            <button onClick={() => setReplyTo(null)} className="text-muted-foreground hover:text-foreground shrink-0">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        <div className="p-3 flex items-end gap-2">
          <input ref={fileInputRef} type="file" accept="image/*,video/*" className="hidden"
            onChange={e => { const f = e.target.files?.[0]; if (f) handleFilePicked(f); e.target.value = '' }} />
          <button onClick={() => fileInputRef.current?.click()} disabled={!canReply} title="Send photo or video" aria-label="Send photo or video"
            className="h-10 w-9 shrink-0 rounded-full flex items-center justify-center text-muted-foreground hover:bg-muted transition-colors disabled:opacity-40 disabled:pointer-events-none">
            <ImageIcon className="h-4 w-4" />
          </button>
          <textarea
            ref={composerRef}
            rows={1}
            disabled={!canReply}
            aria-label="Message"
            className="flex-1 min-h-10 max-h-36 resize-none rounded-2xl border px-4 py-2.5 text-sm leading-5 focus:outline-none focus:ring-1 disabled:bg-muted/50 disabled:cursor-not-allowed"
            style={{ '--tw-ring-color': accent } as React.CSSProperties}
            placeholder={canReply ? 'Message… (Ctrl+Enter to send)' : isComment ? 'Reply to this comment in Meta Business Suite' : "Can't reply until the customer messages again"}
            value={draft}
            onChange={e => setDraft(e.target.value)}
            // Enter = new line; Ctrl/Cmd+Enter sends (or the Send button).
            onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); sendMessage() } }}
          />
          {draft.trim() && canReply ? (
            <button onClick={sendMessage} className="h-10 text-sm font-semibold shrink-0" style={{ color: accent }}>
              Send
            </button>
          ) : (
            <Heart className="h-6 w-6 my-2 text-muted-foreground shrink-0" />
          )}
        </div>
      </div>
    </div>
    {panelOpen && (
      <aside className="fixed inset-0 z-40 md:static md:z-auto w-full md:w-80 shrink-0 md:border-l bg-card flex flex-col min-h-0">
        <div className="px-4 h-[57px] border-b flex items-center justify-between shrink-0">
          <p className="text-sm font-semibold">Lead</p>
          <button type="button" onClick={() => togglePanel(false)} title="Hide panel" aria-label="Hide panel"
            className="h-8 w-8 -mr-2 rounded-md flex items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-4">
          {detail ? (
            <div className="space-y-5">
              {/* A DM from an agent / supplier — connect it to them (saved on their contacts) */}
              <ChatVendorLink key={conversationId} channel="instagram" conversationId={conversationId} compact
                onChanged={() => { loadDetail(); onConversationUpdate() }} />
              <ChatLeadSection channel="instagram" conversationId={conversationId} leadId={detail.leadId} assignedToId={detail.assignedToId}
                onChanged={() => { loadDetail(); onConversationUpdate() }} />
            </div>
          ) : (
            <div className="flex justify-center pt-8"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
          )}
        </div>
      </aside>
    )}
    </div>
  )
}
