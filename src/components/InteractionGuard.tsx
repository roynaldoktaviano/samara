'use client'

import { useEffect } from 'react'

/**
 * Safety net for "the app froze, nothing can be tapped" (Roy, 19 Dec 2026, mostly the PWA on a phone).
 *
 * A Radix modal layer (Dialog, AlertDialog, Sheet, Select, Popover in modal mode…) puts
 * `pointer-events: none` on <body> while it's open, plus a scroll lock (`data-scroll-locked`), and
 * restores both when it closes. When two layers overlap — a menu item that opens a dialog, a dialog
 * closed while its page is swapped out (back button, a push notification opening another record) —
 * the restore can be skipped and the styles stay behind: the page looks normal but ignores every tap.
 *
 * Whenever <body>'s style / scroll lock changes, and again shortly after, this checks whether any
 * modal layer is really open; if none is, the leftover lock is cleared.
 */
const OPEN_LAYER = [
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
  '[role="menu"][data-state="open"]',
  '[role="listbox"][data-state="open"]',
  '[data-radix-popper-content-wrapper]',
  '[data-vaul-drawer][data-state="open"]',
].join(',')

export function InteractionGuard() {
  useEffect(() => {
    const body = document.body
    let timer: number | undefined

    const heal = () => {
      const locked = body.style.pointerEvents === 'none' || body.hasAttribute('data-scroll-locked')
      if (!locked || document.querySelector(OPEN_LAYER)) return
      if (body.style.pointerEvents === 'none') body.style.pointerEvents = ''
      body.removeAttribute('data-scroll-locked')
      console.warn('[InteractionGuard] cleared a page lock left behind by a closed dialog / menu')
    }
    // Wait out close animations (Radix keeps the layer until its exit animation ends)
    const schedule = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(heal, 400)
    }

    const observer = new MutationObserver(schedule)
    observer.observe(body, { attributes: true, attributeFilter: ['style', 'data-scroll-locked'] })
    // A layer that unmounts without a close (page swapped) changes the tree, not <body>'s attributes
    const portals = new MutationObserver(schedule)
    portals.observe(body, { childList: true })
    // Back from the background (PWA resumed) / after a tap that did nothing: check again
    const onVisible = () => { if (document.visibilityState === 'visible') schedule() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('pageshow', schedule)
    window.addEventListener('popstate', schedule)

    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
      portals.disconnect()
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('pageshow', schedule)
      window.removeEventListener('popstate', schedule)
    }
  }, [])
  return null
}
