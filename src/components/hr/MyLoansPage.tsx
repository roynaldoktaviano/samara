'use client'

import { useState, useEffect, useCallback } from 'react'
import { useSession } from 'next-auth/react'
import { Plus, HandCoins, ClipboardList, ShieldAlert } from 'lucide-react'
import { RupiahInput } from '@/components/ui/rupiah-input'
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { NativeSelect } from '@/components/ui/native-select'
import { Label } from '@/components/ui/label'
import { formatDate, formatMoney } from '@/lib/format'
import { isValidLoanTerm, LOAN_TERM_ERROR, LOAN_TERM_OPTIONS } from '@/lib/loan-rules'

type LoanStatus = 'PENDING_HR' | 'PENDING_FINANCE' | 'PENDING_SPECIAL' | 'APPROVED' | 'REJECTED'

interface MyLoan {
  id: string
  amount: number
  termMonths: number
  reason: string | null
  status: LoanStatus
  requestedAt: string
  approvedAmount: number | null
  approvedTermMonths: number | null
  hrNote: string | null
  financeNote: string | null
  specialNote: string | null
  outstanding: number
}

const STATUS_LABEL: Record<LoanStatus, string> = {
  PENDING_HR: 'Pending HR', PENDING_FINANCE: 'Pending Finance',
  PENDING_SPECIAL: 'Pending Final Approval', APPROVED: 'Approved', REJECTED: 'Rejected',
}
const STATUS_TONE: Record<LoanStatus, StatusTone> = {
  PENDING_HR: 'warning', PENDING_FINANCE: 'warning', PENDING_SPECIAL: 'warning',
  APPROVED: 'success', REJECTED: 'destructive',
}

const EMPTY_FORM = { amount: '', termMonths: '', reason: '' }

export default function MyLoansPage() {
  const { data: session } = useSession()
  const accountName = session?.user?.name ?? ''

  const [loading, setLoading] = useState(true)
  const [linked, setLinked] = useState(true)
  const [loans, setLoans] = useState<MyLoan[]>([])

  const [modal, setModal] = useState(false)
  const [form, setForm] = useState(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')

  const fetchLoans = useCallback(() => fetch('/api/hr/loans/mine')
    .then(r => r.ok ? r.json() : null)
    .then(data => {
      if (data) { setLinked(data.linked); setLoans(data.loans ?? []) }
      setLoading(false)
    })
    .catch(() => setLoading(false)), [])

  useEffect(() => { fetchLoans() }, [fetchLoans])

  function openAdd() { setForm(EMPTY_FORM); setFormError(''); setModal(true) }

  async function save() {
    const term = Number(form.termMonths)
    if (!form.amount || Number(form.amount) <= 0) { setFormError('Please enter the loan amount'); return }
    if (!form.reason.trim()) { setFormError('Please give a reason for the loan'); return }
    if (!isValidLoanTerm(term)) { setFormError(LOAN_TERM_ERROR); return }
    setSaving(true); setFormError('')
    const res = await fetch('/api/hr/loans/mine', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: Number(form.amount), termMonths: term, reason: form.reason.trim() }),
    })
    const data = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { setFormError(data.error ?? 'An error occurred'); return }
    setModal(false); fetchLoans()
  }

  const header = (
    <div>
      <h2 className="text-2xl font-bold tracking-tight">Loan Request</h2>
      <p className="text-muted-foreground text-sm mt-1">Request an employee loan, repaid in monthly payroll deductions</p>
    </div>
  )

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-48 rounded bg-muted animate-pulse" />
        <div className="rounded-lg border overflow-hidden animate-pulse">
          <div className="h-10 bg-muted/50 border-b" />
          {[...Array(3)].map((_, i) => <div key={i} className="px-5 py-4 border-t flex gap-4"><div className="h-4 w-40 rounded bg-muted" /><div className="h-4 w-20 rounded bg-muted" /></div>)}
        </div>
      </div>
    )
  }

  if (!linked) {
    return (
      <div className="space-y-6">
        {header}
        <div className="rounded-xl border bg-warning/10 border-warning/30 px-6 py-10 text-center">
          <ShieldAlert className="h-8 w-8 mx-auto mb-3 text-warning" />
          <p className="font-medium text-sm">Your account isn&apos;t linked to an HR employee profile yet</p>
          <p className="text-muted-foreground text-sm mt-1">Ask an Admin to link your login to an employee record under Team, then you&apos;ll be able to request a loan here.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        {header}
        <Button onClick={openAdd}>
          <Plus /> Request Loan
        </Button>
      </div>

      <div className="rounded-xl border overflow-hidden">
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead className="bg-muted/50 text-xs text-muted-foreground">
            <tr>
              <th className="text-left px-4 py-3 font-medium">Requested</th>
              <th className="text-right px-4 py-3 font-medium">Amount</th>
              <th className="text-center px-4 py-3 font-medium">Tenor</th>
              <th className="text-left px-4 py-3 font-medium">Reason</th>
              <th className="text-right px-4 py-3 font-medium">Outstanding</th>
              <th className="text-center px-4 py-3 font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {loans.length === 0 ? (
              <tr><td colSpan={6} className="text-center py-12 text-muted-foreground text-sm">
                <ClipboardList className="h-8 w-8 mx-auto mb-2 opacity-20" />
                You haven&apos;t requested any loans yet.
              </td></tr>
            ) : loans.map(l => {
              const note = l.specialNote || l.financeNote || l.hrNote
              const changed = l.status === 'APPROVED' && l.approvedAmount != null && l.approvedTermMonths != null &&
                (l.approvedAmount !== l.amount || l.approvedTermMonths !== l.termMonths)
              return (
                <tr key={l.id} className="hover:bg-muted/30 transition-colors align-top">
                  <td className="px-4 py-3 font-medium whitespace-nowrap">
                    <span className="flex items-center gap-1.5"><HandCoins className="h-3.5 w-3.5 text-muted-foreground shrink-0" />{formatDate(l.requestedAt, 'long')}</span>
                  </td>
                  <td className="px-4 py-3 text-right font-medium whitespace-nowrap">
                    {formatMoney(l.amount)}
                    {changed && <p className="text-xs text-warning font-normal mt-0.5">Approved {formatMoney(l.approvedAmount!)}</p>}
                  </td>
                  <td className="px-4 py-3 text-center text-muted-foreground whitespace-nowrap">
                    {l.termMonths} mo
                    {changed && l.approvedTermMonths !== l.termMonths && <p className="text-xs text-warning mt-0.5">Approved {l.approvedTermMonths} mo</p>}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground text-xs max-w-64">
                    <p className="truncate" title={l.reason ?? ''}>{l.reason ?? '—'}</p>
                    {l.status === 'REJECTED' && note && <p className="mt-1 text-destructive truncate" title={note}>{note}</p>}
                  </td>
                  <td className="px-4 py-3 text-right text-muted-foreground whitespace-nowrap">{l.status === 'APPROVED' ? formatMoney(l.outstanding) : '—'}</td>
                  <td className="px-4 py-3 text-center">
                    <StatusBadge tone={STATUS_TONE[l.status]}>{STATUS_LABEL[l.status]}</StatusBadge>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table></div>
      </div>

      <Dialog open={modal} onOpenChange={o => { if (!o) setModal(false) }}>
        <DialogContent aria-describedby={undefined} className="sm:max-w-md p-0 gap-0 max-h-[92vh] overflow-y-auto" onInteractOutside={e => e.preventDefault()}>
          <DialogHeader className="flex-row items-center gap-2 text-left px-6 py-4 border-b">
            <HandCoins className="h-4 w-4 text-primary-strong" />
            <DialogTitle className="font-bold text-sm">Request Loan</DialogTitle>
          </DialogHeader>
          <div className="px-6 py-5 space-y-4">
            {formError && <p className="text-xs text-destructive bg-destructive/10 border border-destructive/30 rounded-lg px-3 py-2">{formError}</p>}
            <div className="space-y-1.5">
              <Label htmlFor="my-loan-name" className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Name</Label>
              <Input id="my-loan-name" className="h-10" value={accountName} disabled readOnly />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="my-loan-amount" className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Loan Amount <span className="text-destructive">*</span></Label>
              <RupiahInput id="my-loan-amount" required className="h-10" value={form.amount} onChange={digits => setForm(f => ({ ...f, amount: digits }))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="my-loan-reason" className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Reason <span className="text-destructive">*</span></Label>
              <Textarea id="my-loan-reason" rows={3} required className="resize-none"
                placeholder="What is the loan for?" value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="my-loan-term" className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Tenor <span className="text-destructive">*</span></Label>
              <NativeSelect id="my-loan-term" required className="h-10" value={form.termMonths} onChange={e => setForm(f => ({ ...f, termMonths: e.target.value }))}>
                <option value="" disabled>Select tenor</option>
                {LOAN_TERM_OPTIONS.map(m => <option key={m} value={m}>{m} month{m !== 1 ? 's' : ''}</option>)}
              </NativeSelect>
              {form.amount && form.termMonths && (
                <p className="text-xs text-muted-foreground">≈ {formatMoney(Math.floor(Number(form.amount) / Number(form.termMonths)))} / month deducted from payroll</p>
              )}
            </div>
          </div>
          <DialogFooter className="px-6 py-4 border-t bg-muted/50">
            <Button variant="outline" onClick={() => setModal(false)}>Cancel</Button>
            <Button onClick={save} loading={saving} className="font-semibold">
              {saving ? 'Submitting…' : 'Submit'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
