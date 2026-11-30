'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Bell, BellOff } from 'lucide-react'
import { isPushSupported, subscribeToPush } from '@/lib/push-client'
import { Button } from '@/components/ui/button'

type State = 'loading' | 'unsupported' | 'denied' | 'off' | 'on'

// Edit Profile → Notifications: the always-available way to (re-)enable push on this
// device and check it works — the PushNotificationPrompt nudge only shows once.
export function PushNotificationSettings() {
  const [state, setState] = useState<State>('loading')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!isPushSupported()) { setState('unsupported'); return }
    if (Notification.permission === 'denied') { setState('denied'); return }
    navigator.serviceWorker.getRegistration()
      .then(reg => reg?.pushManager.getSubscription())
      .then(sub => setState(sub && Notification.permission === 'granted' ? 'on' : 'off'))
      .catch(() => setState('off'))
  }, [])

  async function enable() {
    setBusy(true)
    const result = await subscribeToPush()
    setBusy(false)
    if (!result.ok) {
      if (Notification.permission === 'denied') setState('denied')
      toast.error(result.error)
      return
    }
    setState('on')
    toast.success('Notifications enabled on this device')
  }

  async function sendTest() {
    setBusy(true)
    // Re-sync first so a test from this device always targets this device too.
    await subscribeToPush().catch(() => null)
    const res = await fetch('/api/push/send-test', { method: 'POST' })
    const data = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { toast.error(data.error ?? 'Failed to send test notification'); return }
    toast.success(`Test sent to ${data.devices} device${data.devices === 1 ? '' : 's'} — check your notifications`)
  }

  const isIos = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/.test(navigator.userAgent)
  const standalone = typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches

  return (
    <div className="border-t pt-4 space-y-2.5">
      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Notifications</p>
      {state === 'loading' ? (
        <p className="text-xs text-muted-foreground">Checking…</p>
      ) : state === 'unsupported' ? (
        <p className="text-xs text-muted-foreground">
          {isIos && !standalone
            ? 'On iPhone, open the ERP from its Home Screen icon (Share → Add to Home Screen) to enable notifications.'
            : 'This browser does not support push notifications.'}
        </p>
      ) : state === 'denied' ? (
        <div className="flex items-start gap-2 text-xs text-muted-foreground">
          <BellOff className="h-4 w-4 shrink-0 text-destructive" />
          <p>Notifications are blocked for this site. Allow them in your browser / phone settings (site settings → Notifications), then reopen this dialog.</p>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground flex items-center gap-1.5">
            <Bell className={`h-4 w-4 ${state === 'on' ? 'text-success' : ''}`} />
            {state === 'on' ? 'Enabled on this device' : 'Not enabled on this device'}
          </p>
          {state === 'on' ? (
            <Button type="button" size="sm" variant="outline" className="text-xs" onClick={sendTest} loading={busy}>Send test</Button>
          ) : (
            <Button type="button" size="sm" className="text-xs" onClick={enable} loading={busy}>Enable</Button>
          )}
        </div>
      )}
    </div>
  )
}
