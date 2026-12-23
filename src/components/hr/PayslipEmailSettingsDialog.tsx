'use client'

import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, Send } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

type Settings = { fromEmail: string | null; fromName: string; subject: string; body: string }
type Form = { fromEmail: string; fromName: string; subject: string; body: string }
type Zoho = { user: string; verifiedAt: string | null } | null

const PLACEHOLDERS = ['{name}', '{firstName}', '{period}', '{company}']

// HR › Payroll › Email Settings — what the payslip email looks like and who it comes from.
// See api/hr/payroll/email-settings and lib/hr/payslip-email-settings.
export function PayslipEmailSettingsDialog({ open, onOpenChange, onLocked }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onLocked: () => void
}) {
  const [form, setForm] = useState<Form | null>(null)
  const [defaults, setDefaults] = useState<Form | null>(null)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [error, setError] = useState('')
  const [zoho, setZoho] = useState<Zoho>(null)
  const [zohoForm, setZohoForm] = useState({ user: 'humanresources@samarayachting.com', password: '' })
  const [zohoEditing, setZohoEditing] = useState(false)
  const [zohoBusy, setZohoBusy] = useState(false)
  const confirm = useConfirm()

  // State resets on close (not when opening), so the effect below only fetches.
  const close = useCallback(() => {
    setForm(null); setError(''); setZoho(null); setZohoEditing(false); setZohoForm(f => ({ ...f, password: '' }))
    onOpenChange(false)
  }, [onOpenChange])

  useEffect(() => {
    if (!open) return
    fetch('/api/hr/payroll/email-settings')
      .then(async r => {
        if (r.status === 423) { close(); onLocked(); return }
        if (!r.ok) throw new Error()
        const d = await r.json() as { settings: Settings; defaults: Settings; zoho: Zoho }
        setZoho(d.zoho)
        if (d.zoho) setZohoForm({ user: d.zoho.user, password: '' })
        setDefaults({ ...d.defaults, fromEmail: d.defaults.fromEmail ?? '' })
        setForm({ ...d.settings, fromEmail: d.settings.fromEmail ?? '' })
      })
      .catch(() => setError('Settings could not be loaded. Close and try again.'))
  }, [open, onLocked, close])

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm(f => f && { ...f, [k]: e.target.value })

  const save = async () => {
    if (!form) return
    setSaving(true); setError('')
    try {
      const r = await fetch('/api/hr/payroll/email-settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) })
      if (r.status === 423) { close(); onLocked(); return }
      const d = await r.json().catch(() => null)
      if (!r.ok) { setError(d?.error ?? 'Could not save'); return }
      toast.success('Payslip email settings saved')
      close()
    } finally { setSaving(false) }
  }

  const connectZoho = async () => {
    setZohoBusy(true); setError('')
    try {
      const r = await fetch('/api/hr/payroll/email-settings/zoho', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(zohoForm) })
      if (r.status === 423) { close(); onLocked(); return }
      const d = await r.json().catch(() => null)
      if (!r.ok) { setError(d?.error ?? 'Could not connect the Zoho mailbox'); return }
      setZoho(d.zoho); setZohoEditing(false); setZohoForm(f => ({ ...f, password: '' }))
      toast.success(`Payslips will be sent from ${d.zoho.user}`)
    } catch {
      setError('Could not connect the Zoho mailbox. Check your connection.')
    } finally { setZohoBusy(false) }
  }

  const disconnectZoho = async () => {
    if (!(await confirm({ title: 'Disconnect Zoho mailbox?', description: 'Payslips will go through Resend again.', confirmLabel: 'Disconnect', destructive: true }))) return
    setZohoBusy(true); setError('')
    try {
      const r = await fetch('/api/hr/payroll/email-settings/zoho', { method: 'DELETE' })
      if (r.status === 423) { close(); onLocked(); return }
      if (!r.ok) { setError('Could not disconnect'); return }
      setZoho(null)
    } finally { setZohoBusy(false) }
  }

  // Sends the signed-in user's own payslip to their own email with the form as it is now.
  const sendTest = async () => {
    if (!form) return
    setTesting(true); setError('')
    try {
      const r = await fetch('/api/hr/payroll/email-settings/send-test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) })
      if (r.status === 423) { close(); onLocked(); return }
      const d = await r.json().catch(() => null)
      if (!r.ok) { setError(d?.error ?? 'Could not send the test email'); return }
      toast.success(`Test email sent to ${d.to}`, { description: `Your ${d.period} payslip, from ${d.from} via ${d.via}` })
    } catch {
      setError('Could not send the test email. Check your connection.')
    } finally { setTesting(false) }
  }

  return (
    <Dialog open={open} onOpenChange={o => { if (!o && !saving && !testing) close() }}>
      <DialogContent className="sm:max-w-xl p-0 gap-0 overflow-hidden max-h-[90vh] flex flex-col" onInteractOutside={e => e.preventDefault()}>
        <DialogHeader className="px-6 py-4 border-b shrink-0">
          <DialogTitle className="font-bold text-sm">Payslip Email Settings</DialogTitle>
          <DialogDescription className="text-xs">Used by Email Payslips. Each employee gets their payslip PDF attached, sent to the Personal Email in their employee data.</DialogDescription>
        </DialogHeader>

        <div className="px-6 py-5 space-y-4 overflow-y-auto flex-1">
          {error && <p className="text-xs text-destructive bg-destructive/10 border border-destructive/30 rounded-lg px-3 py-2">{error}</p>}
          {!form ? (
            !error && <p className="text-sm text-muted-foreground">Loading…</p>
          ) : (
            <>
              <div className="rounded-lg border px-3 py-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold">Send through Zoho Mail</p>
                  {zoho && !zohoEditing && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                      <CheckCircle2 className="size-3.5" /> Connected
                    </span>
                  )}
                </div>
                {zoho && !zohoEditing ? (
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">Payslips are sent from <span className="font-medium text-foreground">{zoho.user}</span>. Replies go to that mailbox.</p>
                    <div className="flex gap-1 shrink-0">
                      <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setZohoEditing(true)} disabled={zohoBusy}>Change</Button>
                      <Button type="button" variant="ghost" size="sm" className="h-7 text-xs text-destructive" onClick={disconnectZoho} loading={zohoBusy}>Disconnect</Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="grid sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="pe-zoho-user" className="text-xs font-semibold text-muted-foreground">Zoho mailbox</Label>
                        <Input id="pe-zoho-user" type="email" value={zohoForm.user} onChange={e => setZohoForm(f => ({ ...f, user: e.target.value }))} />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="pe-zoho-pass" className="text-xs font-semibold text-muted-foreground">Zoho app password</Label>
                        <Input id="pe-zoho-pass" type="password" autoComplete="new-password" value={zohoForm.password} onChange={e => setZohoForm(f => ({ ...f, password: e.target.value }))} placeholder="abcd efgh ijkl" />
                      </div>
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      Sign in to that mailbox in Zoho, then Zoho Accounts › Security › App Passwords › Generate. Not the normal login password.
                      {!zoho && ' Until a mailbox is connected, payslips go through Resend (often lands in spam).'}
                    </p>
                    <div className="flex gap-2 justify-end">
                      {zohoEditing && <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setZohoEditing(false)} disabled={zohoBusy}>Cancel</Button>}
                      <Button type="button" size="sm" className="h-7 text-xs" onClick={connectZoho} loading={zohoBusy} disabled={!zohoForm.user || !zohoForm.password}>Connect</Button>
                    </div>
                  </>
                )}
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="pe-from-name" className="text-xs font-semibold text-muted-foreground">Sender name</Label>
                  <Input id="pe-from-name" value={form.fromName} onChange={set('fromName')} placeholder={defaults?.fromName} />
                </div>
                {!zoho && (
                  <div className="space-y-1.5">
                    <Label htmlFor="pe-from-email" className="text-xs font-semibold text-muted-foreground">Sender email</Label>
                    <Input id="pe-from-email" type="email" value={form.fromEmail} onChange={set('fromEmail')} placeholder={defaults?.fromEmail} />
                  </div>
                )}
              </div>
              {!zoho && (
                <p className="text-[11px] text-muted-foreground -mt-2">
                  Must be on a domain verified in Resend. Leave empty to use {defaults?.fromEmail}. Replies always go to the HR person who pressed Send.
                </p>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="pe-subject" className="text-xs font-semibold text-muted-foreground">Subject</Label>
                <Input id="pe-subject" value={form.subject} onChange={set('subject')} placeholder={defaults?.subject} />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="pe-body" className="text-xs font-semibold text-muted-foreground">Email body</Label>
                  {defaults && form.body !== defaults.body && (
                    <Button type="button" variant="link" className="h-auto p-0 text-[11px]" onClick={() => setForm(f => f && { ...f, body: defaults.body })}>Reset to default</Button>
                  )}
                </div>
                <Textarea id="pe-body" rows={11} value={form.body} onChange={set('body')} placeholder={defaults?.body} className="text-sm" />
                <p className="text-[11px] text-muted-foreground">
                  Leave a blank line between paragraphs. The Samara logo, the payslip details (period, pay date, attachment), the PDF password hint and a small footer are added around it automatically.
                </p>
              </div>

              <div className="rounded-lg bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground">
                <span className="font-medium text-foreground">Placeholders</span> (subject, body and sender name):{' '}
                {PLACEHOLDERS.map((p, i) => <span key={p}>{i > 0 && ', '}<code className="text-foreground">{p}</code></span>)}
                {' '}— e.g. <code>{'{name}'}</code> → Anna Putri Lestari, <code>{'{period}'}</code> → December 2026.
              </div>
            </>
          )}
        </div>

        <DialogFooter className="px-6 py-4 border-t bg-muted/50 shrink-0">
          <Button variant="ghost" onClick={sendTest} loading={testing} disabled={!form || saving} className="mr-auto gap-1.5" title="Sends your own payslip to your Personal Email (employee data), using what's in this form">
            <Send className="size-3.5" /> Send test email
          </Button>
          <Button variant="outline" onClick={close} disabled={saving || testing}>Cancel</Button>
          <Button onClick={save} loading={saving} disabled={!form} className="font-semibold">Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
