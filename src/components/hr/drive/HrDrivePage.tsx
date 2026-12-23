'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2, ShieldAlert } from 'lucide-react'
import { toast } from 'sonner'
import DriveExplorer from './DriveExplorer'
import DriveLockScreen, { type DriveStatus } from './DriveLockScreen'

const UNLOCK_URL = '/api/hr/drive/unlock'

// Drive: a Google-Drive-style file store. Every account has its own drive behind its own drive
// password, and can share items with other ERP users (Viewer / Editor). Like Payroll, it asks
// for the password every time the menu is opened: opening clears any earlier unlock first, and
// leaving the page locks it again. The real gate is server-side (src/lib/hr-drive-server.ts):
// without the unlock cookie every drive API answers 423.
// deepLinkId: an item to open after unlocking (share notice / copied link, `?open=drive:<id>`).
export default function HrDrivePage({ deepLinkId, onDeepLinkHandled }: { deepLinkId?: string | null; onDeepLinkHandled?: () => void } = {}) {
  const [status, setStatus] = useState<DriveStatus | null>(null)
  const [denied, setDenied] = useState(false)

  const loadStatus = useCallback(async () => {
    const res = await fetch(UNLOCK_URL).catch(() => null)
    if (!res?.ok) { setDenied(true); return }
    setStatus(await res.json())
  }, [])

  useEffect(() => {
    fetch(UNLOCK_URL, { method: 'DELETE' }).catch(() => {}).finally(loadStatus)
    return () => { fetch(UNLOCK_URL, { method: 'DELETE', keepalive: true }).catch(() => {}) }
  }, [loadStatus])

  const onLocked = useCallback(() => {
    setStatus(s => (s?.unlocked ? { ...s, unlocked: false } : s))
    toast('Drive was locked. Enter your drive password again.')
  }, [])

  const lock = useCallback(async () => {
    await fetch(UNLOCK_URL, { method: 'DELETE' }).catch(() => {})
    setStatus(s => (s ? { ...s, unlocked: false } : s))
  }, [])

  return (
    // Fills the ERP content area (header h-12 + the page padding) so the drive scrolls inside itself.
    <div className="h-[calc(100dvh-4.5rem)] sm:h-[calc(100dvh-5rem)] xl:h-[calc(100dvh-6rem)]">
      {denied ? (
        <div className="flex h-full flex-col items-center justify-center text-center">
          <ShieldAlert className="mb-3 h-10 w-10 text-muted-foreground/50" />
          <p className="font-medium">Drive is not available for this account</p>
        </div>
      ) : !status ? (
        <div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : !status.unlocked ? (
        <DriveLockScreen status={status} onUnlocked={() => setStatus(s => s && { ...s, passwordSet: true, unlocked: true })} />
      ) : (
        <DriveExplorer onLocked={onLocked} onLock={lock} openItemId={deepLinkId} onOpenItemHandled={onDeepLinkHandled} />
      )}
    </div>
  )
}
