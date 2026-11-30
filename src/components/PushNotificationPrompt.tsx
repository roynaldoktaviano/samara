'use client'

import { useEffect, useState } from 'react'
import { useSession } from 'next-auth/react'
import { Bell, X } from 'lucide-react'
import { isPushSupported, subscribeToPush } from '@/lib/push-client'
import { Button } from '@/components/ui/button'

// Stores when the user last hit "Maybe later" (ms timestamp). Older builds stored '1'.
const DISMISS_KEY = 'push-prompt-dismissed'
const REOFFER_AFTER_MS = 24 * 60 * 60 * 1000

function dismissedRecently(): boolean {
  try {
    const v = localStorage.getItem(DISMISS_KEY)
    if (!v) return false
    const at = Number(v)
    // Legacy '1' (or junk) counts as long ago — re-offer.
    return at > 1 && Date.now() - at < REOFFER_AFTER_MS
  } catch { return false }
}

// A quiet, dismissible nudge to enable push — not a blocking modal. Keeps coming back (at
// most once a day) while the account has no device registered, so nobody silently misses
// lead/WA/approval alerts. Where permission is already granted (Android Chrome often grants
// it to an installed app without asking) the device is registered silently instead.
export function PushNotificationPrompt() {
  const { data: session } = useSession()
  const [mode, setMode] = useState<'hidden' | 'ask' | 'blocked'>('hidden')
  const [subscribing, setSubscribing] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!session?.user?.id) return
    if (!isPushSupported()) return
    if (Notification.permission === 'granted') {
      subscribeToPush().catch(() => {})
      return
    }
    if (dismissedRecently()) return
    let cancelled = false
    const timer = setTimeout(async () => {
      const devices = await fetch('/api/push/subscribe').then(r => r.ok ? r.json() : null).then(d => d?.devices ?? 0).catch(() => 0)
      if (cancelled) return
      // Already getting pushes on another device and this one was never asked: still offer,
      // once. A denied device with others registered is a deliberate choice — leave it be.
      if (Notification.permission === 'default') setMode('ask')
      else if (Notification.permission === 'denied' && devices === 0) setMode('blocked')
    }, 2000)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [session])

  function dismiss() {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())) } catch {}
    setMode('hidden')
  }

  async function enable() {
    setSubscribing(true)
    setError('')
    const result = await subscribeToPush()
    setSubscribing(false)
    if (!result.ok) {
      if (Notification.permission === 'denied') { setMode('blocked'); return }
      setError(result.error); return
    }
    setMode('hidden')
  }

  if (mode === 'hidden') return null

  return (
    <div className="fixed bottom-4 right-4 left-4 sm:left-auto z-50 sm:w-80 rounded-xl border bg-card shadow-lg overflow-hidden animate-in slide-in-from-bottom-2">
      <div className="flex items-start gap-3 p-4">
        <div className="shrink-0 p-2 rounded-full bg-primary/15">
          <Bell className="h-4 w-4 text-primary-strong" />
        </div>
        <div className="min-w-0 flex-1">
          {mode === 'ask' ? (
            <>
              <p className="text-sm font-semibold">Enable notifications?</p>
              <p className="text-xs text-muted-foreground mt-0.5">Get instant alerts on your phone/laptop for new leads, chats, approvals, POs and payments — even when the app is closed.</p>
            </>
          ) : (
            <>
              <p className="text-sm font-semibold">Notifications are blocked</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                You won&apos;t get alerts for new leads, chats or approvals on this device. To turn them on: tap the lock / ⋮ icon next to the address
                (or Chrome → Settings → Site settings → Notifications), allow this site, then reload.
              </p>
            </>
          )}
          {error && <p className="text-xs text-destructive mt-1.5">{error}</p>}
          <div className="flex flex-wrap items-center gap-2 mt-2.5">
            {mode === 'ask' && (
              <Button size="sm" className="text-xs" onClick={enable} loading={subscribing}>
                {subscribing ? 'Enabling…' : 'Enable'}
              </Button>
            )}
            <Button variant="ghost" size="sm" className="text-xs text-muted-foreground hover:text-foreground" onClick={dismiss}>
              {mode === 'ask' ? 'Maybe later' : 'OK'}
            </Button>
          </div>
        </div>
        <Button variant="ghost" size="icon" className="size-7 -mt-1 -mr-1 text-muted-foreground hover:text-foreground" onClick={dismiss} aria-label="Dismiss">
          <X className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}
