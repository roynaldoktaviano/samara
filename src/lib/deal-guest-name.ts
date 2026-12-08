/**
 * The guest of an agent deal, read from what sales typed in Freshsales: deal names look like
 * "S1-A: Hannah Jayne (3 pax) - 14 Mar 26/3N" (yacht code - Direct/Agent : guest (pax) - date).
 * Used by the Freshsales → ERP sync (fills Deal.guestName when empty) and
 * scripts/backfill-deal-guest-name.ts. Deal names elsewhere: src/lib/deal-name.ts.
 */

// Words that make a "guest" an agency / tour company rather than a person
const AGENCY_RE = /\b(travel|travels|tours?|holidays?|agency|trails|expeditions?|voyage|club|marine|concepts?|adventures?|exotica|indonesia|asia|dmc|cruises?|yachting|charter|clienti)\b/i
const NOISE = new Set(['family', 'mr', 'mrs', 'ms', 'miss', 'dr', 'and', 'the', 'pty', 'deal', 'booking', '2nd'])
/** Real words of a name (≥3 letters, no titles) — to spot a "guest" that is the contact. */
export const guestNameWords = (s: string | null | undefined) => (s ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 3 && !NOISE.has(w))

/**
 * Guest out of a Freshsales deal name "<code>: <guest> (<n> pax) …", else null.
 * "Khiri Travel Deal / Patrick Pierre" → "Patrick Pierre"; "Pacific High Deal (Deborah Rocha)" →
 * "Deborah Rocha"; "The Yacht Club Indonesia (Camilla Hamillton)" → "Camilla Hamillton";
 * agency only ("Khiri Travel Deal", "Go Vacation Indonesia") → null.
 */
export function guestFromFreshsalesName(name: string | null | undefined): string | null {
  const m = name?.replace(/[\u2060\u200b]/g, '').match(/^[^:]{1,15}:\s*(.+?)\s*\(\s*\d+\s*pax\s*\)/i)
  if (!m) return null
  let g = m[1]
  const deal = g.match(/^(.*)\bDeal\b(.*)$/i)
  if (deal) g = deal[2].replace(/^[\s\-\/:(]+/, '').replace(/[\s)]+$/, '')
  else {
    const br = g.match(/^.+?\(\s*([^)]+?)\s*\)\s*$/)
    if (br) g = br[1]
    else {
      const sl = g.match(/^(.+?)\s+\/\s+(.+)$/)
      if (sl && AGENCY_RE.test(sl[1])) g = sl[2]
    }
  }
  g = g.replace(/\s*&\s*(pty|party)\.?$/i, '').replace(/\s+/g, ' ').trim()
  if (g.length < 2 || g.length > 120 || AGENCY_RE.test(g)) return null
  return g
}

