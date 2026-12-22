'use client'

import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Mail } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { formatDate } from '@/lib/format'

interface Recipient {
  entryId: string
  name: string
  email: string | null
  problem: string | null
  lastSentAt: string | null
  lastSentTo: string | null
  lastSentBy: string | null
}
interface Preview { allowed: boolean; locations: string[]; status: string; recipients: Recipient[]; from: string; subject: string }

// HR › Payroll › period › Email Payslips. Each picked employee gets their own payslip PDF.
// See api/hr/payroll/periods/[id]/email-payslips.
export function EmailPayslipsDialog({ periodId, periodLabel, open, onOpenChange, onLocked }: {
  periodId: string
  periodLabel: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onLocked: () => void
}) {
  const [data, setData] = useState<Preview | null>(null)
  const [failedLoad, setFailedLoad] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [sending, setSending] = useState(false)
  const [result, setResult] = useState<{ sent: number; failed: { name: string; error: string }[]; closed?: boolean } | null>(null)
  const confirm = useConfirm()

  useEffect(() => {
    if (!open) return
    setData(null); setFailedLoad(false); setResult(null)
    fetch(`/api/hr/payroll/periods/${periodId}/email-payslips`)
      .then(async r => {
        if (r.status === 423) { onOpenChange(false); onLocked(); return }
        if (!r.ok) throw new Error()
        const d = await r.json() as Preview
        setData(d)
        // Pre-tick everyone who can be emailed and hasn't been yet — resending is a deliberate tick.
        setPicked(new Set(d.recipients.filter(x => !x.problem && !x.lastSentAt).map(x => x.entryId)))
      })
      .catch(() => setFailedLoad(true))
  }, [open, periodId, onLocked, onOpenChange])

  const sendable = useMemo(() => data?.recipients.filter(r => !r.problem) ?? [], [data])
  const allPicked = sendable.length > 0 && sendable.every(r => picked.has(r.entryId))
  const toggle = (id: string, on: boolean) => setPicked(p => { const n = new Set(p); if (on) n.add(id); else n.delete(id); return n })

  const send = async () => {
    const resends = data!.recipients.filter(r => picked.has(r.entryId) && r.lastSentAt).length
    const ok = await confirm({
      title: `Email ${picked.size} payslip${picked.size === 1 ? '' : 's'}?`,
      description: `Each employee gets their own ${periodLabel} payslip as a PDF attachment.${resends ? ` ${resends} of them already received it — they will get it again.` : ''}${data!.status === 'OPEN' ? ' Sending closes this period and locks its figures, so make sure they are final.' : ''}`,
      confirmLabel: 'Send',
    })
    if (!ok) return
    setSending(true)
    try {
      const r = await fetch(`/api/hr/payroll/periods/${periodId}/email-payslips`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ entryIds: [...picked] }),
      })
      if (r.status === 423) { onOpenChange(false); onLocked(); return }
      const d = await r.json().catch(() => null)
      if (!r.ok) { toast.error(d?.error ?? 'Could not send the payslips'); return }
      setResult(d)
      if (d.sent) toast.success(`${d.sent} payslip${d.sent === 1 ? '' : 's'} emailed`)
    } catch {
      toast.error('Could not send the payslips. Check your connection — some may already have gone out.')
    } finally { setSending(false) }
  }

  return (
    <Dialog open={open} onOpenChange={o => { if (!sending) onOpenChange(o) }}>
      <DialogContent className="sm:max-w-xl p-0 gap-0 overflow-hidden max-h-[85vh] flex flex-col" onInteractOutside={e => e.preventDefault()}>
        <DialogHeader className="px-6 py-4 border-b shrink-0">
          <DialogTitle className="font-bold text-sm pr-6">Email Payslips — {periodLabel}</DialogTitle>
          <DialogDescription className="text-xs">
            {data ? `${data.locations.join(', ')} staff only. ` : ''}Sent to the work email, or the personal email when there is none.
            {data && <span className="block mt-1">From <span className="text-foreground">{data.from}</span> · Subject <span className="text-foreground">{data.subject}</span></span>}
          </DialogDescription>
        </DialogHeader>

        <div className="overflow-y-auto flex-1">
          {result ? (
            <div className="p-6 space-y-3 text-sm">
              <p className="flex items-center gap-2 font-medium"><CheckCircle2 className="size-4 text-success" />{result.sent} payslip{result.sent === 1 ? '' : 's'} emailed.</p>
              {result.closed && <p className="text-xs text-muted-foreground">{periodLabel} is now Closed. Use Reopen on the period if a figure needs fixing.</p>}
              {result.failed.length > 0 && (
                <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 space-y-1">
                  <p className="font-medium text-destructive">{result.failed.length} not sent:</p>
                  {result.failed.map(f => <p key={f.name} className="text-xs"><span className="font-medium">{f.name}</span> — {f.error}</p>)}
                </div>
              )}
            </div>
          ) : failedLoad ? (
            <p className="p-6 text-sm text-muted-foreground">The list could not be loaded. Close and try again.</p>
          ) : !data ? (
            <p className="p-6 text-sm text-muted-foreground">Loading…</p>
          ) : !data.allowed ? (
            <p className="p-6 text-sm text-muted-foreground">Payslips can be emailed from the December 2026 period onwards. Earlier periods were test runs.</p>
          ) : !data.recipients.length ? (
            <p className="p-6 text-sm text-muted-foreground">No {data.locations.join('/')} employees in this period.</p>
          ) : (
            <div className="divide-y">
              <label className="flex items-center gap-3 px-6 py-2.5 bg-muted/40 text-xs font-medium text-muted-foreground cursor-pointer">
                <Checkbox checked={allPicked} onCheckedChange={v => setPicked(v ? new Set(sendable.map(r => r.entryId)) : new Set())} disabled={!sendable.length} />
                Select all ({sendable.length})
              </label>
              {data.recipients.map(r => (
                <label key={r.entryId} className={`flex items-start gap-3 px-6 py-2.5 ${r.problem ? 'opacity-70' : 'cursor-pointer hover:bg-muted/40'}`}>
                  <Checkbox className="mt-0.5" checked={picked.has(r.entryId)} onCheckedChange={v => toggle(r.entryId, !!v)} disabled={!!r.problem} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{r.name}</span>
                    {r.problem
                      ? <span className="flex items-center gap-1 text-xs text-destructive"><AlertTriangle className="size-3" />{r.problem}</span>
                      : <span className="block text-xs text-muted-foreground truncate">{r.email}</span>}
                    {r.lastSentAt && (
                      <span className="block text-[11px] text-success">Sent {formatDate(r.lastSentAt)}{r.lastSentTo ? ` to ${r.lastSentTo}` : ''}{r.lastSentBy ? ` by ${r.lastSentBy}` : ''}</span>
                    )}
                  </span>
                </label>
              ))}
            </div>
          )}
        </div>

        <DialogFooter className="px-6 py-4 border-t bg-muted/50 shrink-0">
          {result ? (
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)} disabled={sending}>Cancel</Button>
              <Button onClick={send} loading={sending} disabled={!picked.size || !data?.allowed} className="gap-1.5 font-semibold">
                <Mail className="size-3.5" /> Send {picked.size || ''}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
