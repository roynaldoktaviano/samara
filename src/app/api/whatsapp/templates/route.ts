import { NextRequest, NextResponse } from 'next/server'
import { chatRole } from '@/lib/role-utils'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { WHATSAPP_BRANDS, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { listWhatsappTemplates } from '@/lib/whatsapp-templates'
import { brandWabaCredentials, canManageWhatsappTemplates, createMetaTemplate, validateTemplateContent } from '@/lib/whatsapp-template-meta'
import { parseMetaContent, parseTemplateInput } from './parse'

function parseBrand(value: string | null): WhatsappBrand | null {
  return (WHATSAPP_BRANDS as readonly string[]).includes(value ?? '') ? (value as WhatsappBrand) : null
}

// GET ?brand=X — APPROVED templates offered in the compose UIs (+ the built-in hello_world
// sample). `?manage=1` (ADMIN / Marketing) returns every row incl. pending/rejected, with ids,
// for the Chat > WhatsApp Templates screen.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const rawRole = (session?.user as { role?: string })?.role
  const role = chatRole(rawRole)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const brand = parseBrand(req.nextUrl.searchParams.get('brand'))
  if (!brand) return NextResponse.json({ error: 'Invalid or missing brand' }, { status: 400 })

  if (req.nextUrl.searchParams.get('manage') === '1') {
    if (!canManageWhatsappTemplates(rawRole)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const db = await getDb(session)
    return NextResponse.json(await db.whatsappTemplate.findMany({ where: { brand }, orderBy: { label: 'asc' } }))
  }
  if (!['ADMIN', 'SALES'].includes(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  return NextResponse.json(await listWhatsappTemplates(db, brand))
}

// POST { brand, mode, ... }
//   mode 'submit'   — create the template on Meta (goes to review, usually PENDING) and track it.
//   mode 'register' — (default) record a template that already exists/approved in Meta Business Manager.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role
  if (!session?.user?.id || !canManageWhatsappTemplates(role)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()
  const brand = parseBrand(typeof body.brand === 'string' ? body.brand : null)
  if (!brand) return NextResponse.json({ error: 'Invalid or missing brand' }, { status: 400 })
  const parsed = parseTemplateInput(body)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })

  const db = await getDb(session)
  const clash = await db.whatsappTemplate.findUnique({ where: { brand_name_language: { brand, name: parsed.name, language: parsed.language } } })
  if (clash) return NextResponse.json({ error: 'A template with this name + language already exists for this brand' }, { status: 409 })

  if (body.mode !== 'submit') {
    return NextResponse.json(await db.whatsappTemplate.create({ data: { brand, ...parsed } }))
  }

  const content = parseMetaContent(body, parsed.bodyText)
  const invalid = validateTemplateContent(content)
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 })

  const tenantId = (session.user as { tenantId?: string }).tenantId
  if (!tenantId) return NextResponse.json({ error: 'No tenant' }, { status: 400 })
  const creds = await brandWabaCredentials(tenantId, brand)
  if (!creds.ok) return NextResponse.json({ error: creds.error }, { status: 400 })

  const created = await createMetaTemplate(creds.data.wabaId, creds.data.apiToken, parsed.name, parsed.language, content)
  if (!created.ok) return NextResponse.json({ error: created.error }, { status: 502 })

  const template = await db.whatsappTemplate.create({
    data: {
      brand, ...parsed,
      headerText: content.headerText,
      footerText: content.footerText,
      bodyExamples: content.bodyExamples,
      // Meta may re-categorise (e.g. Utility → Marketing) — keep what it decided.
      category: created.data.category ?? content.category,
      status: (created.data.status ?? 'PENDING').toUpperCase(),
      metaTemplateId: created.data.id,
      createdById: session.user.id,
    },
  })
  return NextResponse.json(template)
}
