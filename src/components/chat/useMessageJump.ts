'use client'

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

const FLASH_MS = 2500

/**
 * Click a quoted reply → scroll the thread to the original message and flash it (like WhatsApp).
 * Each message row carries `data-msg-id`; `highlightId` is the row to tint while it flashes.
 * `jump(id)` returns false when that message isn't rendered (e.g. not paged in yet).
 */
export function useMessageJump(scrollRef: RefObject<HTMLDivElement | null>) {
  const [highlightId, setHighlightId] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => clearTimeout(timer.current), [])

  const jump = useCallback((id: string) => {
    const sel = `[data-msg-id="${CSS.escape(id)}"]`
    const el = scrollRef.current?.querySelector<HTMLElement>(sel) ?? document.querySelector<HTMLElement>(sel)
    if (!el) return false
    // scrollIntoView scrolls whichever ancestor actually scrolls (thread box or the page).
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    // Restart the flash even when the same message is clicked twice in a row.
    setHighlightId(null)
    requestAnimationFrame(() => setHighlightId(id))
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setHighlightId(null), FLASH_MS)
    return true
  }, [scrollRef])

  return { highlightId, jump }
}

/** Row classes for the flash — a tint behind the whole row that fades out. */
export function flashRowClass(active: boolean) {
  return `rounded-lg transition-colors duration-500 ${active ? 'bg-primary/35' : 'bg-transparent'}`
}

/** Bubble classes for the flash — a gold ring around the original message itself. */
export function flashBubbleClass(active: boolean) {
  return `transition-shadow duration-500 ${active ? 'ring-4 ring-primary ring-offset-2 ring-offset-transparent' : ''}`
}
