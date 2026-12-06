'use client'

// Chat › Notification Health — who actually gets new-lead / chat / finance notifications on their
// phone. A device counts as working only when its own service worker confirmed a push arrived
// (delivery receipt), not when Apple / Google merely accepted it: those accept pushes for
// registrations the phone has silently dropped. Data: /api/push/health.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { BellRing, BellOff, HelpCircle, Laptop, RefreshCw, Smartphone, Tablet, Info } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatDate, formatRelative } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { PushAccountState, PushDeviceState } from '@/lib/push-health'
import type { NotificationHealthPerson } from '@/app/api/push/health/route'

const ACCOUNT: Record<PushAccountState, { label: string; tone: StatusTone; rank: number }> = {
  broken:     { label: 'Phone stopped receiving', tone: 'destructive', rank: 0 },
  none:       { label: 'No device',               tone: 'destructive', rank: 1 },
  'no-phone': { label: 'Computer only',            tone: 'warning',     rank: 2 },
  unverified: { label: 'Not verified yet',         tone: 'neutral',     rank: 3 },
  ok:         { label: 'Receiving on phone',       tone: 'success',     rank: 4 },
}

const DEVICE: Record<PushDeviceState, { label: string; tone: StatusTone }> = {
  healthy: { label: 'Receiving', tone: 'success' },
  pending: { label: 'Waiting', tone: 'info' },
  broken:  { label: 'Not arriving', tone: 'destructive' },
  unknown: { label: 'Not tested yet', tone: 'neutral' },
}

const SALES_ROLES = new Set(['SALES', 'SALES_MARKETING'])
const roleLabel = (r: string) => r.split('_').map(w => w[0] + w.slice(1).toLowerCase()).join(' ')

export default function NotificationHealth() {
  const [people, setPeople] = useState<NotificationHealthPerson[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [salesOnly, setSalesOnly] = useState(true)

  const fetchHealth = useCallback(async () => {
    try {
      const res = await fetch('/api/push/health')
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to load')
      setPeople(data.people)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load')
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    fetch('/api/push/health').then(async res => {
      const data = await res.json()
      if (cancelled) return
      if (res.ok) setPeople(data.people)
      else setError(data.error ?? 'Failed to load')
    }).catch(() => { if (!cancelled) setError('Failed to load') })
    return () => { cancelled = true }
  }, [])

  async function refresh() {
    setLoading(true)
    await fetchHealth()
    setLoading(false)
  }

  const shown = useMemo(() => (people ?? [])
    .filter(p => !salesOnly || SALES_ROLES.has(p.role))
    .sort((a, b) => ACCOUNT[a.account].rank - ACCOUNT[b.account].rank || b.notices24h - a.notices24h || a.name.localeCompare(b.name)),
  [people, salesOnly])

  const counts = useMemo(() => {
    const c = { ok: 0, attention: 0, unverified: 0 }
    for (const p of shown) {
      if (p.account === 'ok') c.ok++
      else if (p.account === 'unverified') c.unverified++
      else c.attention++
    }
    return c
  }, [shown])

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Notification Health</h1>
          <p className="text-sm text-muted-foreground">Whether new leads, chats and finance updates actually reach each person’s phone.</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-md border p-0.5 text-xs">
            {([[true, 'Sales'], [false, 'Everyone']] as const).map(([v, label]) => (
              <button key={label} type="button" onClick={() => setSalesOnly(v)}
                className={cn('px-2.5 py-1 rounded-sm transition-colors', salesOnly === v ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground')}>
                {label}
              </button>
            ))}
          </div>
          <Button variant="outline" size="sm" onClick={refresh} loading={loading}>
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <SummaryCard icon={<BellRing className="h-4 w-4" />} tone="text-success" label="Receiving on phone" value={counts.ok} loading={!people} />
        <SummaryCard icon={<BellOff className="h-4 w-4" />} tone="text-destructive" label="Needs attention" value={counts.attention} loading={!people} />
        <SummaryCard icon={<HelpCircle className="h-4 w-4" />} tone="text-muted-foreground" label="Not verified yet" value={counts.unverified} loading={!people} />
      </div>

      <Card>
        <CardContent className="p-0">
          {error ? (
            <p className="p-6 text-sm text-destructive">{error}</p>
          ) : !people ? (
            <div className="p-4 space-y-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Person</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Devices</TableHead>
                  <TableHead>Last arrived</TableHead>
                  <TableHead className="text-right">Notices (24h)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map(p => (
                  <TableRow key={p.id} className="align-top">
                    <TableCell>
                      <p className="font-medium">{p.name}</p>
                      <p className="text-xs text-muted-foreground">{roleLabel(p.role)}</p>
                    </TableCell>
                    <TableCell><StatusBadge tone={ACCOUNT[p.account].tone} dot>{ACCOUNT[p.account].label}</StatusBadge></TableCell>
                    <TableCell>
                      {p.devices.length === 0 ? (
                        <span className="text-xs text-muted-foreground">—</span>
                      ) : (
                        <ul className="space-y-1.5">
                          {p.devices.map(d => (
                            <li key={d.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                              {d.kind === 'phone' ? <Smartphone className="h-3.5 w-3.5 text-muted-foreground" /> : d.kind === 'tablet' ? <Tablet className="h-3.5 w-3.5 text-muted-foreground" /> : <Laptop className="h-3.5 w-3.5 text-muted-foreground" />}
                              <span className="font-medium">{d.label}</span>
                              <StatusBadge size="sm" tone={DEVICE[d.state].tone}>{DEVICE[d.state].label}</StatusBadge>
                              <span className="text-muted-foreground">
                                registered {formatDate(d.registeredAt)}
                                {d.state === 'broken' && d.lastSentAt ? ` · nothing arrived since ${formatRelative(d.lastSentAt)}` : ''}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </TableCell>
                    <TableCell className="text-sm whitespace-nowrap">{p.lastDeliveredAt ? formatRelative(p.lastDeliveredAt) : <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell className="text-right tabular-nums">{p.notices24h}</TableCell>
                  </TableRow>
                ))}
                {shown.length === 0 && (
                  <TableRow><TableCell colSpan={5} className="py-8 text-center text-sm text-muted-foreground">Nobody to show.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <div className="flex gap-2 rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">
        <Info className="h-4 w-4 shrink-0 mt-px" />
        <div className="space-y-1">
          <p><b className="text-foreground">Receiving</b> means the phone itself confirmed a notification arrived. Apple and Google accept notifications even for phones that silently stopped showing them, so only this confirmation counts.</p>
          <p><b className="text-foreground">Not arriving</b>: notifications were sent for over an hour and none arrived. The ERP repairs this automatically the next time that person opens it on the phone; if it stays red, they should remove the ERP icon, add it to the Home Screen again and tap Enable.</p>
          <p><b className="text-foreground">Not verified yet</b>: nothing has been sent to that device since tracking started — it turns green or red with the next notification.</p>
        </div>
      </div>
    </div>
  )
}

function SummaryCard({ icon, tone, label, value, loading }: { icon: React.ReactNode; tone: string; label: string; value: number; loading: boolean }) {
  return (
    <Card>
      <CardContent className="p-4 flex items-center justify-between">
        <div>
          <p className="text-xs text-muted-foreground">{label}</p>
          {loading ? <Skeleton className="h-7 w-10 mt-1" /> : <p className="text-2xl font-semibold tabular-nums">{value}</p>}
        </div>
        <span className={tone}>{icon}</span>
      </CardContent>
    </Card>
  )
}
