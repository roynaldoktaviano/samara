'use client'

import { useCallback, useEffect, useState } from 'react'
import { BellOff, BellRing } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { PUSH_HEALTH_EVENT, currentPushEndpoint, isPushSupported, subscribeToPush } from '@/lib/push-client'
import { pushDeviceInfo, type PushAccountState } from '@/lib/push-health'
import { formatRelative } from '@/lib/format'

// Sales only get a new lead / customer message in time if it buzzes their PHONE — the ERP tab is
// closed most of the day. This bar sits above every page, can't be dismissed, and stays until a
// phone of theirs is registered and actually receiving (src/lib/push-health.ts):
//   • no phone registered        → how to turn it on (or a button, when this IS the phone)
//   • every phone stopped arriving → "Repair" on the phone itself, else how to fix it
// Accounts whose phone hasn't been tested yet ("unverified") are left alone — a push will settle it.
const SALES_ROLES = ['SALES', 'SALES_MARKETING']
const RECHECK_MS = 10 * 60 * 1000

type Health = { account: PushAccountState; lastDeliveredAt: string | null; thisDevice?: string }

export function PushHealthBanner({ role }: { role: string | null | undefined }) {
  const [health, setHealth] = useState<Health | null>(null)
  const [busy, setBusy] = useState(false)
  const enabled = !!role && SALES_ROLES.includes(role)

  const check = useCallback(async () => {
    const endpoint = await currentPushEndpoint()
    const res = await fetch(`/api/push/subscribe${endpoint ? `?endpoint=${encodeURIComponent(endpoint)}` : ''}`).catch(() => null)
    if (res?.ok) setHealth(await res.json())
  }, [])

  useEffect(() => {
    if (!enabled) return
    // Give the on-open registration (PushNotificationPrompt → subscribeToPush, incl. self-repair)
    // a moment to land before judging.
    const first = setTimeout(check, 5000)
    const timer = setInterval(check, RECHECK_MS)
    const onVisible = () => { if (document.visibilityState === 'visible') check() }
    window.addEventListener(PUSH_HEALTH_EVENT, check)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearTimeout(first); clearInterval(timer)
      window.removeEventListener(PUSH_HEALTH_EVENT, check)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [enabled, check])

  if (!enabled || !health) return null
  const { account } = health
  if (account === 'ok' || account === 'unverified') return null

  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent
  const onMobile = pushDeviceInfo(ua).kind !== 'desktop'
  const isIos = /iPhone|iPad|iPod/.test(ua)
  const standalone = typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches
  const blocked = typeof Notification !== 'undefined' && Notification.permission === 'denied'

  async function turnOn() {
    setBusy(true)
    const result = await subscribeToPush({ fresh: account === 'broken' })
    setBusy(false)
    if (!result.ok) { toast.error(result.error); return }
    toast.success('Notifications are on for this phone')
    check()
  }

  const message = account === 'broken'
    ? `Notifications stopped reaching your phone${health.lastDeliveredAt ? ` (last one arrived ${formatRelative(health.lastDeliveredAt)})` : ''} — new leads and chats may be missed.`
    : account === 'no-phone'
    ? 'Notifications are only on for your computer — new leads and chats won’t reach you when you’re away from it.'
    : 'Notifications aren’t on for your phone — new leads and chats won’t reach you while the ERP is closed.'

  let action: React.ReactNode
  if (onMobile && isIos && !standalone) {
    action = <span>Open the ERP from its <b>Home Screen icon</b> (Share → Add to Home Screen) to turn them on.</span>
  } else if (onMobile && blocked) {
    action = <span>They’re blocked on this phone: allow notifications for the ERP in your phone’s <b>Settings → Notifications</b>, then reopen it.</span>
  } else if (onMobile && isPushSupported()) {
    action = (
      <Button size="sm" variant="destructive" className="h-7 text-xs" onClick={turnOn} loading={busy}>
        {account === 'broken' ? 'Repair now' : 'Turn on'}
      </Button>
    )
  } else {
    action = <span>On your phone: open the ERP from its Home Screen icon → <b>Edit Profile → Notifications → Enable</b>.</span>
  }

  return (
    <div role="alert" className="mb-3 sm:mb-4 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
      <div className="flex items-start gap-2 flex-1 min-w-0">
        {account === 'broken' ? <BellOff className="h-4 w-4 shrink-0 mt-0.5" /> : <BellRing className="h-4 w-4 shrink-0 mt-0.5" />}
        <p className="font-medium">{message}</p>
      </div>
      <div className="text-xs sm:max-w-[45%] sm:text-right shrink-0">{action}</div>
    </div>
  )
}
