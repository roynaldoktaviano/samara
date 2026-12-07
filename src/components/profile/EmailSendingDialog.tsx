'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { CheckCircle2, Loader2, MailWarning } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'

interface SmtpStatus {
  connected: boolean
  smtpUser: string | null
  verifiedAt: string | null
  sendAs: string
  host: string
}

/** Connects the rep's own Zoho mailbox so Chat › Email goes out through Zoho instead of the shared bulk sender. */
export default function EmailSendingDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [status, setStatus] = useState<SmtpStatus | null>(null)
  const [smtpUser, setSmtpUser] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)

  useEffect(() => {
    if (!open) return
    setLoading(true)
    setPassword('')
    fetch('/api/profile/email-smtp')
      .then(r => r.json())
      .then((data: SmtpStatus) => { setStatus(data); setSmtpUser(data.smtpUser || data.sendAs || '') })
      .catch(() => toast.error('Failed to load email settings'))
      .finally(() => setLoading(false))
  }, [open])

  async function handleConnect() {
    if (!smtpUser.trim() || !password.trim()) { toast.error('Enter your Zoho email and app password'); return }
    setSaving(true)
    try {
      const res = await fetch('/api/profile/email-smtp', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ smtpUser, password }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data.error || 'Could not connect to Zoho'); return }
      toast.success('Zoho mailbox connected — your emails now go out through Zoho')
      setStatus(s => s ? { ...s, connected: true, smtpUser: data.smtpUser, verifiedAt: data.verifiedAt } : s)
      setPassword('')
      onOpenChange(false)
    } catch {
      toast.error('Could not connect to Zoho')
    } finally {
      setSaving(false)
    }
  }

  async function handleDisconnect() {
    setDisconnecting(true)
    try {
      const res = await fetch('/api/profile/email-smtp', { method: 'DELETE' })
      if (!res.ok) { toast.error('Failed to disconnect'); return }
      setStatus(s => s ? { ...s, connected: false, smtpUser: null, verifiedAt: null } : s)
      setPassword('')
      toast.success('Zoho mailbox disconnected')
    } finally {
      setDisconnecting(false)
    }
  }

  const aliasMismatch = !!status && !!smtpUser.trim() && smtpUser.trim().toLowerCase() !== status.sendAs.toLowerCase()

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" onInteractOutside={e => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>Send via Zoho</DialogTitle>
          <DialogDescription>
            Emails you send from Conversation › Email go out through your own Zoho mailbox, so guests get them in their inbox instead of spam. They also show up in your Zoho Sent folder.
          </DialogDescription>
        </DialogHeader>

        {loading || !status ? (
          <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : (
          <div className="space-y-4">
            {status.connected ? (
              <div className="flex items-start gap-2 rounded-md border border-success/30 bg-success/5 px-3 py-2 text-sm">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                <div>
                  <p className="font-medium">Connected as {status.smtpUser}</p>
                  {status.verifiedAt && <p className="text-xs text-muted-foreground">Verified {new Date(status.verifiedAt).toLocaleString()}</p>}
                </div>
              </div>
            ) : (
              <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-sm">
                <MailWarning className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                <p>Not connected — your emails are sent through the shared server, which is more likely to land in spam.</p>
              </div>
            )}

            <ol className="list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
              <li>Open <a href="https://accounts.zoho.com/home#security/app_password" target="_blank" rel="noreferrer" className="text-primary underline">Zoho Accounts › Security › App Passwords</a>.</li>
              <li>Click <b>Generate New Password</b>, name it “Samara ERP”, and copy the password.</li>
              <li>Paste it below. Do not use your normal Zoho login password.</li>
            </ol>

            <div className="space-y-1.5">
              <Label htmlFor="smtp-user">Zoho email</Label>
              <Input id="smtp-user" type="email" value={smtpUser} onChange={e => setSmtpUser(e.target.value)} disabled={saving} placeholder={status.sendAs} />
              <p className="text-[11px] text-muted-foreground">Emails are sent as <b>{status.sendAs}</b>.</p>
              {aliasMismatch && (
                <p className="text-[11px] text-warning">This is different from your sending address — {status.sendAs} must be an alias of this Zoho mailbox, or sending will fall back to the shared server.</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="smtp-password">{status.connected ? 'New app password' : 'App password'}</Label>
              <Input id="smtp-password" type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} disabled={saving} placeholder="xxxx xxxx xxxx" />
            </div>

            <p className="text-[11px] text-muted-foreground">Server: {status.host}. If Zoho ever fails, the email is still sent through the shared server and you’ll see a warning.</p>
          </div>
        )}

        <DialogFooter className="gap-2 sm:justify-between">
          {status?.connected ? (
            <Button variant="outline" onClick={handleDisconnect} loading={disconnecting} disabled={saving}>Disconnect</Button>
          ) : <span />}
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
            <Button onClick={handleConnect} loading={saving} disabled={loading || disconnecting}>
              {saving ? 'Checking with Zoho…' : status?.connected ? 'Update' : 'Connect'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
