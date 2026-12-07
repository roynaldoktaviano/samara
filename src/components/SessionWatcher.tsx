'use client'

import { useSession, signOut } from 'next-auth/react'
import { useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'

// Only pages behind the staff login watch for an expired session. Allowlist (not a public-path
// blocklist) so every token/PIN link — /kalender, /request-order, /po-receive, /crew-receive,
// /guest-form, /cashier, /agent/calendar, etc., including ones added later — is never interrupted
// when the same browser logs out of the ERP in another tab.
const PROTECTED_PATHS = ['/admin', '/super-admin', '/calendar', '/print', '/proto-documents']

function isProtected(pathname: string) {
  return pathname === '/' || PROTECTED_PATHS.some(p => pathname === p || pathname.startsWith(p + '/'))
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

// next-auth v4's client turns ANY failed /api/auth/session fetch (offline for a moment, laptop
// waking from sleep, server restarting mid-deploy, a 500) into session=null, i.e. status
// 'unauthenticated' — even though the session cookie is still perfectly valid. Showing the
// modal on that alone logged people out for nothing (its button calls signOut(), which deletes
// the good cookie). So ask the server directly, a few times, and only report "signed out" when
// it actually answers 200 with an empty session.
//   true  → the server confirms there is no session
//   false → the server still has a session
//   null  → couldn't reach the server; don't decide yet
async function checkSignedOut(): Promise<boolean | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await sleep(attempt * 3000)
    if (typeof navigator !== 'undefined' && navigator.onLine === false) continue
    try {
      const res = await fetch('/api/auth/session', { cache: 'no-store', credentials: 'same-origin' })
      if (!res.ok) continue
      const data = await res.json().catch(() => undefined)
      if (data === undefined) continue
      return !data || Object.keys(data).length === 0
    } catch { /* network error — retry */ }
  }
  return null
}

// Once next-auth's client holds session=null it skips its own focus/interval refetches
// (react/index.js: `__NEXTAUTH._session === null` → return), so it would stay stuck at
// 'unauthenticated' until a full reload. The one path it still honours is the cross-tab
// "session changed" message it listens for on `storage` events — firing that in this tab makes
// it re-read /api/auth/session and put the (still valid) session back.
function resyncClientSession() {
  window.dispatchEvent(new StorageEvent('storage', {
    key: 'nextauth.message',
    newValue: JSON.stringify({ event: 'session', data: { trigger: 'getSession' }, timestamp: Math.floor(Date.now() / 1000) }),
  }))
}

export function SessionWatcher() {
  const { status } = useSession()
  const pathname = usePathname()
  const wasAuthenticated = useRef(false)
  const [expired, setExpired] = useState(false)

  useEffect(() => {
    if (!isProtected(pathname)) return
    if (status === 'authenticated') {
      wasAuthenticated.current = true
      return
    }
    if (status !== 'unauthenticated' || !wasAuthenticated.current) return

    // Runs until the server confirms the session is gone (→ modal) or the client is back to
    // 'authenticated' (status changes → cleanup sets cancelled).
    let cancelled = false
    ;(async () => {
      while (!cancelled) {
        const signedOut = await checkSignedOut()
        if (cancelled) return
        if (signedOut === true) { setExpired(true); return }
        if (signedOut === false) resyncClientSession()
        await sleep(signedOut === false ? 5000 : 15000)
      }
    })()
    return () => { cancelled = true }
  }, [status, pathname])

  if (!expired) return null

  // Blocking: no close button, outside click and Escape are ignored — the only way out is logging in again.
  return (
    <Dialog open>
      <DialogContent
        className="sm:max-w-[360px] p-0 gap-0 overflow-hidden"
        showCloseButton={false}
        onInteractOutside={e => e.preventDefault()}
        onEscapeKeyDown={e => e.preventDefault()}
      >
        {/* Header accent */}
        <div className="h-1.5 w-full" style={{ backgroundColor: 'var(--brand)' }} />

        <div className="px-6 py-6 text-center">
          {/* Icon */}
          <div
            className="w-14 h-14 rounded-full flex items-center justify-center mx-auto mb-4"
            style={{ backgroundColor: 'color-mix(in srgb, var(--brand) 8%, transparent)' }}
          >
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="var(--brand)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <polyline points="12 6 12 12 16 14" />
            </svg>
          </div>

          <DialogTitle className="text-lg font-bold text-foreground mb-1 leading-normal">Session Expired</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground leading-relaxed">
            Your session has expired due to inactivity. Please log in again to continue.
          </DialogDescription>

          <Button
            variant="brand"
            size="lg"
            onClick={() => signOut({ callbackUrl: '/login' })}
            className="mt-5 w-full font-semibold"
          >
            Log In Again
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
