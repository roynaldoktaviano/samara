'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MoreHorizontal } from 'lucide-react'

// An inbound email's own HTML (sanitized server-side by src/lib/email-inbound-html.ts) shown the
// way a mail client does: in its own document so the sender's <style>/table layout neither breaks
// nor leaks into the ERP page. Sandboxed WITHOUT allow-scripts (nothing in it can run);
// allow-same-origin only lets this component measure its height and collapse the quoted thread.

const FRAME_CSS = `
  html,body{background:#fff}
  body{margin:0;display:flow-root;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5;color:#222;overflow-wrap:anywhere}
  img{max-width:100%;height:auto}
  a{color:#1a73e8}
  pre{white-space:pre-wrap}
  html:not(.erp-show-quote) [data-erp-quote]{display:none!important}
`

function buildDoc(html: string) {
  return `<!DOCTYPE html><meta charset="utf-8"><base target="_blank"><style>${FRAME_CSS}</style>${html}`
}

/** The quoted earlier thread a client appends below a reply (Gmail / Apple Mail / Outlook / Yahoo) — forwards stay visible. */
function markQuotedParts(doc: Document): number {
  const marked: Element[] = []
  const mark = (el: Element) => { if (!marked.some(m => m.contains(el))) marked.push(el) }
  doc.querySelectorAll('.gmail_quote').forEach(el => {
    const attr = el.querySelector('.gmail_attr')?.textContent ?? ''
    if (!/forwarded message|pesan yang diteruskan|pesan terusan/i.test(attr)) mark(el)
  })
  doc.querySelectorAll('blockquote[type="cite"], .yahoo_quoted').forEach(mark)
  // Outlook: the "From: / Sent:" header block and everything after it
  const outlook = doc.querySelector('#appendonsend, #divRplyFwdMsg')
  if (outlook && !/subject:\s*(fw|fwd)\s*:/i.test(outlook.parentElement?.textContent ?? '')) {
    const prev = outlook.previousElementSibling
    if (prev?.tagName === 'HR') mark(prev)
    for (let el: Element | null = outlook; el; el = el.nextElementSibling) mark(el)
  }
  const top = marked.filter(el => !marked.some(o => o !== el && o.contains(el)))
  top.forEach(el => el.setAttribute('data-erp-quote', ''))
  // Never collapse the whole message
  if (top.length && !(doc.body?.innerText ?? '').trim()) {
    top.forEach(el => el.removeAttribute('data-erp-quote'))
    return 0
  }
  return top.length
}

export function InboundEmailFrame({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(80)
  const [hasQuote, setHasQuote] = useState(false)
  const [showQuote, setShowQuote] = useState(false)
  const srcDoc = useMemo(() => buildDoc(html), [html])
  const observer = useRef<ResizeObserver | null>(null)

  const measure = useCallback(() => {
    const doc = ref.current?.contentDocument
    if (!doc?.body) return
    const root = doc.documentElement
    // a horizontal scrollbar (fixed-width newsletter on a phone) takes room at the bottom
    const scrollbar = root.scrollWidth > root.clientWidth + 1 ? 16 : 0
    setHeight(Math.ceil(doc.body.getBoundingClientRect().height) + scrollbar + 2)
  }, [])

  const onLoad = useCallback(() => {
    const doc = ref.current?.contentDocument
    if (!doc?.body) return
    setHasQuote(markQuotedParts(doc) > 0)
    measure()
    observer.current?.disconnect()
    observer.current = new ResizeObserver(measure)
    observer.current.observe(doc.body)
  }, [measure])

  useEffect(() => () => observer.current?.disconnect(), [])

  useEffect(() => {
    const root = ref.current?.contentDocument?.documentElement
    if (!root) return
    root.classList.toggle('erp-show-quote', showQuote)
    measure()
  }, [showQuote, measure])

  return (
    <div className="rounded-md bg-white dark:p-3">
      <iframe
        ref={ref}
        title="Email content"
        srcDoc={srcDoc}
        onLoad={onLoad}
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        className="block w-full border-0"
        style={{ height }}
      />
      {hasQuote && (
        <button
          type="button"
          onClick={() => setShowQuote(v => !v)}
          title={showQuote ? 'Hide trimmed content' : 'Show trimmed content'}
          aria-label={showQuote ? 'Hide trimmed content' : 'Show trimmed content'}
          className="mt-2 inline-flex h-4 items-center rounded-sm bg-[#e8eaed] px-1.5 text-[#5f6368] hover:bg-[#dadce0]"
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}
