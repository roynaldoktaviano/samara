'use client'

import { useCallback, useEffect, useState } from 'react'
import { Send } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

type Settings = { fromEmail: string | null; fromName: string; subject: string; body: string }
type Form = { fromEmail: string; fromName: string; subject: string; body: string }

const PLACEHOLDERS = ['{firstName}', '{name}', '{period}', '{company}']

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

  // State resets on close (not when opening), so the effect below only fetches.
  const close = useCallback(() => { setForm(null); setError(''); onOpenChange(false) }, [onOpenChange])

  useEffect(() => {
    if (!open) return
    fetch('/api/hr/payroll/email-settings')
      .then(async r => {
        if (r.status === 423) { close(); onLocked(); return }
        if (!r.ok) throw new Error()
        const d = await r.json() as { settings: Settings; defaults: Settings }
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

  // Sends the signed-in user's own payslip to their own email with the form as it is now.
  const sendTest = async () => {
    if (!form) return
    setTesting(true); setError('')
    try {
      const r = await fetch('/api/hr/payroll/email-settings/send-test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) })
      if (r.status === 423) { close(); onLocked(); return }
      const d = await r.json().catch(() => null)
      if (!r.ok) { setError(d?.error ?? 'Could not send the test email'); return }
      toast.success(`Test email sent to ${d.to}`, { description: `Your ${d.period} payslip, from ${d.from}` })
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
              <div className="grid sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="pe-from-name" className="text-xs font-semibold text-muted-foreground">Sender name</Label>
                  <Input id="pe-from-name" value={form.fromName} onChange={set('fromName')} placeholder={defaults?.fromName} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pe-from-email" className="text-xs font-semibold text-muted-foreground">Sender email</Label>
                  <Input id="pe-from-email" type="email" value={form.fromEmail} onChange={set('fromEmail')} placeholder={defaults?.fromEmail} />
                </div>
              </div>
              <p className="text-[11px] text-muted-foreground -mt-2">
                Must be on a domain verified in Resend. Leave empty to use {defaults?.fromEmail}. Replies always go to the HR person who pressed Send.
              </p>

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
                {' '}— e.g. <code>{'{firstName}'}</code> → Anna, <code>{'{period}'}</code> → December 2026.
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
