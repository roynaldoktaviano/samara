'use client'

import { useState, useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { Loader2, Paperclip, Send } from 'lucide-react'
import EmailComposer, { SignaturePreview, type ComposerValue } from '@/components/email-inbox/EmailComposer'
import { useAttachmentUploads, PendingAttachments, DropOverlay, notifyLinkedFiles } from '@/components/email-inbox/attachments'
import { useFileDrop } from '@/hooks/useFileDrop'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

/** Who the email goes to. `key` identifies the open dialog (a lead id, a chat id…) — the form resets when it changes. */
export interface EmailRecipient {
  key: string
  name: string
  firstName?: string | null
  email?: string | null
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function escapeHtmlText(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * New email from the shared Email inbox to a lead/contact — Leads' "Follow up by Email" and the
 * WhatsApp chat's "Send email" (e.g. the guest asks on WA for the invoice by email). Same endpoint
 * as Chat › Email › New, so replies continue in that thread.
 */
export default function EmailFollowUpDialog({ recipient, title = 'Follow up by Email', defaultSubject = 'Following up on your inquiry', onClose, onSent }: {
  recipient: EmailRecipient | null
  title?: string
  defaultSubject?: string
  onClose: () => void
  onSent: (conversationId: string) => void
}) {
  const [to, setTo] = useState('')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState<ComposerValue>({ html: '', text: '', isEmpty: true })
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const files = useAttachmentUploads('email-inbox/compose')
  const drop = useFileDrop(files.upload, !recipient)
  const fileRef = useRef<HTMLInputElement>(null)

  const key = recipient?.key ?? ''
  useEffect(() => {
    if (!recipient) return
    setTo(recipient.email?.trim() ?? '')
    setSubject(defaultSubject)
    setError(null)
    files.reset()
  }, [key])
  const greeting = recipient ? `<p>Hi ${escapeHtmlText(recipient.firstName || recipient.name)},</p><p></p>` : ''

  const toValid = EMAIL_RE.test(to.trim())

  async function send() {
    if (!recipient || !toValid || !subject.trim() || !body.text || files.uploading > 0) return
    setSending(true)
    setError(null)
    try {
      const res = await fetch('/api/email-inbox/conversations', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: to.trim(), name: recipient.name, subject, body: body.text, html: body.html, attachmentUrls: files.urls }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { setError(data?.error ?? 'Failed to send email'); return }
      if (data.providerError) toast.error(`Saved, but email failed to send: ${data.providerError}`)
      else toast.success('Email sent')
      if (data.smtpWarning) toast.warning(`Sent via backup server — your Zoho mailbox failed: ${data.smtpWarning}`)
      notifyLinkedFiles(data.linkedFiles)
      onSent(data.conversationId)
    } finally { setSending(false) }
  }

  const sendRef = useRef(send)
  useEffect(() => { sendRef.current = send })

  return (
    <Dialog open={!!recipient} onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Sent from the shared Email inbox — replies continue in Conversation › Email.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <label htmlFor="email-followup-to" className="text-xs font-medium text-muted-foreground">To</label>
            <Input id="email-followup-to" type="email" value={to} onChange={e => setTo(e.target.value)} placeholder="guest@example.com" className="h-9" />
            {!recipient?.email?.trim() && (
              <p className="text-[11px] text-muted-foreground">No email saved on this lead yet — type the address the guest gave you.</p>
            )}
            {to.trim() && !toValid && <p className="text-[11px] text-destructive">Enter a valid email address</p>}
          </div>
          <div className="space-y-1">
            <label htmlFor="email-followup-subject" className="text-xs font-medium text-muted-foreground">Subject</label>
            <Input id="email-followup-subject" value={subject} onChange={e => setSubject(e.target.value)} className="h-9" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Message</label>
            <div {...drop.dropProps} className="relative rounded-md border overflow-hidden bg-card">
              {drop.isDragging && <DropOverlay />}
              <EmailComposer initialHtml={greeting} onChange={setBody} onSubmit={() => sendRef.current()} resetKey={key} minHeight={160} onAttachFiles={files.upload} />
              <PendingAttachments urls={files.urls} uploading={files.uploading}
                onRemove={i => files.setUrls(prev => prev.filter((_, j) => j !== i))} />
              <SignaturePreview />
            </div>
          </div>
          <div>
            <input ref={fileRef} type="file" multiple className="hidden"
              onChange={e => { files.upload(Array.from(e.target.files ?? [])); e.target.value = '' }} />
            <Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()} disabled={files.uploading > 0} title="Attach files (or drag & drop into the message)">
              {files.uploading > 0 ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Paperclip className="h-4 w-4 mr-1.5" />}
              Attach files
            </Button>
            <span className="ml-2 text-xs text-muted-foreground">Up to 20MB each — or drag &amp; drop into the message</span>
          </div>
          {error && <p className="text-xs text-destructive">{error}</p>}
          <Button onClick={send} disabled={!toValid || !subject.trim() || !body.text || sending || files.uploading > 0} className="w-full h-9">
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Send className="h-4 w-4 mr-1.5" /> Send Email</>}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
