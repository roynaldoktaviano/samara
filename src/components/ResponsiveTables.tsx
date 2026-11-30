'use client'

/**
 * Phone layout for every data table inside the ERP shell (78+ screens), without touching
 * each screen: below md, a table is restyled as a stack of cards — one card per row, each
 * cell shown as "Header label … value" (styles: `table[data-rt="cards"]` in globals.css).
 *
 * This component only annotates the DOM so the CSS can do that:
 *  - table[data-rt]      "cards", or "scroll" for wide matrix tables (> MAX_CARD_COLUMNS
 *                        columns, e.g. attendance/payroll grids) and opt-outs, which keep
 *                        horizontal scrolling instead
 *  - td[data-label]      the column's header text (accounts for colSpan)
 *  - td[data-rt-title]   the row's first labelled text cell — shown as the card title
 *  - td[data-rt-bare]    cells under an empty header (checkbox, action buttons) — no label
 *
 * Opt out per table with `data-keep-table` on the table or any ancestor. Screens that
 * already render their own phone card list hide the table below md, so they're unaffected.
 * Desktop rendering is untouched: the attributes have no effect at md and up.
 */

import { useEffect } from 'react'

const MAX_CARD_COLUMNS = 10
// Cells/rows a screen already hides on phones ("hidden sm:table-cell", "max-md:hidden"…).
const PHONE_HIDDEN = /(^|\s)(hidden|max-md:hidden|max-sm:hidden)(\s|$)/
const markHidden = (el: HTMLElement) => {
  const hide = PHONE_HIDDEN.test(el.className)
  if (hide && !('rtHide' in el.dataset)) el.dataset.rtHide = ''
  else if (!hide && 'rtHide' in el.dataset) delete el.dataset.rtHide
  return hide
}

function headerLabels(table: HTMLTableElement): string[] | null {
  const rows = table.tHead?.rows
  if (!rows || rows.length === 0) return null
  const labels: string[] = []
  for (const cell of Array.from(rows[rows.length - 1].cells)) {
    const text = (cell.textContent ?? '').replace(/\s+/g, ' ').trim()
    for (let i = 0; i < Math.max(1, cell.colSpan); i++) labels.push(text)
  }
  return labels
}

function annotate(table: HTMLTableElement) {
  const labels = headerLabels(table)
  if (!labels) return // no header row → leave the table alone
  const mode = table.closest('[data-keep-table]') || labels.length > MAX_CARD_COLUMNS ? 'scroll' : 'cards'
  if (table.dataset.rt !== mode) table.dataset.rt = mode
  if (mode !== 'cards') return

  for (const body of [...Array.from(table.tBodies), ...(table.tFoot ? [table.tFoot] : [])]) {
    for (const row of Array.from(body.rows)) {
      if (markHidden(row)) continue
      let col = 0
      let titled = false
      for (const cell of Array.from(row.cells)) {
        const span = Math.max(1, cell.colSpan)
        if (markHidden(cell)) { col += span; continue }
        if (span > 1) {
          // Full-width row (empty state, group header, expanded detail) — no label.
          cell.removeAttribute('data-label')
          cell.removeAttribute('data-rt-title')
          cell.dataset.rtWide = ''
        } else {
          const label = labels[col] ?? ''
          if (label) {
            if (cell.dataset.label !== label) cell.dataset.label = label
            delete cell.dataset.rtBare
            const hasText = (cell.textContent ?? '').trim().length > 0
            if (!titled && hasText) { cell.dataset.rtTitle = ''; titled = true }
            else delete cell.dataset.rtTitle
          } else {
            cell.removeAttribute('data-label')
            delete cell.dataset.rtTitle
            cell.dataset.rtBare = ''
          }
        }
        col += span
      }
    }
  }
}

export default function ResponsiveTables({ rootSelector = '[data-erp-main]' }: { rootSelector?: string }) {
  useEffect(() => {
    const root = document.querySelector(rootSelector)
    if (!root) return
    let frame = 0
    const run = () => {
      frame = 0
      root.querySelectorAll('table').forEach(t => annotate(t as HTMLTableElement))
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(run) }
    run()
    // Rows arrive/change after fetches, paging, filtering… re-annotate on any DOM change.
    // (Setting data-* attributes doesn't trigger childList/characterData, so no loop.)
    const observer = new MutationObserver(schedule)
    observer.observe(root, { childList: true, subtree: true, characterData: true })
    return () => { observer.disconnect(); if (frame) cancelAnimationFrame(frame) }
  }, [rootSelector])
  return null
}
