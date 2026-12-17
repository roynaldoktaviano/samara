'use client'

import { useEffect, useState } from 'react'

// A UTM value, shown as the Meta campaign / ad set / ad name when it is a Meta id (our newer ads send
// utm_campaign={{campaign.id}} …). Anything else — names, Google values, ids we haven't synced — is
// shown as it came. Ids asked for by one screen go out in one request and are remembered.

type Named = { kind: string; name: string }
const known = new Map<string, Named | null>()
let waiting = new Map<string, ((n: Named | null) => void)[]>()

const isMetaId = (v: string) => /^\d{15,25}$/.test(v)

async function flush() {
  const batch = waiting
  waiting = new Map()
  const ids = [...batch.keys()]
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200)
    let names: Record<string, Named> | null = null
    try {
      const res = await fetch(`/api/meta-ads/names?ids=${part.join(',')}`)
      if (res.ok) names = await res.json()
    } catch { /* the id itself stays on screen */ }
    for (const id of part) {
      if (names) known.set(id, names[id] ?? null) // a failed request is asked again next time
      batch.get(id)!.forEach(done => done(names?.[id] ?? null))
    }
  }
}

function lookup(id: string, done: (n: Named | null) => void) {
  if (known.has(id)) return done(known.get(id)!)
  if (!waiting.size) setTimeout(flush, 0)
  waiting.set(id, [...(waiting.get(id) ?? []), done])
}

/** compact: the name only, the id in the tooltip (table cells); otherwise the id under the name. */
export function MetaName({ value, compact }: { value: string | null | undefined; compact?: boolean }) {
  const id = value?.trim() ?? ''
  const [found, setFound] = useState<{ id: string; named: Named | null } | null>(null)
  useEffect(() => {
    if (!isMetaId(id)) return
    let live = true
    lookup(id, named => { if (live) setFound({ id, named }) })
    return () => { live = false }
  }, [id])
  const named = found?.id === id ? found.named : null
  if (!named) return <>{value}</>
  if (compact) return <span title={`${named.name} — ${named.kind} ID ${id}`}>{named.name}</span>
  return <span>{named.name}<span className="block text-[10px] text-muted-foreground">{named.kind} ID {id}</span></span>
}
