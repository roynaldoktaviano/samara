'use client'

import { useState } from 'react'
import { Eye, EyeOff, HardDrive, Loader2, Lock, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { HR_DRIVE_MIN_PASSWORD } from '@/lib/hr-drive'
import { errorText } from './drive-ui'

export interface DriveStatus { passwordSet: boolean; unlocked: boolean }

export default function DriveLockScreen({ status, onUnlocked }: { status: DriveStatus; onUnlocked: () => void }) {
  // "Forgot it?" swaps the unlock form for the set-password form (confirmed with the login password).
  const [resetting, setResetting] = useState(false)
  const setup = !status.passwordSet || resetting
  return (
    <div className="flex h-full items-center justify-center px-4">
      <div className="w-full max-w-sm rounded-2xl border bg-card p-8 shadow-sm">
        <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full bg-primary/15 ring-8 ring-primary/5">
          {setup ? <ShieldCheck className="h-7 w-7 text-primary" /> : <Lock className="h-7 w-7 text-primary" />}
        </div>
        <h2 className="text-center text-xl font-semibold tracking-tight">{resetting ? 'Reset drive password' : 'Drive'}</h2>
        {setup ? (
          <>
            <SetupForm onDone={onUnlocked} mode={resetting ? 'reset' : 'setup'} />
            {resetting && (
              <button type="button" onClick={() => setResetting(false)} className="mt-3 w-full text-center text-xs text-muted-foreground hover:text-foreground">
                Back to unlock
              </button>
            )}
          </>
        ) : (
          <UnlockForm onUnlocked={onUnlocked} onForgot={() => setResetting(true)} />
        )}
      </div>
    </div>
  )
}

function UnlockForm({ onUnlocked, onForgot }: { onUnlocked: () => void; onForgot: () => void }) {
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!password) return
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/hr/drive/unlock', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }),
      })
      if (!res.ok) { setError(await errorText(res, 'Incorrect password')); return }
      onUnlocked()
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="mt-1 space-y-4">
      <p className="text-center text-sm text-muted-foreground">Your private drive. Enter your drive password to continue.</p>
      <div className="space-y-1.5">
        <Label htmlFor="hr-drive-password" className="text-xs">Drive password</Label>
        <div className="relative">
          <Input
            id="hr-drive-password"
            type={show ? 'text' : 'password'}
            autoFocus
            autoComplete="off"
            value={password}
            onChange={e => { setPassword(e.target.value); setError('') }}
            className="pr-10"
            aria-invalid={!!error}
          />
          <button
            type="button"
            onClick={() => setShow(s => !s)}
            className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-muted-foreground hover:text-foreground"
            aria-label={show ? 'Hide password' : 'Show password'}
          >
            {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </div>
        {error && <p className="text-xs text-destructive">{error}</p>}
        <button type="button" onClick={onForgot} className="text-xs text-muted-foreground hover:text-foreground hover:underline">
          Forgot your drive password?
        </button>
      </div>
      <Button type="submit" className="w-full" disabled={busy || !password}>
        {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <HardDrive className="mr-2 h-4 w-4" />}
        Open drive
      </Button>
      <p className="text-center text-[11px] text-muted-foreground">The drive locks again when you leave this page.</p>
    </form>
  )
}

/**
 * My own drive password: first-time setup, reset when forgotten (lock screen) or change (dialog).
 * Always confirmed with the login password, never the old drive password.
 */
export function SetupForm({ onDone, mode }: { onDone: () => void; mode: 'setup' | 'reset' | 'change' }) {
  const changing = mode !== 'setup'
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [account, setAccount] = useState('')
  const [busy, setBusy] = useState(false)

  const tooShort = next.length > 0 && next.length < HR_DRIVE_MIN_PASSWORD
  const mismatch = confirm.length > 0 && confirm !== next
  const valid = next.length >= HR_DRIVE_MIN_PASSWORD && confirm === next && !!account

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!valid) return
    setBusy(true)
    try {
      const res = await fetch('/api/hr/drive/password', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword: next, accountPassword: account }),
      })
      if (!res.ok) { toast.error(await errorText(res)); return }
      toast.success(mode === 'setup' ? 'Your drive is ready' : 'Drive password changed')
      onDone()
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="mt-1 space-y-4">
      {mode !== 'change' && (
        <p className="text-center text-sm text-muted-foreground">
          {mode === 'setup'
            ? 'Set a password for your own drive. Only you use it; it is separate from your login password.'
            : 'Choose a new drive password. Your files stay as they are.'}
        </p>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="drive-new" className="text-xs">{changing ? 'New drive password' : 'Drive password'}</Label>
        <Input id="drive-new" type="password" autoComplete="new-password" autoFocus value={next} onChange={e => setNext(e.target.value)} />
        {tooShort && <p className="text-xs text-destructive">At least {HR_DRIVE_MIN_PASSWORD} characters</p>}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="drive-confirm" className="text-xs">Confirm drive password</Label>
        <Input id="drive-confirm" type="password" autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} />
        {mismatch && <p className="text-xs text-destructive">Passwords don&apos;t match</p>}
      </div>
      <div className="space-y-1.5 border-t pt-4">
        <Label htmlFor="drive-account" className="text-xs">Your login password</Label>
        <Input id="drive-account" type="password" autoComplete="current-password" value={account} onChange={e => setAccount(e.target.value)} />
        <p className="text-[11px] text-muted-foreground">Confirms it is really you before the drive password changes.</p>
      </div>
      <Button type="submit" className="w-full" disabled={busy || !valid}>
        {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        {mode === 'setup' ? 'Set password and open drive' : mode === 'reset' ? 'Reset and open drive' : 'Change password'}
      </Button>
    </form>
  )
}
