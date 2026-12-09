'use client'

import { useState, useEffect, useCallback } from 'react'
import { Plus, CalendarDays, ClipboardList, ShieldAlert, Ship, Pencil } from 'lucide-react'
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { formatDateRange } from '@/lib/format'
import { FreelanceRecommendationsField, type FreelanceRecommendation } from './FreelanceRecommendationsField'
import { MultiFilePicker } from '@/components/ui/file-preview'
import { toast } from 'sonner'
import { countLeaveDays, holidaySetFor, type LeaveHolidayLite } from '@/lib/hr/leave-days'
import { TeamApprovedLeave } from './TeamApprovedLeave'
import { LEAVE_TYPE_OPTIONS, LeaveTypeBadge, SickLetterButton, leaveDaysHint, fetchLeaveAttachments, type LeaveType } from './leave-shared'

interface Trip { bookingCode: string; destination: string | null; startDate: string; endDate: string }
interface LeaveRequest {
  id: string
  startDate: string; endDate: string; days: number
  reason: string | null
  type: LeaveType
  status: 'PENDING' | 'PENDING_HR_APPROVAL' | 'APPROVED' | 'REJECTED'
  requestedAt: string
  decidedBy: { id: string; name: string | null } | null
  decidedAt: string | null
  decisionNote: string | null
  // Trips of your yacht (if you're crew — Work Location matches a Yacht name) that fall
  // inside this leave range, same as what HR sees when deciding on a freelance replacement.
  trips: Trip[]
  needsFreelance: boolean
  freelanceRecommendations: FreelanceRecommendation[]
  // Supervisor slots (crew: Captain + Cruise Director; others: manager) — parallel with
  // HR since 2026-11-23, the first approval finalizes the request.
  requiresCrewApproval: boolean
  crewApprovedBy: { id: string; name: string | null } | null
  crewApprovedAt: string | null
  crewDecisionNote: string | null
  // Crew two-step (since 2026-11-09): Captain first, then Cruise Director if the yacht
  // has one (crewApproved* above = the CD step). Both false on legacy single-step rows.
  requiresCaptainApproval: boolean
  captainApprovedBy: { id: string; name: string | null } | null
  captainApprovedAt: string | null
  captainDecisionNote: string | null
  requiresCdApproval: boolean
  // Manager stage 1 (non-crew, manager has an ERP login) — see LeaveRequest.requiresManagerApproval.
  requiresManagerApproval: boolean
  managerApprovedBy: { id: string; name: string | null } | null
  managerApprovedAt: string | null
  managerDecisionNote: string | null
  // Who the request is still waiting on (pending only) — see resolveLeaveWaitingOn.
  waitingOn: string | null
}

const STATUS_TONE: Record<string, StatusTone> = {
  PENDING: 'warning',
  PENDING_HR_APPROVAL: 'info',
  APPROVED: 'success',
  REJECTED: 'destructive',
}

function statusLabel(r: LeaveRequest): string {
  // Parallel approval (supervisor(s) + HR at once) — "Waiting: …" shows who can still decide.
  if (r.status === 'PENDING' || r.status === 'PENDING_HR_APPROVAL') return 'Pending'
  return r.status.charAt(0) + r.status.slice(1).toLowerCase()
}


export default function MyLeaveRequestsPage() {
  const [loading, setLoading] = useState(true)
  const [linked, setLinked] = useState(true)
  const [isFreelance, setIsFreelance] = useState(false)
  const [isCrew, setIsCrew] = useState(false)
  const [locationId, setLocationId] = useState<string | null>(null)
  const [holidays, setHolidays] = useState<LeaveHolidayLite[]>([])
  const [leaveBalance, setLeaveBalance] = useState<number | null>(null)
  const [requests, setRequests] = useState<LeaveRequest[]>([])

  const [modal, setModal] = useState(false)
  // Set while editing a still-pending request (PUT /api/hr/leave-requests/[id]); null = new request.
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<{ type: LeaveType; startDate: string; endDate: string; reason: string; needsFreelance: boolean; freelanceRecommendations: FreelanceRecommendation[]; attachments: string[] }>({
    type: 'LEAVE', startDate: '', endDate: '', reason: '', needsFreelance: false, freelanceRecommendations: [], attachments: [],
  })
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    const [res, hRes] = await Promise.all([fetch('/api/hr/leave-requests/mine'), fetch('/api/hr/leave-requests/holidays')])
    if (hRes.ok) setHolidays(await hRes.json())
    if (res.ok) {
      const data = await res.json()
      setLocationId(data.employee?.locationId ?? null)
      setLinked(data.linked)
      setIsFreelance(data.employee?.employmentStatus === 'Freelance')
      setIsCrew(!!data.employee?.isCrew)
      setLeaveBalance(data.employee?.leaveBalance ?? null)
      setRequests(data.requests ?? [])
    }
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  // Same countLeaveDays the server uses: crew count every calendar day (they work
  // weekends too), everyone else skips Sat/Sun and National Holidays (set by HR) for
  // their work location, since those were never working days.
  const days = form.startDate && form.endDate ? (() => {
    const start = new Date(form.startDate)
    const end = new Date(form.endDate)
    if (end < start) return 0
    return countLeaveDays(start, end, isCrew, holidaySetFor(holidays, locationId))
  })() : 0
  const overBalance = form.type === 'LEAVE' && leaveBalance != null && days > leaveBalance

  function openAdd() { setEditingId(null); setForm({ type: 'LEAVE', startDate: '', endDate: '', reason: '', needsFreelance: false, freelanceRecommendations: [], attachments: [] }); setFormError(''); setModal(true) }

  async function openEdit(r: LeaveRequest) {
    setEditingId(r.id); setFormError('')
    setForm({
      type: r.type, startDate: r.startDate.slice(0, 10), endDate: r.endDate.slice(0, 10), reason: r.reason ?? '',
      needsFreelance: r.needsFreelance, freelanceRecommendations: r.freelanceRecommendations, attachments: [],
    })
    setModal(true)
    if (r.type === 'SICK') {
      const files = await fetchLeaveAttachments(r.id)
      setForm(f => ({ ...f, attachments: f.attachments.length ? f.attachments : files }))
    }
  }

  async function save() {
    if (!form.startDate || !form.endDate) { setFormError('Please select a date range'); return }
    if (overBalance) { setFormError(`You only have ${leaveBalance} day${leaveBalance !== 1 ? 's' : ''} of leave remaining`); return }
    setSaving(true); setFormError('')
    const res = await fetch(editingId ? `/api/hr/leave-requests/${editingId}` : '/api/hr/leave-requests/mine', {
      method: editingId ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...form, attachments: form.type === 'SICK' ? form.attachments : [] }),
    })
    const data = await res.json()
    if (!res.ok) { setFormError(data.error ?? 'An error occurred'); setSaving(false); return }
    if (editingId) toast.success('Request updated')
    setModal(false); setSaving(false); setEditingId(null); load()
  }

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
        <div>
          <h2 className="text-2xl font-bold tracking-tight">Leave Request</h2>
          <p className="text-muted-foreground text-sm mt-1">Request time off and track your approval status</p>
        </div>
        <div className="rounded-xl border bg-warning/10 border-warning/30 px-6 py-10 text-center">
          <ShieldAlert className="h-8 w-8 mx-auto mb-3 text-warning" />
          <p className="font-medium text-sm">Your account isn&apos;t linked to an HR employee profile yet</p>
          <p className="text-muted-foreground text-sm mt-1">Ask an Admin to link your login to an employee record under Team, then you&apos;ll be able to request leave here.</p>
        </div>
        <TeamApprovedLeave />
      </div>
    )
  }

  if (isFreelance) {
    return (
      <div className="space-y-6">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">Leave Request</h2>
          <p className="text-muted-foreground text-sm mt-1">Request time off and track your approval status</p>
        </div>
        <div className="rounded-xl border bg-muted/40 px-6 py-10 text-center">
          <ShieldAlert className="h-8 w-8 mx-auto mb-3 text-muted-foreground" />
          <p className="font-medium text-sm">Leave requests aren&apos;t available for Freelance staff</p>
          <p className="text-muted-foreground text-sm mt-1">Freelance employees aren&apos;t on the leave-accrual system.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">Leave Request</h2>
          <p className="text-muted-foreground text-sm mt-1">
            Request leave or WFH and track your approval status
            {leaveBalance != null && <> · <span className="font-medium text-foreground">{leaveBalance} day{leaveBalance !== 1 ? 's' : ''}</span> remaining</>}
          </p>
        </div>
        <Button onClick={openAdd}>
          <Plus /> Request Leave
        </Button>
      </div>

      <div className="rounded-xl border overflow-hidden">
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead className="bg-muted/50 text-xs text-muted-foreground">
            <tr>
              <th className="text-left px-4 py-3 font-medium">Type</th>
              <th className="text-left px-4 py-3 font-medium">Dates</th>
              <th className="text-center px-4 py-3 font-medium">Days</th>
              <th className="text-left px-4 py-3 font-medium">Trips Affected</th>
              <th className="text-left px-4 py-3 font-medium">Reason</th>
              <th className="text-left px-4 py-3 font-medium">Recommendation</th>
              <th className="text-center px-4 py-3 font-medium">Status</th>
              <th className="text-left px-4 py-3 font-medium">Decision Note</th>
              <th className="px-4 py-3"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {requests.length === 0 ? (
              <tr><td colSpan={9} className="text-center py-12 text-muted-foreground text-sm">
                <ClipboardList className="h-8 w-8 mx-auto mb-2 opacity-20" />
                You haven&apos;t requested any leave, sick leave or WFH yet.
              </td></tr>
            ) : requests.map(r => (
              <tr key={r.id} className="hover:bg-muted/30 transition-colors">
                <td className="px-4 py-3">
                  <LeaveTypeBadge type={r.type} className="mb-0.5" />
                  {r.type === 'SICK' && <div><SickLetterButton requestId={r.id} employeeName="my sick leave" size="xs" /></div>}
                </td>
                <td className="px-4 py-3 text-muted-foreground text-xs whitespace-nowrap">{formatDateRange(r.startDate, r.endDate)}</td>
                <td className="px-4 py-3 text-center font-semibold">{r.days}</td>
                <td className="px-4 py-3 text-xs">
                  {r.trips.length === 0 ? (
                    <span className="text-muted-foreground">—</span>
                  ) : (
                    <div className="space-y-1">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-info/15 text-info font-medium">
                        <Ship className="h-3 w-3" /> {r.trips.length} trip{r.trips.length !== 1 ? 's' : ''}
                      </span>
                      <div className="text-muted-foreground space-y-0.5">
                        {r.trips.map(t => (
                          <p key={t.bookingCode} className="whitespace-nowrap">
                            <span className="font-mono">{t.bookingCode}</span> ({formatDateRange(t.startDate, t.endDate)})
                          </p>
                        ))}
                      </div>
                    </div>
                  )}
                </td>
                <td className="px-4 py-3 text-muted-foreground text-xs max-w-48 truncate" title={r.reason ?? undefined}>{r.reason ?? '—'}</td>
                <td className="px-4 py-3 text-xs">
                  {!r.needsFreelance ? (
                    <span className="text-muted-foreground">—</span>
                  ) : r.freelanceRecommendations.length === 0 ? (
                    <span className="text-warning">Needed — no contact yet</span>
                  ) : (
                    <div className="space-y-0.5">
                      {r.freelanceRecommendations.map(fr => (
                        <p key={fr.id} className="whitespace-nowrap"><span className="font-medium">{fr.name || '—'}</span>{fr.phone && <span className="text-muted-foreground"> · {fr.phone}</span>}</p>
                      ))}
                    </div>
                  )}
                </td>
                <td className="px-4 py-3 text-center">
                  <StatusBadge tone={STATUS_TONE[r.status]}>{statusLabel(r)}</StatusBadge>
                  {r.waitingOn && <p className="text-[11px] text-muted-foreground mt-1 leading-tight">Waiting: {r.waitingOn}</p>}
                </td>
                <td className="px-4 py-3 text-muted-foreground text-xs max-w-48 truncate" title={r.decisionNote ?? r.managerDecisionNote ?? r.crewDecisionNote ?? undefined}>
                  {r.decisionNote ?? r.managerDecisionNote ?? r.crewDecisionNote ?? '—'}
                </td>
                <td className="px-4 py-3 text-right">
                  {/* Editable until someone approves (or HR rejects) it. */}
                  {(r.status === 'PENDING' || r.status === 'PENDING_HR_APPROVAL') && (
                    <Button variant="ghost" size="sm" onClick={() => openEdit(r)}><Pencil /> Edit</Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </div>

      <TeamApprovedLeave />

      <Dialog open={modal} onOpenChange={o => { if (!o) setModal(false) }}>
        <DialogContent aria-describedby={undefined} className="sm:max-w-md p-0 gap-0 overflow-hidden max-h-[90vh] flex flex-col" onInteractOutside={e => e.preventDefault()}>
          <DialogHeader className="flex-row items-center gap-2 text-left px-6 py-4 border-b shrink-0">
            <CalendarDays className="h-4 w-4 text-primary-strong" />
            <DialogTitle className="font-bold text-sm">{editingId ? 'Edit ' : 'Request '}{form.type === 'WFH' ? 'WFH' : form.type === 'SICK' ? 'Sick Leave' : 'Leave'}</DialogTitle>
          </DialogHeader>
          <div className="px-6 py-5 space-y-4 overflow-y-auto">
            {formError && <p className="text-xs text-destructive bg-destructive/10 border border-destructive/30 rounded-lg px-3 py-2">{formError}</p>}
            <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-muted">
              {LEAVE_TYPE_OPTIONS.map(({ value: t, label }) => (
                <button key={t} type="button" aria-pressed={form.type === t} onClick={() => setForm(f => ({ ...f, type: t, needsFreelance: t === 'WFH' ? false : f.needsFreelance, freelanceRecommendations: t === 'WFH' ? [] : f.freelanceRecommendations }))}
                  className={`h-8 rounded-md text-sm font-medium transition-colors ${form.type === t ? 'bg-card shadow-sm text-primary-strong' : 'text-muted-foreground hover:text-foreground'}`}>
                  {t === 'WFH' ? 'Work From Home' : label}
                </button>
              ))}
            </div>
            {form.type === 'LEAVE' && leaveBalance != null && (
              <div className="flex items-center justify-between rounded-lg bg-primary/10 border border-primary/30 px-3 py-2 text-xs">
                <span className="text-muted-foreground">Leave Balance</span>
                <span className="font-semibold text-primary-strong">{leaveBalance} day{leaveBalance !== 1 ? 's' : ''} remaining</span>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="my-leave-start" className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Start Date</Label>
                <Input id="my-leave-start" type="date" className="h-10"
                  value={form.startDate} onChange={e => setForm(f => ({ ...f, startDate: e.target.value }))} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="my-leave-end" className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">End Date</Label>
                <Input id="my-leave-end" type="date" className="h-10"
                  value={form.endDate} onChange={e => setForm(f => ({ ...f, endDate: e.target.value }))} />
              </div>
            </div>
            {days > 0 && (
              <p className={`text-xs ${overBalance ? 'text-destructive font-medium' : 'text-muted-foreground'}`}>
                {leaveDaysHint(form.type, days)}
                {overBalance && ' — exceeds your remaining balance'}
              </p>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="my-leave-reason" className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Reason</Label>
              <Textarea id="my-leave-reason" rows={2} className="resize-none"
                value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} />
            </div>
            {form.type === 'SICK' && (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Doctor&apos;s Letter (Surat Sakit) <span className="normal-case font-normal">(optional)</span></p>
                <MultiFilePicker files={form.attachments} onChange={files => setForm(f => ({ ...f, attachments: files.slice(0, 5) }))} />
                <p className="text-[11px] text-muted-foreground">Photo or PDF, up to 5 files. Optional.</p>
              </div>
            )}
            {form.type !== 'WFH' && <label className="flex items-center gap-2 text-sm cursor-pointer select-none">
              <input type="checkbox" className="h-4 w-4 accent-primary" checked={form.needsFreelance}
                onChange={e => setForm(f => ({ ...f, needsFreelance: e.target.checked, freelanceRecommendations: e.target.checked ? f.freelanceRecommendations : [] }))} />
              Need a freelance replacement for the trips I&apos;ll miss?
            </label>}
            {form.needsFreelance && (
              <FreelanceRecommendationsField value={form.freelanceRecommendations} onChange={v => setForm(f => ({ ...f, freelanceRecommendations: v }))} />
            )}
          </div>
          <DialogFooter className="px-6 py-4 border-t bg-muted/50 shrink-0">
            <Button variant="outline" onClick={() => setModal(false)}>Cancel</Button>
            <Button onClick={save} loading={saving} disabled={overBalance} className="font-semibold">
              {saving ? (editingId ? 'Saving…' : 'Submitting…') : editingId ? 'Save Changes' : 'Submit'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
