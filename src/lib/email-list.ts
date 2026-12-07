// Cc / Bcc fields in Chat › Email: "a@x.com, b@y.com; c@z.com" → clean, de-duplicated list.
// Shared by the composer (live validation) and the send routes (final check).

const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/
export const MAX_EMAIL_LIST = 20

export function parseEmailList(raw: unknown): { emails: string[]; invalid: string[] } {
  const parts = (Array.isArray(raw) ? raw.map(String).join(',') : String(raw ?? ''))
    .split(/[,;\s]+/).map(s => s.trim().replace(/^<|>$/g, '').toLowerCase()).filter(Boolean)
  const emails: string[] = []
  const invalid: string[] = []
  for (const p of parts) {
    if (!EMAIL_RE.test(p)) invalid.push(p)
    else if (!emails.includes(p)) emails.push(p)
  }
  return { emails, invalid }
}

/** Server side: validates cc + bcc together. Returns an error message, or the cleaned lists. */
export function readCcBcc(rawCc: unknown, rawBcc: unknown, to: string): { error: string } | { cc: string[]; bcc: string[] } {
  const cc = parseEmailList(rawCc)
  const bcc = parseEmailList(rawBcc)
  const invalid = [...cc.invalid, ...bcc.invalid]
  if (invalid.length) return { error: `Invalid email address: ${invalid.join(', ')}` }
  const toLc = to.trim().toLowerCase()
  const ccList = cc.emails.filter(e => e !== toLc)
  const bccList = bcc.emails.filter(e => e !== toLc && !ccList.includes(e))
  if (ccList.length + bccList.length > MAX_EMAIL_LIST) return { error: `Too many Cc/Bcc recipients (max ${MAX_EMAIL_LIST})` }
  return { cc: ccList, bcc: bccList }
}
