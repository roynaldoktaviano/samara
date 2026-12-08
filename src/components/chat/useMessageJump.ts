'use client'

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

const FLASH_MS = 2000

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
    const box = scrollRef.current
    const el = box?.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(id)}"]`)
    if (!box || !el) return false
    const boxRect = box.getBoundingClientRect()
    const elRect = el.getBoundingClientRect()
    box.scrollTo({ top: box.scrollTop + (elRect.top - boxRect.top) - (boxRect.height - elRect.height) / 2, behavior: 'smooth' })
    setHighlightId(id)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setHighlightId(null), FLASH_MS)
    return true
  }, [scrollRef])

  return { highlightId, jump }
}

/** Row classes for the flash — a tint behind the whole row that fades out. */
export function flashRowClass(active: boolean) {
  return `rounded-lg transition-colors duration-700 ${active ? 'bg-primary/20' : 'bg-transparent'}`
}
