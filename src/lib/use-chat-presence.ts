'use client'

import { useEffect } from 'react'

// Presence heartbeat for an open chat thread (WhatsApp and Instagram / Messenger) — the inbound
// webhooks skip the bell + phone push for a rep who is actually looking at the conversation
// (src/lib/chat-presence.ts, isViewing). "Looking" means: this window has focus AND the rep touched
// the keyboard / mouse / screen in the last 2 minutes. A merely visible window is not enough — a chat
// left open on an office PC or a second monitor would otherwise silence that rep's phone for the
// very chat they were working on. Presence is per user (not per device), so being strict here is
// what keeps the phone ringing once the rep walks away from the desk.

const IDLE_MS = 2 * 60_000
const BEAT_MS = 20_000

/** The thread is on screen and the window is the one in front (for auto mark-read too). */
export function chatOnScreen(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'visible' && document.hasFocus()
}

export function useChatPresence(conversationId: string | null | undefined) {
  useEffect(() => {
    if (!conversationId) return
    // One presence route serves both channels: it only keys an in-memory map by conversation id.
    const url = `/api/whatsapp/conversations/${conversationId}/presence`
    let lastInputAt = Date.now()
    let present = false
    const active = () => chatOnScreen() && Date.now() - lastInputAt < IDLE_MS
    const leave = () => {
      present = false
      fetch(url, { method: 'DELETE', keepalive: true }).catch(() => {})
    }
    const beat = () => {
      if (active()) {
        present = true
        fetch(url, { method: 'POST' }).catch(() => {})
      } else if (present) {
        leave()
      }
    }
    const onInput = () => {
      const wasIdle = Date.now() - lastInputAt >= IDLE_MS
      lastInputAt = Date.now()
      if (wasIdle || !present) beat()
    }
    const onVisibility = () => (document.visibilityState === 'visible' ? beat() : leave())
    const inputEvents = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const

    beat()
    const t = setInterval(beat, BEAT_MS)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', beat)
    window.addEventListener('blur', leave)
    window.addEventListener('pagehide', leave)
    for (const ev of inputEvents) window.addEventListener(ev, onInput, { passive: true })
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', beat)
      window.removeEventListener('blur', leave)
      window.removeEventListener('pagehide', leave)
      for (const ev of inputEvents) window.removeEventListener(ev, onInput)
      leave()
    }
  }, [conversationId])
}
