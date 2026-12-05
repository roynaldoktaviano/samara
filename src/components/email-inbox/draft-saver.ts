// Auto-save for one Chat › Email draft (a reply on a thread, or a new message / forward).
// Saves are debounced and run one after another, so a draft is never created twice and a late
// save can't land after the draft was sent or discarded (call cancel() / discard() first).

export interface DraftPayload {
  /** Set = reply on that thread (one draft per user + thread). */
  conversationId?: string | null
  to?: string
  name?: string
  subject?: string
  html: string
  text: string
  attachmentUrls: string[]
}

export type DraftStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'error'

const SAVE_DELAY_MS = 1500

function isBlank(p: DraftPayload) {
  return !p.text.trim() && p.attachmentUrls.length === 0 && !p.to?.trim() && !p.name?.trim() && !(p.conversationId ? '' : p.subject?.trim())
}

export class DraftSaver {
  id: string | null
  private chain: Promise<void> = Promise.resolve()
  private timer: ReturnType<typeof setTimeout> | undefined
  private pending: DraftPayload | null = null

  constructor(
    id: string | null,
    private onStatus?: (s: DraftStatus) => void,
    /** After the draft was saved or deleted on the server — e.g. refresh the Drafts list. */
    private onChanged?: () => void,
  ) {
    this.id = id
  }

  get hasPending() { return this.pending !== null }

  schedule(p: DraftPayload) {
    this.pending = p
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { void this.flush() }, SAVE_DELAY_MS)
    this.onStatus?.('pending')
  }

  /** Save what's pending right away (e.g. on close). Resolves once it's stored. */
  flush(): Promise<void> {
    clearTimeout(this.timer)
    const p = this.pending
    this.pending = null
    if (!p) return this.chain
    this.chain = this.chain.then(async () => {
      try {
        if (isBlank(p)) {
          // Emptied out — nothing worth keeping
          if (this.id) await this.remove()
          this.onStatus?.('idle')
          return
        }
        this.onStatus?.('saving')
        const body = JSON.stringify({ id: this.id, conversationId: p.conversationId ?? null, to: p.to, name: p.name, subject: p.subject, html: p.html, attachmentUrls: p.attachmentUrls })
        const res = await fetch('/api/email-inbox/drafts', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
          // Lets the last save finish if the tab is closing (browsers cap keepalive bodies at 64KB)
          keepalive: body.length < 60_000,
        })
        if (!res.ok) throw new Error(String(res.status))
        const data = await res.json()
        this.id = data.id ?? this.id
        this.onStatus?.('saved')
        this.onChanged?.()
      } catch {
        this.onStatus?.('error')
      }
    })
    return this.chain
  }

  /** Drop anything not yet saved and wait for an in-flight save — call before sending. */
  async cancel() {
    clearTimeout(this.timer)
    this.pending = null
    await this.chain
  }

  /** Delete the draft (Discard). */
  async discard() {
    await this.cancel()
    if (this.id) {
      await this.remove().catch(() => {})
      this.onStatus?.('idle')
    }
  }

  private async remove() {
    const id = this.id
    if (!id) return
    await fetch(`/api/email-inbox/drafts/${id}`, { method: 'DELETE', keepalive: true })
    this.id = null
    this.onChanged?.()
  }
}

export function draftStatusLabel(s: DraftStatus) {
  return s === 'saving' || s === 'pending' ? 'Saving…' : s === 'saved' ? 'Draft saved' : s === 'error' ? 'Couldn’t save draft' : ''
}
