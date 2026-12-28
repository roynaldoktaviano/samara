'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { toast } from 'sonner'
import { useSession } from 'next-auth/react'
import { canMarkChatRead } from '@/lib/chat-read'
import { chatInboxRole } from '@/lib/role-utils'
import { useFileDrop } from '@/hooks/useFileDrop'
import {
  Search, Send, Loader2, Mail, Paperclip, X, Star, Pencil, ArrowLeft, Inbox,
  Reply, Forward, Trash2, ChevronLeft, ChevronRight, Plus, PanelRight, Archive, ArchiveRestore, Undo2, Save,
  Check, CheckCheck,
} from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { isHttpUrl } from '@/lib/url-safety'
import { formatDate } from '@/lib/format'
import EmailComposer, { SignaturePreview, EMAIL_BODY_CLASSES, type ComposerValue } from './EmailComposer'
import { fileNameFromUrl, FileTypeIcon, useAttachmentUploads, PendingAttachments, DropOverlay, notifyLinkedFiles } from './attachments'
import ChatLeadSection, { CHAT_LEAD_PANEL_KEY } from '@/components/chat/ChatLeadSection'
import ChatVendorLink from '@/components/chat/ChatVendorLink'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { DraftSaver, draftStatusLabel, type DraftStatus } from './draft-saver'
import { InboundEmailFrame } from './InboundEmailFrame'
import { parseEmailList, MAX_EMAIL_LIST } from '@/lib/email-list'
import { EMAIL_CATEGORIES, EMAIL_CATEGORY_COLOR, EMAIL_CATEGORY_LABEL, NO_LEAD_EMAIL_CATEGORIES, type EmailCategory } from '@/lib/email-category'

const ACCENT = 'var(--info)'
const EMPTY_DRAFT: ComposerValue = { html: '', text: '', isEmpty: true }

interface ConversationSummary {
  id: string
  fromEmail: string
  fromName: string | null
  subject: string
  lastMessageAt: string
  lastMessagePreview: string | null
  unreadCount: number
  starred: boolean
  messageCount: number
  hasReply: boolean
  // The contact has written at least once — a thread we started only reaches the Inbox once they reply
  hasInbound: boolean
  // Our side wrote last and the contact hasn't answered since — when our first unanswered email went out
  awaitingSince: string | null
  archivedAt: string | null
  trashedAt: string | null
  // What the thread is (Lead / Guest / Vendor / Internal / Spam) — null = not sorted yet
  category: EmailCategory | null
  // Agent / Supplier the thread is linked to (Vendor / Agent threads)
  vendorName?: string | null
  attachmentUrls: string[]
  assignedTo: { id: string; name: string | null } | null
}
interface Message {
  id: string
  direction: 'IN' | 'OUT'
  body: string | null
  bodyHtml?: string | null
  signatureHtml?: string | null
  attachmentUrls: string[]
  cc?: string[]
  bcc?: string[]
  status: 'PENDING' | 'SENT' | 'DELIVERED' | 'FAILED'
  sentByName: string | null
  createdAt: string
  // Open tracking (src/lib/email-open-tracking.ts): null = sent without the pixel, unknown
  openCount?: number | null
  openedAt?: string | null
  lastOpenedAt?: string | null
}
interface ConversationDetail extends Omit<ConversationSummary, 'messageCount' | 'hasReply' | 'hasInbound' | 'awaitingSince' | 'attachmentUrls'> {
  messages: Message[]
  // Lead with the sender's address (src/lib/email-inbox-lead.ts), edited in the panel beside the thread
  leadId: string | null
  // The signed-in user's own saved reply on this thread (reopened in the reply box)
  draft: { id: string; bodyHtml: string | null; attachmentUrls: string[] } | null
}
/** A saved draft (always the signed-in user's own) — a reply on a thread, or a new message / forward. */
interface DraftRow {
  id: string
  conversationId: string | null
  toEmail: string | null
  toName: string | null
  subject: string | null
  bodyHtml: string | null
  bodyText: string | null
  attachmentUrls: string[]
  updatedAt: string
  conversation: { id: string; subject: string; fromEmail: string; fromName: string | null; unreadCount: number; assignedToId: string | null } | null
}
type Folder = 'inbox' | 'unread' | 'starred' | 'sent' | 'awaiting' | 'drafts' | 'archived' | 'trash'
type Sort = 'newest' | 'oldest'

// Views over the same thread list, Gmail-style: Inbox = threads the contact has written in (an
// email we sent stays in Sent only until they reply), Sent = threads we've written in, Archived /
// Trash = threads put away with Archive / Delete (a new inbound email brings them back to Inbox).
// Awaiting reply = guest/lead threads where we wrote last and they haven't answered — the
// follow-up list (vendor / internal / spam threads left out).
const FOLDERS: { key: Folder; label: string }[] = [
  { key: 'inbox', label: 'Inbox' },
  { key: 'unread', label: 'Unread' },
  { key: 'starred', label: 'Starred' },
  { key: 'sent', label: 'Sent' },
  { key: 'awaiting', label: 'Awaiting reply' },
  { key: 'drafts', label: 'Drafts' },
  { key: 'archived', label: 'Archived' },
  { key: 'trash', label: 'Trash' },
]
function inFolder(c: Pick<ConversationSummary, 'unreadCount' | 'starred' | 'hasReply' | 'hasInbound' | 'awaitingSince' | 'category' | 'archivedAt' | 'trashedAt'>, f: Folder) {
  if (f === 'trash') return !!c.trashedAt
  if (c.trashedAt) return false
  switch (f) {
    case 'inbox': return c.hasInbound && !c.archivedAt
    case 'unread': return c.unreadCount > 0
    case 'starred': return c.starred
    case 'sent': return c.hasReply
    case 'awaiting': return !!c.awaitingSince && !c.archivedAt && !(c.category && NO_LEAD_EMAIL_CATEGORIES.includes(c.category))
    case 'archived': return !!c.archivedAt
    case 'drafts': return false // drafts are listed from their own rows, not the thread list
  }
}

const iconBtn = 'size-8 text-muted-foreground hover:text-foreground'

/** "Waiting 4d" — how long since our first unanswered email; amber from 3 days, when a nudge is due. */
function WaitingPill({ since }: { since: string }) {
  const hours = Math.max(0, (Date.now() - new Date(since).getTime()) / 3_600_000)
  const label = hours < 1 ? '<1h' : hours < 24 ? `${Math.floor(hours)}h` : `${Math.floor(hours / 24)}d`
  const due = hours >= 72
  return (
    <span title={`No reply since ${new Date(since).toLocaleString()}`}
      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${due ? 'bg-warning/15 text-warning' : 'bg-muted text-muted-foreground'}`}>
      Waiting {label}
    </span>
  )
}

// Gmail-like letter avatars: a stable color per address
const AVATAR_COLORS = ['#e8453c', '#f4511e', '#f6bf26', '#33b679', '#0b8043', '#039be5', '#3f51b5', '#7986cb', '#8e24aa', '#d81b60', '#616161', '#795548']
function avatarColor(key: string) {
  let h = 0
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0
  return AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length]
}
function LetterAvatar({ name, email, size = 40 }: { name: string | null; email: string; size?: number }) {
  const letter = (name?.trim() || email).charAt(0).toUpperCase()
  return (
    <span className="shrink-0 rounded-full flex items-center justify-center text-white font-medium select-none"
      style={{ width: size, height: size, fontSize: size * 0.45, backgroundColor: avatarColor(email.toLowerCase()) }}>
      {letter}
    </span>
  )
}

/** Small, non-interactive chip for the thread list rows. */
function AttachmentChip({ url }: { url: string }) {
  const name = fileNameFromUrl(url)
  return (
    <span className="flex items-center gap-1 rounded-md border bg-card px-2 py-1 text-[11px] text-foreground/70 max-w-[150px]">
      <FileTypeIcon name={name} className="h-3 w-3 shrink-0 text-muted-foreground" />
      <span className="truncate">{name}</span>
    </span>
  )
}
/** Attachment row inside an opened message. */
function AttachmentFile({ url }: { url: string }) {
  const name = fileNameFromUrl(url)
  const ext = name.includes('.') ? name.split('.').pop()!.toUpperCase() : 'FILE'
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="group flex items-center gap-3 max-w-[260px]">
      <span className="h-10 w-10 shrink-0 rounded-full bg-muted group-hover:bg-accent flex items-center justify-center text-muted-foreground transition-colors">
        <FileTypeIcon name={name} className="h-4 w-4" />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-sm text-foreground group-hover:underline">{name}</span>
        <span className="block text-[11px] text-muted-foreground">{ext}</span>
      </span>
    </a>
  )
}
function downloadAll(urls: string[]) {
  for (const url of urls) {
    const a = document.createElement('a')
    a.href = url
    a.target = '_blank'
    a.rel = 'noopener noreferrer'
    a.download = fileNameFromUrl(url)
    a.click()
  }
}

function fmtListTime(iso: string) {
  const d = new Date(iso)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return formatDate(d, 'time')
  if (d.getFullYear() === now.getFullYear()) return formatDate(d, 'short')
  return formatDate(d)
}
// Quoted header inside forwarded/replied email bodies — leaves the UI, so it keeps its own format.
function fmtDateTime(iso: string) {
  return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
}

export default function EmailInboxPage({ initialConversationId }: { initialConversationId?: string } = {}) {
  const confirm = useConfirm()
  const [conversations, setConversations] = useState<ConversationSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [folder, setFolder] = useState<Folder>('inbox')
  const [sort, setSort] = useState<Sort>('newest')
  const [activeId, setActiveId] = useState<string | null>(null)
  const [detail, setDetail] = useState<ConversationDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [draft, setDraft] = useState<ComposerValue>(EMPTY_DRAFT)
  const [draftKey, setDraftKey] = useState(0)
  const [sending, setSending] = useState(false)
  const [compose, setCompose] = useState<{ open: boolean; key: number; initial?: ComposeInitial }>({ open: false, key: 0 })
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [replyOpen, setReplyOpen] = useState(false)
  // Reply Cc / Bcc (not kept in drafts) — hidden until "Cc / Bcc" is clicked
  const [replyCc, setReplyCc] = useState('')
  const [replyBcc, setReplyBcc] = useState('')
  const [replyShowCc, setReplyShowCc] = useState(false)
  const resetReplyCc = () => { setReplyCc(''); setReplyBcc(''); setReplyShowCc(false) }
  // Lead panel on the right, as beside WA/IG chats (same remembered open/closed pref). Below lg it
  // covers the screen (the list + thread leave no room for it), so it starts closed there.
  const isNarrow = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches
  const [panelOpen, setPanelOpen] = useState(() => {
    if (isNarrow()) return false
    try { return localStorage.getItem(CHAT_LEAD_PANEL_KEY) !== '0' } catch { return true }
  })
  function togglePanel(open: boolean) {
    setPanelOpen(open)
    if (isNarrow()) return
    try { localStorage.setItem(CHAT_LEAD_PANEL_KEY, open ? '1' : '0') } catch { /* storage blocked */ }
  }
  const { data: session } = useSession()
  const myName = session?.user?.name ?? session?.user?.email ?? 'Me'
  const myId = session?.user?.id
  // Only ADMIN gets every rep's threads from the API (emailConversationScope), so only they get
  // the owner filter — it starts on their own mail and can switch to any sales rep / all.
  const isAdmin = chatInboxRole((session?.user as { role?: string } | undefined)?.role) === 'ADMIN'
  const [ownerFilter, setOwnerFilter] = useState<string>('me')
  const [salesUsers, setSalesUsers] = useState<{ id: string; name: string | null; email: string }[]>([])
  useEffect(() => {
    if (!isAdmin) return
    fetch('/api/users')
      .then(r => r.ok ? r.json() : [])
      .then((users: { id: string; name: string | null; email: string; role: string }[]) => setSalesUsers(users.filter(u => u.role === 'SALES')))
      .catch(() => {})
  }, [isAdmin])
  // Drafts: auto-saved while typing (draft-saver.ts) and listed under the Drafts folder.
  const [drafts, setDrafts] = useState<DraftRow[]>([])
  const loadDrafts = useCallback(async () => {
    const res = await fetch('/api/email-inbox/drafts').catch(() => null)
    if (res?.ok) setDrafts(await res.json())
  }, [])
  useEffect(() => { loadDrafts() }, [loadDrafts])
  // The reply box's saver belongs to the open thread; replaced (after a final save) on switching.
  const replySaver = useRef<DraftSaver | null>(null)
  const [replyDraftStatus, setReplyDraftStatus] = useState<DraftStatus>('idle')
  // What the reply box opens with — the saved draft, or empty
  const [replyInitialHtml, setReplyInitialHtml] = useState('')
  // Reply content as the editor last loaded it; only changes after that are saved. Null until the
  // (re)mounted editor reports its content.
  const replyBaseline = useRef<{ html: string; att: string } | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const replyFiles = useAttachmentUploads(`email-inbox/${activeId ?? 'compose'}`)
  const pendingAttachments = replyFiles.urls
  const setPendingAttachments = replyFiles.setUrls
  const uploading = replyFiles.uploading > 0
  const replyAttRef = useRef(pendingAttachments)
  replyAttRef.current = pendingAttachments
  // Files dropped anywhere on the open thread go into the reply (opening it if needed)
  const threadDrop = useFileDrop(files => { setReplyOpen(true); replyFiles.upload(files) }, !activeId)

  const loadConversations = useCallback(async () => {
    const res = await fetch('/api/email-inbox/conversations')
    if (res.ok) setConversations(await res.json())
    setLoading(false)
  }, [])

  // A refresh for a thread the rep has since navigated away from must not land on screen.
  const activeIdRef = useRef<string | null>(null)
  activeIdRef.current = activeId
  const loadDetail = useCallback(async (id: string): Promise<ConversationDetail | null> => {
    const res = await fetch(`/api/email-inbox/conversations/${id}`)
    if (!res.ok) return null
    const data = await res.json()
    if (activeIdRef.current === id) setDetail(data)
    return data
  }, [])

  useEffect(() => { loadConversations() }, [loadConversations])
  // Realtime: page.tsx re-dispatches the server's 'chat' SSE topic as 'chat-changed' the moment
  // an email lands (src/app/api/webhooks/email-inbox/route.ts) — list and open thread refresh
  // within ~1s. Bursts are coalesced; the slow polls are only a net for a dropped SSE connection.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        loadConversations()
        if (activeIdRef.current) loadDetail(activeIdRef.current)
      }, 200)
    }
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    window.addEventListener('chat-changed', refresh)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('chat-changed', refresh)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [loadConversations, loadDetail])
  useEffect(() => {
    const t = setInterval(loadConversations, 30000)
    return () => clearInterval(t)
  }, [loadConversations])
  useEffect(() => {
    if (!activeId) return
    const t = setInterval(() => loadDetail(activeId), 30000)
    return () => clearInterval(t)
  }, [activeId, loadDetail])
  useEffect(() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight }) }, [detail?.messages.length])
  // Reply opened from a message's header — bring the composer at the bottom into view
  useEffect(() => { if (replyOpen) scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' }) }, [replyOpen])

  // Deep-link from the unified inbox (src/components/chat/UnifiedInbox.tsx).
  const deepLinkConsumed = useRef(false)
  useEffect(() => {
    if (!initialConversationId || deepLinkConsumed.current || conversations.length === 0) return
    const target = conversations.find(c => c.id === initialConversationId)
    if (target) {
      deepLinkConsumed.current = true
      // Show the owner's list the linked thread lives in, so it isn't opened "outside" the list
      if (isAdmin) setOwnerFilter(!target.assignedTo ? 'unassigned' : target.assignedTo.id === myId ? 'me' : target.assignedTo.id)
      openConversation(target)
    }
  }, [initialConversationId, conversations])

  // Mobile shows the list and the open email as two full screens (same as Conversation › Chat),
  // so an open email gets a history entry — the phone's back gesture returns to the list
  // instead of leaving the ERP.
  const isMobile = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches
  useEffect(() => {
    const onPop = () => { setActiveId(null); setDetail(null) }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  async function openConversation(c: Pick<ConversationSummary, 'id' | 'unreadCount'> & { assignedTo?: ConversationSummary['assignedTo'] }) {
    if (isMobile() && !activeId) window.history.pushState({ emailThread: true }, '')
    const switching = c.id !== activeId || !replySaver.current
    const prevSaver = replySaver.current
    if (switching) {
      setExpanded(new Set()); setReplyOpen(false); replyFiles.reset(); setReplyInitialHtml(''); setReplyDraftStatus('idle'); resetReplyCc()
      replySaver.current = null
    }
    setActiveId(c.id)
    activeIdRef.current = c.id
    setDetailLoading(true)
    setDetail(null)
    // Finish saving the reply typed on the previous thread first, so coming back shows it
    if (switching) await prevSaver?.flush()
    const data = await loadDetail(c.id)
    if (switching && activeIdRef.current === c.id) {
      replySaver.current = new DraftSaver(data?.draft?.id ?? null, setReplyDraftStatus, loadDrafts)
      if (data?.draft) {
        // Pick the saved reply back up where it was left
        setReplyInitialHtml(data.draft.bodyHtml ?? '')
        replyFiles.setUrls(data.draft.attachmentUrls)
        setReplyDraftStatus('saved')
        setReplyOpen(true)
      }
    }
    setDetailLoading(false)
    // Only the rep holding the thread marks it read — an admin opening it leaves it unread (src/lib/chat-read.ts).
    if (c.unreadCount > 0 && canMarkChatRead(c.assignedTo?.id, session?.user?.id)) {
      fetch(`/api/email-inbox/conversations/${c.id}`, { method: 'PATCH' }).catch(() => {})
      setConversations(prev => prev.map(p => p.id === c.id ? { ...p, unreadCount: 0 } : p))
    }
  }

  async function toggleStar(id: string, starred: boolean) {
    setConversations(prev => prev.map(p => p.id === id ? { ...p, starred } : p))
    setDetail(prev => prev?.id === id ? { ...prev, starred } : prev)
    const res = await fetch(`/api/email-inbox/conversations/${id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ starred }),
    }).catch(() => null)
    if (!res?.ok) {
      toast.error('Failed to update star')
      setConversations(prev => prev.map(p => p.id === id ? { ...p, starred: !starred } : p))
      setDetail(prev => prev?.id === id ? { ...prev, starred: !starred } : prev)
    }
  }

  /** Archive / Delete (and their undo) — the row leaves the current folder straight away. */
  async function moveThread(id: string, change: { archived: boolean } | { trashed: boolean }, undoable = true) {
    const now = new Date().toISOString()
    const patch = 'archived' in change ? { archivedAt: change.archived ? now : null } : { trashedAt: change.trashed ? now : null }
    const before = conversations.find(c => c.id === id)
    setConversations(prev => prev.map(p => p.id === id ? { ...p, ...patch } : p))
    if (id === activeId && before && !inFolder({ ...before, ...patch }, folder)) closeThread()
    const res = await fetch(`/api/email-inbox/conversations/${id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change),
    }).catch(() => null)
    if (!res?.ok) {
      toast.error('Failed to update email')
      loadConversations()
      return
    }
    if (!undoable) return
    const label = 'archived' in change
      ? (change.archived ? 'Archived' : 'Moved to Inbox')
      : (change.trashed ? 'Moved to Trash' : 'Restored')
    const undo = 'archived' in change ? { archived: !change.archived } : { trashed: !change.trashed }
    toast.success(label, { action: { label: 'Undo', onClick: () => moveThread(id, undo, false) } })
  }

  async function sendReply() {
    if ((draft.isEmpty && pendingAttachments.length === 0) || !activeId) return
    const ccCheck = checkCcBcc(replyCc, replyBcc)
    if (ccCheck.error) { toast.error(ccCheck.error); return }
    setSending(true)
    const { text, html, isEmpty } = draft
    const attachments = pendingAttachments
    // No auto-save may land after this — the server deletes the thread's draft as it sends
    const saver = replySaver.current
    const pendingSave = saver?.cancel()
    replyBaseline.current = null
    setReplyInitialHtml(''); setDraftKey(k => k + 1); replyFiles.reset(); resetReplyCc()
    try {
      await pendingSave
      if (saver) saver.id = null
      setReplyDraftStatus('idle')
      const res = await fetch(`/api/email-inbox/conversations/${activeId}/messages`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: text, html: isEmpty ? '' : html, attachmentUrls: attachments, cc: ccCheck.cc, bcc: ccCheck.bcc }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok && data?.error) toast.error(data.error)
      if (data?.message) setDetail(prev => prev ? { ...prev, messages: [...prev.messages, data.message] } : prev)
      if (data?.providerError) toast.error(`Failed to send: ${data.providerError}`)
      else setReplyOpen(false)
      if (data?.smtpWarning) toast.warning(`Sent via backup server — your Zoho mailbox failed: ${data.smtpWarning}`)
      notifyLinkedFiles(data?.linkedFiles)
      await Promise.all([loadConversations(), loadDrafts()])
    } finally { setSending(false) }
  }

  function discardReply() {
    const hadDraft = !!replySaver.current?.id || replySaver.current?.hasPending
    void replySaver.current?.discard()
    replyBaseline.current = null
    setReplyInitialHtml('')
    setDraftKey(k => k + 1)
    replyFiles.reset()
    resetReplyCc()
    setReplyOpen(false)
    setReplyDraftStatus('idle')
    if (hadDraft) toast.success('Draft discarded')
  }

  /** "Save draft" — store the reply now and fold the box away; Reply picks it back up. */
  async function saveReplyDraft() {
    const saver = replySaver.current
    if (!saver || !activeId) return
    const blank = draft.isEmpty && pendingAttachments.length === 0
    saver.schedule({ conversationId: activeId, html: draft.isEmpty ? '' : draft.html, text: draft.text, attachmentUrls: pendingAttachments })
    await saver.flush()
    setReplyInitialHtml(blank ? '' : draft.html)
    setReplyOpen(false)
    if (!blank) toast.success('Draft saved')
  }

  // Auto-save the reply as it's typed (only real edits — not the content it was opened with)
  const replyMounted = replyOpen && !!activeId && !!detail && !detailLoading
  useEffect(() => { if (!replyMounted) replyBaseline.current = null }, [replyMounted])
  function onReplyChange(v: ComposerValue) {
    if (replyBaseline.current === null) replyBaseline.current = { html: v.html, att: replyAttRef.current.join('\n') }
    setDraft(v)
  }
  useEffect(() => {
    const b = replyBaseline.current
    if (!b || !activeId || !replySaver.current) return
    const att = pendingAttachments.join('\n')
    if (b.html === draft.html && b.att === att) return
    replyBaseline.current = { html: draft.html, att }
    replySaver.current.schedule({ conversationId: activeId, html: draft.isEmpty ? '' : draft.html, text: draft.text, attachmentUrls: pendingAttachments })
  }, [draft, pendingAttachments])
  // Leaving the page or closing the tab mid-reply still keeps it
  useEffect(() => {
    const save = () => { void replySaver.current?.flush() }
    window.addEventListener('pagehide', save)
    return () => { window.removeEventListener('pagehide', save); save() }
  }, [])

  function openDraft(d: DraftRow) {
    if (d.conversation) {
      if (d.conversation.id === activeId) { setReplyOpen(true); return }
      openConversation({ id: d.conversation.id, unreadCount: d.conversation.unreadCount, assignedTo: d.conversation.assignedToId ? { id: d.conversation.assignedToId, name: null } : null })
      return
    }
    setCompose(prev => ({
      open: true, key: prev.key + 1,
      initial: { kind: 'draft', draftId: d.id, to: d.toEmail ?? '', name: d.toName ?? '', subject: d.subject ?? '', html: d.bodyHtml ?? '', attachmentUrls: d.attachmentUrls.filter(isHttpUrl) },
    }))
  }

  async function deleteDraft(d: DraftRow) {
    if (d.conversationId && d.conversationId === activeId) { discardReply(); return }
    setDrafts(prev => prev.filter(x => x.id !== d.id))
    const res = await fetch(`/api/email-inbox/drafts/${d.id}`, { method: 'DELETE' }).catch(() => null)
    if (!res?.ok) { toast.error('Failed to discard draft'); loadDrafts(); return }
    toast.success('Draft discarded')
  }

  function openCompose() {
    setCompose(prev => ({ open: true, key: prev.key + 1 }))
  }
  /** "What is this email?" — Spam asks first, then goes to Trash (server side) with Undo. */
  async function setCategory(c: Pick<ConversationSummary, 'id' | 'category' | 'trashedAt' | 'fromName' | 'fromEmail'>, category: EmailCategory | null) {
    if (category === c.category) return
    if (category === 'SPAM') {
      const ok = await confirm({
        title: 'Mark as spam?',
        description: `“${c.fromName || c.fromEmail}” will be moved to Trash, and new emails from this sender will stay in Trash without a notification. You can restore it from Trash.`,
        confirmLabel: 'Mark as spam',
        destructive: true,
      })
      if (!ok) return
    }
    const prev = { category: c.category, trashedAt: c.trashedAt }
    const patch = { category, ...(category === 'SPAM' ? { trashedAt: new Date().toISOString() } : {}) }
    setConversations(list => list.map(p => p.id === c.id ? { ...p, ...patch } : p))
    setDetail(d => d?.id === c.id ? { ...d, ...patch } : d)
    const res = await fetch(`/api/email-inbox/conversations/${c.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ category }),
    }).catch(() => null)
    if (!res?.ok) { toast.error('Failed to update email'); loadConversations(); return }
    if (category !== 'SPAM') { toast.success(category ? `Marked as ${EMAIL_CATEGORY_LABEL[category]}` : 'Category cleared'); return }
    if (c.id === activeId && folder !== 'trash') closeThread()
    toast.success('Marked as spam — moved to Trash', {
      action: {
        label: 'Undo',
        onClick: async () => {
          await fetch(`/api/email-inbox/conversations/${c.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ category: prev.category }) }).catch(() => null)
          if (!prev.trashedAt) await fetch(`/api/email-inbox/conversations/${c.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: false }) }).catch(() => null)
          loadConversations()
        },
      },
    })
  }

  function closeThread() {
    void replySaver.current?.flush()
    if ((window.history.state as { emailThread?: boolean } | null)?.emailThread) window.history.back()
    else { setActiveId(null); setDetail(null) }
  }

  /** Gmail-style Forward of `msg` (default: the newest message): quoted header + body + its attachments. */
  function openForward(d: ConversationDetail, msg?: Message) {
    const last = msg ?? d.messages[d.messages.length - 1]
    if (!last) return
    const out = last.direction === 'OUT'
    const from = out ? (last.sentByName ?? 'Samara Yachting') : `${d.fromName ? `${d.fromName} ` : ''}&lt;${escapeHtml(d.fromEmail)}&gt;`
    // An inbound email's own HTML is a full document (newsletter tables etc.) the composer can't edit — forward its text
    const bodyHtml = (out && last.bodyHtml) || `<p>${escapeHtml(last.body ?? '').replace(/\n/g, '<br>')}</p>`
    const html =
      `<p></p><p>---------- Forwarded message ---------</p>` +
      `<p>From: <strong>${out ? escapeHtml(from) : from}</strong><br>Date: ${escapeHtml(fmtDateTime(last.createdAt))}<br>Subject: ${escapeHtml(d.subject)}<br>To: ${escapeHtml(out ? d.fromEmail : 'Samara Yachting')}</p><p></p>` +
      bodyHtml
    setCompose(prev => ({
      open: true, key: prev.key + 1,
      initial: { kind: 'forward', subject: /^fwd?:/i.test(d.subject) ? d.subject : `Fwd: ${d.subject}`, html, attachmentUrls: last.attachmentUrls.filter(isHttpUrl) },
    }))
  }

  // The editor's Cmd/Ctrl+Enter handler is bound once — always call the latest sendReply
  const sendReplyRef = useRef(sendReply)
  useEffect(() => { sendReplyRef.current = sendReply })

  const q = search.trim().toLowerCase()
  const ownerId = ownerFilter === 'me' ? myId : ownerFilter
  const owned = !isAdmin || ownerFilter === 'all' ? conversations
    : ownerFilter === 'unassigned' ? conversations.filter(c => !c.assignedTo)
    : conversations.filter(c => c.assignedTo?.id === ownerId)
  // Sales reps + anyone else who holds a thread (e.g. an admin who emailed a guest), A–Z
  const ownerOptions = (() => {
    const m = new Map<string, string>()
    for (const u of salesUsers) m.set(u.id, u.name ?? u.email)
    for (const c of conversations) if (c.assignedTo && !m.has(c.assignedTo.id)) m.set(c.assignedTo.id, c.assignedTo.name ?? '—')
    if (myId) m.delete(myId)
    return [...m].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
  })()
  const filtered = owned.filter(c =>
    inFolder(c, folder) &&
    (!q || (c.fromName ?? '').toLowerCase().includes(q) || c.fromEmail.toLowerCase().includes(q) ||
      c.subject.toLowerCase().includes(q) || (c.lastMessagePreview ?? '').toLowerCase().includes(q)))
  if (sort === 'oldest') filtered.reverse() // API returns newest first
  const unreadTotal = owned.filter(c => c.unreadCount > 0 && !c.trashedAt).length
  const folderCounts = Object.fromEntries(FOLDERS.map(f => [f.key, owned.filter(c => inFolder(c, f.key)).length])) as Record<Folder, number>
  folderCounts.drafts = drafts.length
  const draftThreadIds = new Set(drafts.map(d => d.conversationId).filter(Boolean))
  const filteredDrafts = drafts.filter(d => !q || [d.toEmail, d.toName, d.subject, d.bodyText, d.conversation?.fromEmail, d.conversation?.fromName, d.conversation?.subject]
    .some(v => (v ?? '').toLowerCase().includes(q)))
  const folderLabel = FOLDERS.find(f => f.key === folder)!.label
  const activeIndex = filtered.findIndex(c => c.id === activeId)

  return (
    // Mobile: edge-to-edge (cancels page.tsx's p-3) and fills the screen under the 3rem top bar.
    <div className="-m-3 sm:m-0 h-[calc(100dvh-3rem)] sm:h-[calc(100dvh-6rem)] flex sm:rounded-2xl sm:border overflow-hidden bg-card">
      {/* ── Thread list ── */}
      <div className={`relative w-full md:w-[340px] xl:w-[380px] shrink-0 md:border-r flex-col ${activeId ? 'hidden md:flex' : 'flex'}`}>
        <div className="px-4 md:px-5 pt-4 md:pt-5 pb-3 space-y-3">
          <div>
            <h2 className="text-2xl md:text-lg font-bold md:font-semibold tracking-tight md:tracking-normal leading-tight">{folderLabel}</h2>
            <p className="text-xs text-muted-foreground mt-0.5">{folder === 'drafts' ? `${filteredDrafts.length} Drafts` : `${filtered.length} Messages • ${unreadTotal} Unread`}</p>
          </div>
          <div className="flex gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input aria-label="Search emails" placeholder="Search" value={search} onChange={e => setSearch(e.target.value)}
                className="h-10 pl-9 pr-10 rounded-lg bg-muted dark:bg-muted border-transparent shadow-none focus-visible:bg-card" />
              {search && (
                <Button type="button" variant="ghost" size="icon" onClick={() => setSearch('')} aria-label="Clear search"
                  className="absolute right-1 top-1/2 -translate-y-1/2 size-8 text-muted-foreground hover:text-foreground">
                  <X className="h-4 w-4" />
                </Button>
              )}
            </div>
            <Button type="button" variant="secondary" size="icon" onClick={openCompose} title="New message" aria-label="New message"
              className="size-10 shrink-0 rounded-lg text-foreground/70">
              <Plus className="h-4 w-4" />
            </Button>
          </div>
          <div role="group" aria-label="Folders" className="flex flex-wrap gap-1.5">
            {FOLDERS.map(f => (
              <button key={f.key} type="button" aria-pressed={folder === f.key} onClick={() => setFolder(f.key)}
                className={`h-7 px-3 shrink-0 rounded-full text-xs font-medium transition-colors ${folder === f.key ? 'text-info-foreground' : 'bg-muted text-foreground/70 hover:bg-accent'}`}
                style={folder === f.key ? { backgroundColor: ACCENT } : undefined}>
                {f.label} · {folderCounts[f.key]}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <NativeSelect aria-label="Sort emails" value={sort} onChange={e => setSort(e.target.value as Sort)}
              className="h-8 w-24 shrink-0 cursor-pointer text-xs md:text-xs">
              <option value="newest">Newest</option>
              <option value="oldest">Oldest</option>
            </NativeSelect>
            {isAdmin && (
              <NativeSelect aria-label="Filter by owner" value={ownerFilter} onChange={e => setOwnerFilter(e.target.value)}
                className="h-8 min-w-0 flex-1 cursor-pointer text-xs md:text-xs">
                <option value="me">My emails</option>
                <option value="all">All owners</option>
                <option value="unassigned">Unassigned</option>
                {ownerOptions.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
              </NativeSelect>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto border-t">
          {loading ? (
            <div className="p-5 space-y-5">{[...Array(6)].map((_, i) => (
              <div key={i} className="space-y-2"><div className="h-3 w-3/4 rounded bg-muted animate-pulse" /><div className="h-3 w-1/3 rounded bg-muted animate-pulse" /><div className="h-3 w-full rounded bg-muted animate-pulse" /></div>
            ))}</div>
          ) : folder === 'drafts' ? (
            filteredDrafts.length === 0 ? (
              <div className="p-10 text-center text-sm text-muted-foreground">
                <Pencil className="h-10 w-10 mx-auto mb-3 opacity-30" />
                {q ? 'No matches' : 'No drafts — replies and new emails you haven’t sent are saved here automatically.'}
              </div>
            ) : filteredDrafts.map(d => {
              const reply = d.conversation
              const who = reply ? (reply.fromName || reply.fromEmail) : (d.toName || d.toEmail || '(no recipient)')
              const subject = reply ? (/^re:/i.test(reply.subject) ? reply.subject : `Re: ${reply.subject}`) : (d.subject || '(no subject)')
              const active = !!reply && reply.id === activeId
              return (
                <div key={d.id} role="button" tabIndex={0} onClick={() => openDraft(d)}
                  onKeyDown={e => { if (e.key === 'Enter') openDraft(d) }}
                  className={`group relative px-4 md:px-5 py-3.5 md:py-4 border-b cursor-pointer transition-colors ${active ? 'bg-info/5' : 'hover:bg-muted/50 active:bg-muted/60'}`}>
                  {active && <span className="absolute left-0 inset-y-0 w-[3px]" style={{ backgroundColor: ACCENT }} />}
                  <div className="flex items-center gap-2">
                    <p className="flex-1 truncate text-sm font-medium text-foreground/80">{subject}</p>
                    <span className="text-[11px] text-muted-foreground shrink-0">{fmtListTime(d.updatedAt)}</span>
                  </div>
                  <div className="flex items-center gap-2 mt-1.5">
                    <p className="flex-1 truncate text-[13px] text-foreground/80">
                      <span className="mr-1.5 text-[11px] font-medium text-destructive">Draft</span>
                      {reply ? 'Reply to ' : 'To '}{who}
                    </p>
                    <button type="button" title="Discard draft" aria-label="Discard draft"
                      onKeyDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); deleteDraft(d) }}
                      className="shrink-0 text-muted-foreground/60 hover:text-muted-foreground opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground line-clamp-2 break-words">{d.bodyText || '—'}</p>
                  {d.attachmentUrls.length > 0 && (
                    <div className="flex items-center gap-1.5 mt-2.5">
                      {d.attachmentUrls.filter(isHttpUrl).slice(0, 2).map((url, i) => <AttachmentChip key={i} url={url} />)}
                      {d.attachmentUrls.length > 2 && <span className="text-[11px] text-muted-foreground">+{d.attachmentUrls.length - 2}</span>}
                    </div>
                  )}
                </div>
              )
            })
          ) : filtered.length === 0 ? (
            <div className="p-10 text-center text-sm text-muted-foreground">
              <Inbox className="h-10 w-10 mx-auto mb-3 opacity-30" />
              {conversations.length === 0 ? 'No emails yet — inbound messages will show up here.'
                : q ? 'No matches'
                : folder === 'starred' ? 'No starred emails' : folder === 'unread' ? 'You’re all caught up' : folder === 'sent' ? 'No sent emails' : folder === 'awaiting' ? 'Nobody is waiting on a follow-up'
                : folder === 'archived' ? 'No archived emails' : folder === 'trash' ? 'Trash is empty' : 'No emails in your inbox'}
            </div>
          ) : filtered.map(c => {
            const unread = c.unreadCount > 0
            const active = activeId === c.id
            return (
              <div key={c.id} role="button" tabIndex={0} onClick={() => openConversation(c)}
                onKeyDown={e => { if (e.key === 'Enter') openConversation(c) }}
                className={`group relative px-4 md:px-5 py-3.5 md:py-4 border-b cursor-pointer transition-colors ${active ? 'bg-info/5' : 'hover:bg-muted/50 active:bg-muted/60'}`}>
                {active && <span className="absolute left-0 inset-y-0 w-[3px]" style={{ backgroundColor: ACCENT }} />}
                <div className="flex items-center gap-2">
                  <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ backgroundColor: unread ? ACCENT : 'transparent' }} />
                  <p className={`flex-1 truncate text-sm ${unread ? 'font-semibold text-foreground' : 'font-medium text-foreground/70'}`}>{c.subject}</p>
                  <span className="text-[11px] text-muted-foreground shrink-0">{fmtListTime(c.lastMessageAt)}</span>
                </div>
                <div className="pl-3.5">
                  <div className="flex items-center gap-2 mt-1.5">
                    <p className="flex-1 truncate text-[13px] text-foreground/80">
                      {draftThreadIds.has(c.id) && <span className="mr-1.5 text-[11px] font-medium text-destructive">Draft</span>}
                      {c.fromName || c.fromEmail}
                      {c.messageCount > 1 && <span className="ml-1.5 text-[11px] text-muted-foreground">({c.messageCount})</span>}
                    </p>
                    {c.awaitingSince && (folder === 'awaiting' || folder === 'sent') && <WaitingPill since={c.awaitingSince} />}
                    {c.hasReply && <span title="Replied"><Reply className="h-3.5 w-3.5 text-muted-foreground" /></span>}
                    <button type="button" title={c.starred ? 'Starred' : 'Not starred'} aria-label="Star" aria-pressed={c.starred}
                      onKeyDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); toggleStar(c.id, !c.starred) }}
                      className={`shrink-0 text-muted-foreground/60 hover:text-muted-foreground transition-opacity ${c.starred ? '' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'}`}>
                      <Star className={`h-3.5 w-3.5 ${c.starred ? 'fill-[#f4b400] text-[#f4b400]' : ''}`} />
                    </button>
                    <ThreadActions c={c} onMove={moveThread} className="h-3.5 w-3.5" buttonClass="shrink-0 text-muted-foreground/60 hover:text-muted-foreground opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity" />
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground line-clamp-2 break-words">{c.lastMessagePreview ? fixMisdecoded(c.lastMessagePreview) : '—'}</p>
                  {c.attachmentUrls.length > 0 && (
                    <div className="flex items-center gap-1.5 mt-2.5">
                      {c.attachmentUrls.filter(isHttpUrl).slice(0, 2).map((url, i) => <AttachmentChip key={i} url={url} />)}
                      {c.attachmentUrls.length > 2 && <span className="text-[11px] text-muted-foreground">+{c.attachmentUrls.length - 2}</span>}
                    </div>
                  )}
                  {(c.assignedTo || c.category) && (
                    <div className="flex items-center gap-1.5 mt-1.5 min-w-0">
                      {c.category && <span className={`min-w-0 truncate rounded px-1.5 py-0.5 text-[10px] font-medium ${EMAIL_CATEGORY_COLOR[c.category]}`}>{c.category === 'VENDOR' && c.vendorName ? `${EMAIL_CATEGORY_LABEL[c.category]} · ${c.vendorName}` : EMAIL_CATEGORY_LABEL[c.category]}</span>}
                      {c.assignedTo && <p className="truncate text-[11px] text-muted-foreground/80">Owner: {c.assignedTo.name ?? '—'}</p>}
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* ── Thread ── */}
      <div {...threadDrop.dropProps} className={`relative flex-1 flex-col min-w-0 ${activeId ? 'flex' : 'hidden md:flex'}`}>
        {threadDrop.isDragging && <DropOverlay />}
        {!activeId ? (
          <div className="flex-1 flex items-center justify-center text-muted-foreground text-sm">
            <div className="text-center">
              <Mail className="h-12 w-12 mx-auto mb-3 opacity-20" />
              Select an email to read
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-2 h-14 px-3 md:px-5 border-b shrink-0">
              <Button type="button" variant="ghost" size="icon" onClick={closeThread} title="Back to inbox" aria-label="Back to inbox" className={iconBtn}>
                <ArrowLeft className="size-[18px]" />
              </Button>
              <div className="flex-1 flex items-center justify-center gap-1 text-xs text-muted-foreground">
                {activeIndex >= 0 && (
                  <>
                    <Button type="button" variant="ghost" size="icon" onClick={() => openConversation(filtered[activeIndex - 1])} disabled={activeIndex <= 0} title="Newer" aria-label="Newer" className={iconBtn}>
                      <ChevronLeft className="h-4 w-4" />
                    </Button>
                    <span className="px-2 tabular-nums">{activeIndex + 1} of {filtered.length}</span>
                    <Button type="button" variant="ghost" size="icon" onClick={() => openConversation(filtered[activeIndex + 1])} disabled={activeIndex >= filtered.length - 1} title="Older" aria-label="Older" className={iconBtn}>
                      <ChevronRight className="h-4 w-4" />
                    </Button>
                  </>
                )}
              </div>
              {detail && (
                <Button type="button" variant="ghost" size="icon" title={detail.starred ? 'Starred' : 'Not starred'} aria-label="Star" aria-pressed={detail.starred} onClick={() => toggleStar(detail.id, !detail.starred)} className={iconBtn}>
                  <Star className={`size-[18px] ${detail.starred ? 'fill-[#f4b400] text-[#f4b400]' : ''}`} />
                </Button>
              )}
              {detail && (() => {
                const row = conversations.find(c => c.id === detail.id)
                return row ? <ThreadActions c={row} onMove={moveThread} className="size-[18px]" asIconButtons /> : null
              })()}
              {!panelOpen && (
                <Button type="button" variant="ghost" size="icon" onClick={() => togglePanel(true)} title="Show lead" aria-label="Show lead" className={iconBtn}>
                  <PanelRight className="size-[18px]" />
                </Button>
              )}
            </div>

            <div ref={scrollRef} className="flex-1 overflow-y-auto">
              {detailLoading ? (
                <div className="flex justify-center pt-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
              ) : detail && (
                <>
                  <div className="px-4 md:px-6 pt-6 pb-2">
                    <h1 className="text-xl font-semibold leading-snug text-foreground break-words">{detail.subject}</h1>
                    <p className="text-xs text-muted-foreground mt-1">{detail.assignedTo ? `Owner: ${detail.assignedTo.name ?? '—'}` : 'Unassigned'}</p>
                  </div>

                  {detail.messages.map((m, i) => (
                    <MessageItem key={m.id} m={m} detail={detail}
                      expanded={expanded.has(m.id) || i === detail.messages.length - 1}
                      onToggle={() => setExpanded(prev => { const n = new Set(prev); if (n.has(m.id)) n.delete(m.id); else n.add(m.id); return n })}
                      onReply={() => setReplyOpen(true)}
                      onForward={() => openForward(detail, m)} />
                  ))}

                  {replyOpen ? (
                    <div className="flex gap-3 px-3 md:px-6 py-4 md:py-5">
                      {/* Phone: the composer gets the full width — the avatar column is desktop-only. */}
                      <div className="hidden md:block shrink-0"><LetterAvatar name={myName} email={`me:${myName}`} /></div>
                      <div className="min-w-0 flex-1 rounded-xl border shadow-sm overflow-hidden">
                        <div className="flex items-center gap-2 px-4 py-2.5 text-sm text-muted-foreground border-b bg-muted/50">
                          <Reply className="h-4 w-4 shrink-0" />
                          <span className="truncate">{detail.fromName ? `${detail.fromName} ` : ''}<span className="text-xs">&lt;{detail.fromEmail}&gt;</span></span>
                          {!replyShowCc && (
                            <button type="button" onClick={() => setReplyShowCc(true)} className="ml-auto shrink-0 text-xs hover:text-foreground hover:underline">Cc / Bcc</button>
                          )}
                        </div>
                        {replyShowCc && (
                          <>
                            <CcBccRow id="email-reply-cc" label="Cc" value={replyCc} onChange={setReplyCc} autoFocus />
                            <CcBccRow id="email-reply-bcc" label="Bcc" value={replyBcc} onChange={setReplyBcc} />
                          </>
                        )}
                        <EmailComposer
                          placeholder=""
                          initialHtml={replyInitialHtml}
                          onChange={onReplyChange}
                          onSubmit={() => sendReplyRef.current()}
                          resetKey={`${activeId}-${draftKey}`}
                          minHeight={320}
                          maxHeight={null}
                          autoFocus
                          onAttachFiles={replyFiles.upload}
                        />
                        <PendingAttachments urls={pendingAttachments} uploading={replyFiles.uploading}
                          onRemove={idx => setPendingAttachments(prev => prev.filter((_, j) => j !== idx))} />
                        <SignaturePreview />
                        <div className="flex items-center gap-1 px-4 py-3">
                          <input ref={fileInputRef} type="file" multiple className="hidden"
                            onChange={e => { replyFiles.upload(Array.from(e.target.files ?? [])); e.target.value = '' }} />
                          <Button type="button" onClick={sendReply} loading={sending} disabled={(draft.isEmpty && pendingAttachments.length === 0) || uploading}
                            className="px-5 has-[>svg]:px-5 rounded-lg bg-info text-info-foreground hover:bg-info/90">
                            {!sending && <Send className="size-3.5" />} Send
                          </Button>
                          <Button type="button" variant="ghost" size="icon" onClick={() => fileInputRef.current?.click()} title="Attach files (or drag & drop)" aria-label="Attach files" className={`ml-2 ${iconBtn}`}>
                            {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Paperclip className="h-4 w-4" />}
                          </Button>
                          <span className="ml-auto mr-1 text-[11px] text-muted-foreground" aria-live="polite">{draftStatusLabel(replyDraftStatus)}</span>
                          <Button type="button" variant="ghost" size="icon" onClick={saveReplyDraft} title="Save draft and close" aria-label="Save draft" className={iconBtn}>
                            <Save className="h-4 w-4" />
                          </Button>
                          <Button type="button" variant="ghost" size="icon" onClick={discardReply} title="Discard draft" aria-label="Discard draft" className={iconBtn}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-3 px-4 md:pl-[80px] md:pr-6 py-5">
                      <Button type="button" variant="outline" onClick={() => setReplyOpen(true)} className="h-10 px-5 has-[>svg]:px-5 rounded-lg text-foreground/80">
                        <Reply className="h-4 w-4" /> {draftThreadIds.has(detail.id) ? 'Continue draft' : 'Reply'}
                      </Button>
                      <Button type="button" variant="outline" onClick={() => openForward(detail)} className="h-10 px-5 has-[>svg]:px-5 rounded-lg text-foreground/80">
                        <Forward className="h-4 w-4" /> Forward
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </div>

      {/* ── Lead panel ── */}
      {activeId && panelOpen && (
        <aside className="fixed inset-0 z-40 lg:static lg:z-auto w-full lg:w-80 shrink-0 lg:border-l bg-card flex flex-col min-h-0">
          <div className="px-4 h-14 border-b flex items-center justify-between shrink-0">
            <p className="text-sm font-semibold">Lead</p>
            <Button type="button" variant="ghost" size="icon" onClick={() => togglePanel(false)} title="Hide panel" aria-label="Hide panel" className={`-mr-2 ${iconBtn}`}>
              <X className="h-4 w-4" />
            </Button>
          </div>
          <div className="flex-1 overflow-y-auto p-4">
            {detail && detail.id === activeId ? (
              <div className="space-y-4">
                {/* What this email is — like the WhatsApp chat triage */}
                <div className="space-y-2">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">This email is</p>
                  <div className="flex flex-wrap gap-1.5">
                    {EMAIL_CATEGORIES.map(cat => {
                      const active = detail.category === cat
                      return (
                        <button key={cat} type="button" aria-pressed={active}
                          onClick={() => setCategory(detail, active ? null : cat)}
                          className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${active
                            ? `${EMAIL_CATEGORY_COLOR[cat]} border-transparent font-medium`
                            : cat === 'SPAM' ? 'text-destructive hover:bg-destructive/10' : 'hover:bg-muted'}`}>
                          {EMAIL_CATEGORY_LABEL[cat]}
                        </button>
                      )
                    })}
                  </div>
                  {!detail.category && <p className="text-[11px] text-muted-foreground">Not sorted yet. Spam goes straight to Trash.</p>}
                </div>
                {detail.category === 'VENDOR' ? (
                  // Vendor / Agent: pick, search or create the agent / supplier it comes from (src/components/chat/ChatVendorLink.tsx)
                  <ChatVendorLink key={detail.id} channel="email" conversationId={detail.id} onChanged={() => { loadDetail(detail.id); loadConversations() }} />
                ) : detail.category && NO_LEAD_EMAIL_CATEGORIES.includes(detail.category) ? (
                  <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
                    Marked as {EMAIL_CATEGORY_LABEL[detail.category]} — not a customer, so no lead or deal from this email. Pick Lead or Guest above if that’s wrong.
                  </p>
                ) : (
                  <ChatLeadSection channel="email" conversationId={detail.id} leadId={detail.leadId} assignedToId={detail.assignedTo?.id ?? null}
                    onChanged={() => { loadDetail(detail.id); loadConversations() }} />
                )}
              </div>
            ) : (
              <div className="flex justify-center pt-8"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
            )}
          </div>
        </aside>
      )}

      <ComposeDialog open={compose.open} resetKey={compose.key} initial={compose.initial}
        onOpenChange={open => setCompose(prev => ({ ...prev, open }))}
        onDraftsChanged={loadDrafts}
        onSent={async id => { await loadConversations(); setFolder('sent'); openConversation({ id, unreadCount: 0 }) }} />
    </div>
  )
}

/** Archive / Move to Inbox + Delete / Restore for one thread (list row hover and thread header). */
function ThreadActions({ c, onMove, className, buttonClass, asIconButtons }: {
  c: Pick<ConversationSummary, 'id' | 'archivedAt' | 'trashedAt'>
  onMove: (id: string, change: { archived: boolean } | { trashed: boolean }) => void
  className: string
  buttonClass?: string
  asIconButtons?: boolean
}) {
  const actions = c.trashedAt
    ? [{ title: 'Restore', icon: Undo2, change: { trashed: false } }]
    : [
        c.archivedAt
          ? { title: 'Move to Inbox', icon: ArchiveRestore, change: { archived: false } }
          : { title: 'Archive', icon: Archive, change: { archived: true } },
        { title: 'Delete', icon: Trash2, change: { trashed: true } },
      ]
  return (
    <>
      {actions.map(a => asIconButtons ? (
        <Button key={a.title} type="button" variant="ghost" size="icon" title={a.title} aria-label={a.title} onClick={() => onMove(c.id, a.change)} className={iconBtn}>
          <a.icon className={className} />
        </Button>
      ) : (
        <button key={a.title} type="button" title={a.title} aria-label={a.title} className={buttonClass}
          onKeyDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onMove(c.id, a.change) }}>
          <a.icon className={className} />
        </button>
      ))}
    </>
  )
}

function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Plain-text bodies from template mails (Freshsales automations etc.) arrive as runs of blank /
 *  &nbsp;-only lines; collapse them so already-stored messages don't render mostly as gaps. */
function tidyBlankLines(s: string) {
  return fixMisdecoded(s).replace(/ /g, ' ').split(/\r?\n/).map(l => l.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * Outlook sends the text/plain part in Windows-1252 but it was read as UTF-8, so every
 * non-breaking space (the "empty" paragraphs) and smart quote became U+FFFD (shown as ◆?).
 * Lines that are only that become blank; a mangled apostrophe between letters becomes '.
 */
function fixMisdecoded(s: string) {
  return s.replace(/^[\s\uFFFD]+$/gm, '').replace(/([A-Za-z])\uFFFD([A-Za-z])/g, "$1'$2").replace(/\uFFFD/g, ' ')
}

/** One message in the thread — collapsed to a one-line snippet, click to expand. */
function MessageItem({ m, detail, expanded, onToggle, onReply, onForward }: {
  m: Message
  detail: ConversationDetail
  expanded: boolean
  onToggle: () => void
  onReply: () => void
  onForward: () => void
}) {
  const out = m.direction === 'OUT'
  const name = out ? (m.sentByName ?? 'You') : (detail.fromName || detail.fromEmail)
  const avatarKey = out ? `me:${m.sentByName ?? ''}` : detail.fromEmail
  const snippet = fixMisdecoded(m.body ?? '').replace(/\s+/g, ' ').trim() || (m.attachmentUrls.length ? `📎 ${m.attachmentUrls.length} attachment${m.attachmentUrls.length > 1 ? 's' : ''}` : '')
  const attachments = m.attachmentUrls.filter(isHttpUrl)

  if (!expanded) {
    return (
      <div role="button" tabIndex={0} onClick={onToggle} onKeyDown={e => { if (e.key === 'Enter') onToggle() }}
        className="flex items-center gap-3 px-4 md:px-6 py-3.5 border-b cursor-pointer hover:bg-muted/50 transition-colors">
        <LetterAvatar name={name} email={avatarKey} size={36} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-sm font-semibold truncate">{name}</p>
            <span className="text-xs text-muted-foreground shrink-0 inline-flex items-center gap-1">
              {out && <OpenStatus m={m} compact />}
              {fmtListTime(m.createdAt)}
            </span>
          </div>
          <p className="text-xs text-muted-foreground truncate">{snippet}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="px-4 md:px-6 py-5 border-b">
      <div className="flex gap-3">
        <div className="shrink-0 md:hidden"><LetterAvatar name={name} email={avatarKey} size={36} /></div>
        <div className="shrink-0 hidden md:block"><LetterAvatar name={name} email={avatarKey} size={44} /></div>
        <div className="min-w-0 flex-1 flex items-start justify-between gap-2 md:gap-3">
          <div role="button" tabIndex={0} onClick={onToggle} onKeyDown={e => { if (e.key === 'Enter') onToggle() }} className="min-w-0 cursor-pointer">
            <p className="text-[15px] font-semibold truncate">{name}</p>
            <p className="text-xs text-muted-foreground truncate">
              From: {out ? 'Me' : detail.fromEmail}<span className="mx-1.5">•</span>To: {out ? detail.fromEmail : 'Me'}
            </p>
            {!!m.cc?.length && <p className="text-xs text-muted-foreground break-all">Cc: {m.cc.join(', ')}</p>}
            {out && !!m.bcc?.length && <p className="text-xs text-muted-foreground break-all">Bcc: {m.bcc.join(', ')}</p>}
          </div>
          <div className="shrink-0 flex flex-col items-end">
            {/* Phone: short time so the sender's name/email keep the room. */}
            <span className="text-xs text-muted-foreground md:hidden">{fmtListTime(m.createdAt)}</span>
            <span className="text-xs text-muted-foreground hidden md:inline">{formatDate(m.createdAt, 'datetime')}</span>
            {out && <OpenStatus m={m} />}
            <div className="mt-1 flex items-center gap-0.5">
              <Button type="button" variant="ghost" size="icon" onClick={onReply} title="Reply" aria-label="Reply" className={iconBtn}><Reply className="h-4 w-4" /></Button>
              <Button type="button" variant="ghost" size="icon" onClick={onForward} title="Forward" aria-label="Forward" className={iconBtn}><Forward className="h-4 w-4" /></Button>
            </div>
          </div>
        </div>
      </div>
      <div className="mt-4 md:pl-[56px]">
        {/* Newsletter-style HTML (fixed-width tables) scrolls sideways inside the message instead of widening the phone screen. */}
        <div className="text-sm overflow-x-auto">
          {!out && m.bodyHtml
            ? <InboundEmailFrame html={m.bodyHtml} />
            : m.bodyHtml
            ? <div className={`break-words ${EMAIL_BODY_CLASSES}`} dangerouslySetInnerHTML={{ __html: m.bodyHtml }} />
            : m.body && <p className="whitespace-pre-wrap break-words leading-relaxed">{tidyBlankLines(m.body)}</p>}
        </div>
        {/* Server-rendered by renderEmailSignatureHtml at send time (all values escaped) */}
        {m.signatureHtml && <div className="overflow-x-auto" dangerouslySetInnerHTML={{ __html: m.signatureHtml }} />}
        {attachments.length > 0 && (
          <div className="mt-6 pt-5 border-t">
            <div className="flex items-center justify-between mb-3">
              <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Attachments ({attachments.length})</p>
              {attachments.length > 1 && (
                <Button type="button" variant="link" onClick={() => downloadAll(attachments)} className="h-auto p-0 text-xs text-info">Download All</Button>
              )}
            </div>
            <div className="flex flex-wrap gap-x-8 gap-y-3">
              {attachments.map((url, i) => <AttachmentFile key={i} url={url} />)}
            </div>
          </div>
        )}
        {out && m.status === 'FAILED' && <p className="text-xs mt-2 text-destructive">Failed to send</p>}
        {out && m.status === 'PENDING' && <p className="text-xs mt-2 text-muted-foreground">Sending…</p>}
      </div>
    </div>
  )
}

/**
 * Read receipt of an email we sent: Opened (first open time, count in the tooltip) or Sent / not
 * opened yet. Nothing for mail sent before tracking existed, or still sending / failed.
 */
function OpenStatus({ m, compact }: { m: Message; compact?: boolean }) {
  if (m.openCount == null || (m.status !== 'SENT' && m.status !== 'DELIVERED')) return null
  if (m.openedAt) {
    const count = m.openCount ?? 1
    const title = `Opened ${formatDate(m.openedAt, 'datetime')}`
      + (count > 1 && m.lastOpenedAt ? ` · ${count} opens, last ${formatDate(m.lastOpenedAt, 'datetime')}` : '')
      + ' — a signal, not proof (some mail apps load images automatically)'
    return (
      <span title={title} className="inline-flex items-center gap-1 text-xs text-success">
        <CheckCheck className="h-3.5 w-3.5" />
        {!compact && <>Opened {fmtListTime(m.openedAt)}{count > 1 ? ` · ${count}×` : ''}</>}
      </span>
    )
  }
  return (
    <span title="Sent — not opened yet (or the guest's mail app blocks images)" className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <Check className="h-3.5 w-3.5" />
      {!compact && 'Not opened yet'}
    </span>
  )
}

interface ComposeInitial {
  /** forward = Forward of a message; draft = reopening a saved new-message draft */
  kind: 'forward' | 'draft'
  draftId?: string
  to?: string
  name?: string
  subject: string
  html: string
  attachmentUrls: string[]
}

/** New email to any address — same endpoint as Leads' "Follow up by Email". Also used for Forward and saved drafts. */
function ComposeDialog({ open, onOpenChange, onSent, onDraftsChanged, resetKey, initial }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSent: (conversationId: string) => void
  onDraftsChanged: () => void
  /** Bumped each time Compose/Forward is opened — clears the form back to `initial`. */
  resetKey: number
  initial?: ComposeInitial
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl p-0 gap-0 overflow-hidden max-h-[92vh] flex flex-col" aria-describedby={undefined} onInteractOutside={e => e.preventDefault()}>
        {/* Keyed so every Compose/Forward starts from a fresh form */}
        <ComposeForm key={resetKey} initial={initial} onClose={() => onOpenChange(false)} onSent={onSent} onDraftsChanged={onDraftsChanged} />
      </DialogContent>
    </Dialog>
  )
}

function ComposeForm({ initial, onClose, onSent, onDraftsChanged }: {
  initial?: ComposeInitial
  onClose: () => void
  onSent: (conversationId: string) => void
  onDraftsChanged: () => void
}) {
  const [to, setTo] = useState(initial?.to ?? '')
  const [name, setName] = useState(initial?.name ?? '')
  const [subject, setSubject] = useState(initial?.subject ?? '')
  const [cc, setCc] = useState('')
  const [bcc, setBcc] = useState('')
  const [showCc, setShowCc] = useState(false)
  const files = useAttachmentUploads('email-inbox/compose', initial?.attachmentUrls ?? [])
  const attachments = files.urls
  const drop = useFileDrop(files.upload)
  const fileRef = useRef<HTMLInputElement>(null)
  const [body, setBody] = useState<ComposerValue>(EMPTY_DRAFT)
  const [sending, setSending] = useState(false)

  // Drafts: every change after the form opens is auto-saved; closing the dialog keeps it in
  // Drafts, Discard deletes it, Send sends it and the server deletes it.
  const [draftStatus, setDraftStatus] = useState<DraftStatus>(initial?.draftId ? 'saved' : 'idle')
  const [saver] = useState(() => new DraftSaver(initial?.draftId ?? null, setDraftStatus, onDraftsChanged))
  const bodyBaseline = useRef<string | null>(null) // the editor's own HTML for what it opened with
  const dirty = useRef(false)
  const finished = useRef(false) // sent or discarded — nothing more to save
  const payload = () => ({ to, name, subject, html: body.isEmpty ? '' : body.html, text: body.text, attachmentUrls: attachments })

  function onBodyChange(v: ComposerValue) {
    if (bodyBaseline.current === null) bodyBaseline.current = v.html
    setBody(v)
  }
  useEffect(() => {
    if (finished.current) return
    const changed = dirty.current || to !== (initial?.to ?? '') || name !== (initial?.name ?? '') || subject !== (initial?.subject ?? '')
      || (bodyBaseline.current !== null && body.html !== bodyBaseline.current)
      || attachments.join('\n') !== (initial?.attachmentUrls ?? []).join('\n')
    if (!changed) return
    dirty.current = true
    saver.schedule(payload())
  }, [to, name, subject, body, attachments])
  // Closing the dialog any way (X, Esc, Save draft) stores what's there
  useEffect(() => () => {
    if (finished.current || !dirty.current) return
    void saver.flush().then(() => { if (saver.id) toast.success('Saved to Drafts') })
  }, [])

  function saveDraft() {
    dirty.current = true
    saver.schedule(payload())
    onClose()
  }
  function discard() {
    const had = !!saver.id || dirty.current
    finished.current = true
    void saver.discard()
    onClose()
    if (had) toast.success('Draft discarded')
  }

  const validTo = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to.trim())
  const canSend = validTo && !!subject.trim() && !body.isEmpty && !sending && files.uploading === 0

  async function send() {
    if (!canSend) return
    const ccCheck = checkCcBcc(cc, bcc)
    if (ccCheck.error) { toast.error(ccCheck.error); return }
    setSending(true)
    finished.current = true
    try {
      await saver.cancel() // no auto-save may land after the send
      const res = await fetch('/api/email-inbox/conversations', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: to.trim(), name: name.trim(), subject: subject.trim(), body: body.text, html: body.html, attachmentUrls: attachments, draftId: saver.id, cc: ccCheck.cc, bcc: ccCheck.bcc }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data?.error ?? 'Failed to send email')
        finished.current = false
        if (dirty.current) saver.schedule(payload())
        return
      }
      saver.id = null
      onDraftsChanged()
      if (data.providerError) toast.error(`Saved, but email failed to send: ${data.providerError}`)
      else toast.success('Email sent')
      if (data.smtpWarning) toast.warning(`Sent via backup server — your Zoho mailbox failed: ${data.smtpWarning}`)
      notifyLinkedFiles(data.linkedFiles)
      onClose()
      onSent(data.conversationId)
    } finally { setSending(false) }
  }
  const sendRef = useRef(send)
  useEffect(() => { sendRef.current = send })

  const row = 'flex items-center gap-2 px-4 border-b'
  const input = 'flex-1 h-10 px-0 rounded-none border-0 bg-transparent dark:bg-transparent shadow-none focus-visible:ring-0'
  const label = 'w-14 shrink-0 font-normal text-muted-foreground'
  return (
    <>
        <DialogHeader className="px-4 py-3 bg-muted/50 border-b">
          <DialogTitle className="text-sm font-medium">{initial?.kind === 'draft' ? 'Draft' : initial?.kind === 'forward' ? 'Forward' : 'New Message'}</DialogTitle>
        </DialogHeader>
        <div {...drop.dropProps} className="relative overflow-y-auto">
          {drop.isDragging && <DropOverlay />}
          <div className={row}><Label htmlFor="email-compose-to" className={label}>To</Label><Input id="email-compose-to" type="email" className={input} value={to} onChange={e => setTo(e.target.value)} placeholder="guest@example.com" autoFocus />
            {!showCc && <button type="button" onClick={() => setShowCc(true)} className="shrink-0 text-xs text-muted-foreground hover:text-foreground hover:underline">Cc / Bcc</button>}
          </div>
          {showCc && (
            <>
              <CcBccRow id="email-compose-cc" label="Cc" value={cc} onChange={setCc} autoFocus />
              <CcBccRow id="email-compose-bcc" label="Bcc" value={bcc} onChange={setBcc} />
            </>
          )}
          <div className={row}><Label htmlFor="email-compose-name" className={label}>Name</Label><Input id="email-compose-name" className={input} value={name} onChange={e => setName(e.target.value)} placeholder="Recipient name (optional)" /></div>
          <div className={row}><Input aria-label="Subject" className={input} value={subject} onChange={e => setSubject(e.target.value)} placeholder="Subject" /></div>
          <EmailComposer placeholder="Write your message…" initialHtml={initial?.html ?? ''} onChange={onBodyChange} onSubmit={() => sendRef.current()} minHeight={260} maxHeight="50vh" onAttachFiles={files.upload} />
          <PendingAttachments urls={attachments} uploading={files.uploading}
            onRemove={i => files.setUrls(prev => prev.filter((_, j) => j !== i))} />
          <SignaturePreview />
        </div>
        <div className="flex items-center px-4 py-3 border-t">
          <Button type="button" onClick={send} loading={sending} disabled={!canSend}
            className="px-5 has-[>svg]:px-5 rounded-full bg-info text-info-foreground hover:bg-info/90">
            {!sending && <Send className="size-3.5" />} Send
          </Button>
          <input ref={fileRef} type="file" multiple className="hidden"
            onChange={e => { files.upload(Array.from(e.target.files ?? [])); e.target.value = '' }} />
          <Button type="button" variant="ghost" size="icon" onClick={() => fileRef.current?.click()} title="Attach files (or drag & drop)" aria-label="Attach files"
            className="ml-2 rounded-full text-muted-foreground">
            <Paperclip className="h-4 w-4" />
          </Button>
          <span className="ml-auto mr-1 text-[11px] text-muted-foreground" aria-live="polite">{draftStatusLabel(draftStatus)}</span>
          <Button type="button" variant="ghost" onClick={saveDraft} title="Save to Drafts and close" className="h-8 gap-1.5 rounded-full px-3 text-xs text-muted-foreground">
            <Save className="h-3.5 w-3.5" /> Save draft
          </Button>
          <Button type="button" variant="ghost" size="icon" onClick={discard} title="Discard draft" aria-label="Discard draft" className="rounded-full text-muted-foreground">
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
    </>
  )
}

/** Client-side Cc/Bcc check before sending (the server re-validates with readCcBcc). */
function checkCcBcc(rawCc: string, rawBcc: string): { error?: string; cc: string[]; bcc: string[] } {
  const cc = parseEmailList(rawCc)
  const bcc = parseEmailList(rawBcc)
  const invalid = [...cc.invalid, ...bcc.invalid]
  if (invalid.length) return { error: `Invalid Cc/Bcc address: ${invalid.join(', ')}`, cc: [], bcc: [] }
  if (cc.emails.length + bcc.emails.length > MAX_EMAIL_LIST) return { error: `Too many Cc/Bcc recipients (max ${MAX_EMAIL_LIST})`, cc: [], bcc: [] }
  return { cc: cc.emails, bcc: bcc.emails }
}

/** One Cc or Bcc line — several addresses separated by commas. */
function CcBccRow({ id, label, value, onChange, autoFocus }: { id: string; label: string; value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  const invalid = parseEmailList(value).invalid.length > 0
  return (
    <div className="flex items-center gap-2 px-4 border-b">
      <Label htmlFor={id} className="w-14 shrink-0 font-normal text-muted-foreground">{label}</Label>
      <Input id={id} value={value} onChange={e => onChange(e.target.value)} autoFocus={autoFocus}
        placeholder="name@example.com, another@example.com" aria-invalid={invalid || undefined}
        className={`flex-1 h-10 px-0 rounded-none border-0 bg-transparent dark:bg-transparent shadow-none focus-visible:ring-0 ${invalid ? 'text-destructive' : ''}`} />
    </div>
  )
}
