// Size + page count of a PDF at a URL, for the lead-magnet email's "PDF · 2.4 MB · 12 pages" line.
// Page count is read from the file's page tree (/Type /Pages … /Count N), else by counting
// /Type /Page objects; a PDF that hides both (compressed object streams) gives null — then the
// page count is typed in by hand.
export async function inspectPdf(url: string): Promise<{ sizeBytes: number | null; pages: number | null }> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) })
    if (!res.ok) return { sizeBytes: null, pages: null }
    const buf = Buffer.from(await res.arrayBuffer())
    const raw = buf.toString('latin1')
    let pages: number | null = null
    for (const m of raw.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)|\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages\b/g)) {
      const n = Number(m[1] ?? m[2])
      if (n > 0 && (pages == null || n > pages)) pages = n
    }
    if (pages == null) {
      const n = (raw.match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length
      pages = n > 0 ? n : null
    }
    return { sizeBytes: buf.length, pages }
  } catch {
    return { sizeBytes: null, pages: null }
  }
}
