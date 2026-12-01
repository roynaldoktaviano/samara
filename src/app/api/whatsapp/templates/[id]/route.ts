import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import {
  brandWabaCredentials, canManageWhatsappTemplates, deleteMetaTemplate, editMetaTemplate, validateTemplateContent,
} from '@/lib/whatsapp-template-meta'
import { parseMetaContent, parseTemplateInput } from '../parse'

// Meta allows editing a template's content only while it is REJECTED or PAUSED (or APPROVED,
// with tight daily/monthly limits — not offered here: approved copy is changed by making a new
// template). Editing sends it back to review.
const RESUBMITTABLE = ['REJECTED', 'PAUSED']
// Only templates that never went live are deleted on Meta too. Approved ones may be in use
// elsewhere on the same number (e.g. Freshchat), so those are only removed from the ERP.
const DELETE_ON_META = ['PENDING', 'REJECTED']

async function authorise() {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role
  if (!session?.user?.id || !canManageWhatsappTemplates(role)) return null
  return session
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await authorise()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params
  const body = await req.json()
  const parsed = parseTemplateInput(body)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })

  const db = await getDb(session)
  const existing = await db.whatsappTemplate.findUnique({ where: { id } })
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  // Rows registered by hand (not linked to a Meta template id): free local edit, as before.
  if (!existing.metaTemplateId) {
    const clash = await db.whatsappTemplate.findUnique({ where: { brand_name_language: { brand: existing.brand, name: parsed.name, language: parsed.language } } })
    if (clash && clash.id !== id) return NextResponse.json({ error: 'This template (name + language) is already registered for this brand' }, { status: 409 })
    return NextResponse.json(await db.whatsappTemplate.update({ where: { id }, data: parsed }))
  }

  // Linked to Meta: name + language are fixed there. The label and placeholder labels are ERP-only.
  const local = { label: parsed.label, paramLabels: parsed.paramLabels }
  if (body.resubmit !== true) {
    return NextResponse.json(await db.whatsappTemplate.update({ where: { id }, data: local }))
  }

  if (!RESUBMITTABLE.includes(existing.status)) {
    return NextResponse.json({ error: `A ${existing.status.toLowerCase()} template can't be changed on Meta — create a new template instead` }, { status: 400 })
  }
  const content = parseMetaContent(body, parsed.bodyText)
  const invalid = validateTemplateContent(content)
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 })

  const tenantId = (session.user as { tenantId?: string }).tenantId
  if (!tenantId) return NextResponse.json({ error: 'No tenant' }, { status: 400 })
  const creds = await brandWabaCredentials(tenantId, existing.brand)
  if (!creds.ok) return NextResponse.json({ error: creds.error }, { status: 400 })
  const edited = await editMetaTemplate(existing.metaTemplateId, creds.data.apiToken, content)
  if (!edited.ok) return NextResponse.json({ error: edited.error }, { status: 502 })

  return NextResponse.json(await db.whatsappTemplate.update({
    where: { id },
    data: {
      ...local,
      bodyText: content.bodyText,
      headerText: content.headerText,
      footerText: content.footerText,
      bodyExamples: content.bodyExamples,
      category: content.category,
      status: 'PENDING',
      rejectedReason: null,
    },
  }))
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await authorise()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params
  const db = await getDb(session)
  const existing = await db.whatsappTemplate.findUnique({ where: { id } })
  if (!existing) return NextResponse.json({ ok: true })

  if (existing.metaTemplateId && DELETE_ON_META.includes(existing.status)) {
    const tenantId = (session.user as { tenantId?: string }).tenantId
    if (!tenantId) return NextResponse.json({ error: 'No tenant' }, { status: 400 })
    const creds = await brandWabaCredentials(tenantId, existing.brand)
    if (!creds.ok) return NextResponse.json({ error: creds.error }, { status: 400 })
    const removed = await deleteMetaTemplate(creds.data.wabaId, creds.data.apiToken, existing.metaTemplateId, existing.name)
    // Already gone on Meta → still drop our row; any other failure keeps both so nothing drifts.
    if (!removed.ok && !/does not exist|not found|nonexisting|Unsupported delete/i.test(removed.error)) {
      return NextResponse.json({ error: removed.error }, { status: 502 })
    }
  }

  await db.whatsappTemplate.delete({ where: { id } }).catch(() => null)
  return NextResponse.json({ ok: true, deletedOnMeta: !!existing.metaTemplateId && DELETE_ON_META.includes(existing.status) })
}
