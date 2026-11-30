import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import type { Role } from '@prisma/client'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { getEffectiveModules } from '@/lib/role-permissions'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { WHATSAPP_BRANDS, WHATSAPP_BRAND_SECRET_KEYS, WHATSAPP_GRAPH_VERSION, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { WA_PROFILE_LIMITS, WA_PROFILE_VERTICALS } from '@/lib/whatsapp-profile'

// Chat › WhatsApp Profile: the brand number's WhatsApp Business profile (what customers see when
// they tap the business name) — read and edited through the Cloud API, since our numbers live on
// the Cloud API and have no phone with the WhatsApp Business app to change it from.
//   GET  ?brand=SAMARA               current profile + display name status
//   PUT  { brand, about, ... }       update the text fields
//   POST multipart { brand, file }   replace the profile picture (Resumable Upload → handle)
// The display name itself is not editable here: a name change goes through Meta's review in
// WhatsApp Manager, so the page only shows it (and any pending change) read-only.

const G = `https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION}`
const PROFILE_FIELDS = 'about,address,description,email,profile_picture_url,websites,vertical'
const PHONE_FIELDS = 'display_phone_number,verified_name,name_status,new_display_name,new_name_status,quality_rating'
const MAX_PHOTO_BYTES = 5 * 1024 * 1024
const PHOTO_TYPES = ['image/jpeg', 'image/png']

type Creds = { phoneNumberId: string; apiToken: string }
type Ctx = { brand: WhatsappBrand; creds: Creds }

function metaError(data: { error?: { message?: string; error_user_msg?: string; error_data?: { details?: string } } }, status: number) {
  const e = data?.error
  const msg = e?.error_user_msg || e?.error_data?.details || e?.message
  return `Meta: ${msg ?? `returned ${status}`}`
}

async function graph(url: string, token: string, init?: RequestInit) {
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init?.headers ?? {}) } })
  const data = await res.json().catch(() => ({}))
  return { ok: res.ok, status: res.status, data }
}

// Whoever has the Chat › WhatsApp Profile module (ADMIN by default; Roles & Permissions can grant
// it to other roles) gets the whole page — read, edit, and photo upload.
async function resolve(brandRaw: unknown): Promise<Ctx | NextResponse> {
  const session = await getServerSession(authOptions)
  const role = (session?.user as { role?: string })?.role as Role | undefined
  if (!session?.user?.id || !role) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const modules = await getEffectiveModules(await getDb(session), role)
  if (!modules.includes('chat-whatsapp-profile')) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const brand = (WHATSAPP_BRANDS as readonly string[]).includes(String(brandRaw)) ? (brandRaw as WhatsappBrand) : null
  if (!brand) return NextResponse.json({ error: 'Invalid or missing brand' }, { status: 400 })
  const tenantId = (session.user as { tenantId?: string }).tenantId
  if (!tenantId) return NextResponse.json({ error: 'No tenant' }, { status: 400 })
  const keys = WHATSAPP_BRAND_SECRET_KEYS[brand]
  const [phoneNumberId, apiToken] = await Promise.all([getTenantSecret(tenantId, keys.phoneNumberId), getTenantSecret(tenantId, keys.apiToken)])
  if (!phoneNumberId || !apiToken) {
    return NextResponse.json({ error: 'Phone Number ID and API Token must be set for this brand in Super Admin > tenant secrets' }, { status: 400 })
  }
  return { brand, creds: { phoneNumberId, apiToken } }
}

export async function GET(req: NextRequest) {
  const ctx = await resolve(req.nextUrl.searchParams.get('brand'))
  if (ctx instanceof NextResponse) return ctx
  const { phoneNumberId, apiToken } = ctx.creds
  try {
    const [phone, profile] = await Promise.all([
      graph(`${G}/${phoneNumberId}?fields=${PHONE_FIELDS}`, apiToken),
      graph(`${G}/${phoneNumberId}/whatsapp_business_profile?fields=${PROFILE_FIELDS}`, apiToken),
    ])
    if (!phone.ok) return NextResponse.json({ error: metaError(phone.data, phone.status) }, { status: 502 })
    if (!profile.ok) return NextResponse.json({ error: metaError(profile.data, profile.status) }, { status: 502 })
    return NextResponse.json({ phone: phone.data, profile: profile.data?.data?.[0] ?? {} })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Failed to reach Meta' }, { status: 502 })
  }
}

export async function PUT(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as Record<string, unknown>
  const ctx = await resolve(body.brand)
  if (ctx instanceof NextResponse) return ctx
  const { phoneNumberId, apiToken } = ctx.creds

  const str = (k: 'about' | 'address' | 'description' | 'email') => (typeof body[k] === 'string' ? (body[k] as string).trim() : '')
  const fields = { about: str('about'), address: str('address'), description: str('description'), email: str('email') }
  for (const [k, v] of Object.entries(fields) as [keyof typeof fields, string][]) {
    if (v.length > WA_PROFILE_LIMITS[k]) return NextResponse.json({ error: `${k} is longer than ${WA_PROFILE_LIMITS[k]} characters` }, { status: 400 })
  }
  if (fields.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)) return NextResponse.json({ error: 'Email is not valid' }, { status: 400 })
  const websites = (Array.isArray(body.websites) ? body.websites : []).map(w => String(w ?? '').trim()).filter(Boolean)
  if (websites.length > 2) return NextResponse.json({ error: 'At most 2 websites' }, { status: 400 })
  for (const w of websites) {
    if (!/^https?:\/\/\S+$/i.test(w)) return NextResponse.json({ error: `Website must start with http:// or https:// — "${w}"` }, { status: 400 })
    if (w.length > WA_PROFILE_LIMITS.website) return NextResponse.json({ error: `Website is longer than ${WA_PROFILE_LIMITS.website} characters` }, { status: 400 })
  }
  const vertical = typeof body.vertical === 'string' && body.vertical ? body.vertical : ''
  if (vertical && !WA_PROFILE_VERTICALS.some(v => v.value === vertical)) return NextResponse.json({ error: 'Invalid category' }, { status: 400 })

  // The page sends only the fields that changed. Meta keeps a field's old value when it is left
  // out, so an untouched field is never overwritten; a field the admin emptied arrives as '' to clear it.
  const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k)
  const payload: Record<string, unknown> = { messaging_product: 'whatsapp' }
  for (const k of ['about', 'address', 'description', 'email'] as const) if (has(k)) payload[k] = fields[k]
  if (has('websites')) payload.websites = websites
  if (vertical) payload.vertical = vertical
  if (Object.keys(payload).length === 1) return NextResponse.json({ ok: true })
  try {
    const r = await graph(`${G}/${phoneNumberId}/whatsapp_business_profile`, apiToken, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })
    if (!r.ok) return NextResponse.json({ error: metaError(r.data, r.status) }, { status: 502 })
    return NextResponse.json({ ok: true })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Failed to reach Meta' }, { status: 502 })
  }
}

export async function POST(req: NextRequest) {
  const form = await req.formData().catch(() => null)
  if (!form) return NextResponse.json({ error: 'Expected multipart form data' }, { status: 400 })
  const ctx = await resolve(form.get('brand'))
  if (ctx instanceof NextResponse) return ctx
  const { phoneNumberId, apiToken } = ctx.creds

  const file = form.get('file')
  if (!(file instanceof File)) return NextResponse.json({ error: 'No file uploaded' }, { status: 400 })
  if (!PHOTO_TYPES.includes(file.type)) return NextResponse.json({ error: 'Photo must be a JPG or PNG' }, { status: 400 })
  if (file.size > MAX_PHOTO_BYTES) return NextResponse.json({ error: 'Photo must be 5 MB or smaller' }, { status: 400 })

  try {
    // The Resumable Upload API lives on the Meta App, not the phone number — the app id comes
    // from the brand's own token, so no extra secret is needed.
    const dbg = await graph(`${G}/debug_token?input_token=${encodeURIComponent(apiToken)}`, apiToken)
    const appId = dbg.data?.data?.app_id as string | undefined
    if (!appId) return NextResponse.json({ error: dbg.ok ? 'Could not find the Meta App of this brand\'s token' : metaError(dbg.data, dbg.status) }, { status: 502 })

    const qs = new URLSearchParams({ file_name: file.name || 'profile', file_length: String(file.size), file_type: file.type })
    const session = await graph(`${G}/${appId}/uploads?${qs}`, apiToken, { method: 'POST' })
    const sessionId = session.data?.id as string | undefined
    if (!session.ok || !sessionId) return NextResponse.json({ error: metaError(session.data, session.status) }, { status: 502 })

    // The upload step itself authenticates with "OAuth <token>", not "Bearer".
    const upRes = await fetch(`${G}/${sessionId}`, {
      method: 'POST',
      headers: { Authorization: `OAuth ${apiToken}`, file_offset: '0' },
      body: Buffer.from(await file.arrayBuffer()),
    })
    const up = await upRes.json().catch(() => ({}))
    if (!upRes.ok || !up?.h) return NextResponse.json({ error: metaError(up, upRes.status) }, { status: 502 })

    const set = await graph(`${G}/${phoneNumberId}/whatsapp_business_profile`, apiToken, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', profile_picture_handle: up.h }),
    })
    if (!set.ok) return NextResponse.json({ error: metaError(set.data, set.status) }, { status: 502 })
    return NextResponse.json({ ok: true })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Failed to reach Meta' }, { status: 502 })
  }
}
