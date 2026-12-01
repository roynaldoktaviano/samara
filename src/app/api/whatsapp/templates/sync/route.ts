import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { WHATSAPP_BRANDS, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { countTemplateParams } from '@/lib/whatsapp-templates'
import { brandWabaCredentials, canManageWhatsappTemplates, listMetaTemplates, type MetaTemplate } from '@/lib/whatsapp-template-meta'

// Why a template can't be sent by the ERP's sender (sendWhatsappTemplateMessage only fills
// positional {{n}} body params) — such templates are skipped rather than imported broken.
function unsupportedReason(t: MetaTemplate): string | null {
  const body = t.components?.find(c => c.type === 'BODY')?.text ?? ''
  if (/\{\{\s*[^}\d\s][^}]*\}\}/.test(body)) return 'uses named variables'
  const header = t.components?.find(c => c.type === 'HEADER')
  if (header && header.format && header.format !== 'TEXT') return `has a ${header.format.toLowerCase()} header`
  if (header?.text && /\{\{/.test(header.text)) return 'has a variable in the header'
  const buttons = t.components?.find(c => c.type === 'BUTTONS')?.buttons ?? []
  if (buttons.some(b => b.url && /\{\{/.test(b.url))) return 'has a dynamic URL button'
  return null
}

// POST { brand, quiet? } — pulls templates from Meta (GET /{waba-id}/message_templates):
//  • rows already in the ERP get Meta's current status / category / rejection reason (this is
//    how templates submitted from the ERP move PENDING → APPROVED or REJECTED, and how a
//    template Meta pauses or disables stops being offered to sales);
//  • APPROVED templates not in the ERP yet are imported. Existing rows keep their label, and
//    their param labels too as long as the placeholder count didn't change.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role
  if (!session?.user?.id || !canManageWhatsappTemplates(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => ({}))
  const brand = (WHATSAPP_BRANDS as readonly string[]).includes(body.brand) ? (body.brand as WhatsappBrand) : null
  if (!brand) return NextResponse.json({ error: 'Invalid or missing brand' }, { status: 400 })

  const tenantId = (session.user as { tenantId?: string }).tenantId
  if (!tenantId) return NextResponse.json({ error: 'No tenant' }, { status: 400 })
  const creds = await brandWabaCredentials(tenantId, brand)
  if (!creds.ok) return NextResponse.json({ error: creds.error }, { status: 400 })

  const listed = await listMetaTemplates(creds.data.wabaId, creds.data.apiToken)
  if (!listed.ok) return NextResponse.json({ error: listed.error }, { status: 502 })
  const templates = listed.data

  const db = await getDb(session)
  let created = 0, updated = 0
  const skipped: string[] = []
  const statusChanges: { name: string; language: string; status: string }[] = []
  for (const t of templates) {
    const status = (t.status ?? '').toUpperCase()
    const existing = await db.whatsappTemplate.findUnique({ where: { brand_name_language: { brand, name: t.name, language: t.language } } })
    const reason = unsupportedReason(t)
    const bodyText = t.components?.find(c => c.type === 'BODY')?.text?.trim() ?? ''
    const headerText = t.components?.find(c => c.type === 'HEADER' && c.format === 'TEXT')?.text ?? null
    const footerText = t.components?.find(c => c.type === 'FOOTER')?.text ?? null
    const meta = { status, category: t.category ?? null, metaTemplateId: t.id, rejectedReason: t.rejected_reason && t.rejected_reason !== 'NONE' ? t.rejected_reason : null }

    if (existing) {
      // Content only follows Meta once approved and sendable — a pending/rejected row keeps
      // what Marketing typed so they can fix and resubmit it.
      const content = status === 'APPROVED' && !reason && bodyText
        ? {
            bodyText, headerText, footerText,
            paramLabels: existing.paramLabels.length === countTemplateParams(bodyText)
              ? existing.paramLabels
              : Array.from({ length: countTemplateParams(bodyText) }, (_, i) => `Param {{${i + 1}}}`),
          }
        : {}
      if (existing.status !== status) statusChanges.push({ name: t.name, language: t.language, status })
      await db.whatsappTemplate.update({ where: { id: existing.id }, data: { ...meta, ...content } })
      updated++
      continue
    }

    if (status !== 'APPROVED') continue
    if (reason) { skipped.push(`${t.name} (${t.language}) — ${reason}`); continue }
    if (!bodyText) { skipped.push(`${t.name} (${t.language}) — no body text`); continue }
    const paramCount = countTemplateParams(bodyText)
    await db.whatsappTemplate.create({
      data: {
        brand, name: t.name, language: t.language, label: t.name, bodyText, headerText, footerText,
        paramLabels: Array.from({ length: paramCount }, (_, i) => `Param {{${i + 1}}}`),
        ...meta,
      },
    })
    created++
  }

  return NextResponse.json({ total: templates.length, created, updated, skipped, statusChanges })
}
