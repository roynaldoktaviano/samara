import { inspectPdf } from '@/lib/pdf-inspect'

// Lead Magnet destination fields from the editor (POST / PATCH /api/marketing/lead-magnet/destinations).
const str = (v: unknown, max = 2000) => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null
const int = (v: unknown) => { const n = typeof v === 'number' ? v : parseInt(String(v ?? ''), 10); return Number.isFinite(n) && n > 0 ? Math.round(n) : null }

/** Shared by POST (create) and PATCH (edit): validated fields + PDF size / pages read from the file when not typed in. */
export async function destinationData(body: Record<string, unknown>, prevPdfUrl: string | null) {
  const pdfUrl = str(body.pdfUrl)
  const data = {
    name: str(body.name, 200) ?? '',
    urlMatch: (typeof body.urlMatch === 'string' ? body.urlMatch : '').split(/[\n,]+/).map(s => s.trim()).filter(Boolean).join(', ').slice(0, 2000),
    destinationId: str(body.destinationId, 100),
    pdfUrl,
    pdfTitle: str(body.pdfTitle, 300),
    pdfSizeBytes: int(body.pdfSizeBytes),
    pdfPages: int(body.pdfPages),
    heroImageUrl: str(body.heroImageUrl),
    subject: str(body.subject, 300),
    html: typeof body.html === 'string' && body.html.trim() ? body.html.slice(0, 500_000) : null,
    isActive: body.isActive !== false,
  }
  // A new file → its own size / pages (typed values only where the file can't tell); the same
  // file → typed values stay, empty ones are read from it.
  if (pdfUrl && (pdfUrl !== prevPdfUrl || !data.pdfSizeBytes || !data.pdfPages)) {
    const info = await inspectPdf(pdfUrl)
    const fresh = pdfUrl !== prevPdfUrl
    data.pdfSizeBytes = (fresh ? info.sizeBytes ?? data.pdfSizeBytes : data.pdfSizeBytes ?? info.sizeBytes) ?? null
    data.pdfPages = (fresh ? info.pages ?? data.pdfPages : data.pdfPages ?? info.pages) ?? null
  }
  return data
}
