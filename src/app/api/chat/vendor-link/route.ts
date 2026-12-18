import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { chatInboxRole } from '@/lib/role-utils'
import { emitTenantEvent } from '@/lib/realtime-bus'
import { logActivity } from '@/lib/activity'
import {
  createVendorFromChat, describeLinkedVendor, isVendorLinkChannel, linkChatToVendor, loadChatForVendorLink, searchVendors, unlinkChatVendor,
  type VendorKind,
} from '@/lib/chat-vendor-link'

// Vendor / Agent link of a chat (src/lib/chat-vendor-link.ts).
// GET ?channel=email|whatsapp|instagram&conversationId=…&q=…  → { linked, options }
// POST { channel, conversationId, type: AGENT|SUPPLIER, id }          → link to an existing one
// POST { channel, conversationId, create: { type, name, email?, phone?, country? } } → create + link
// DELETE ?channel=…&conversationId=…                                   → unlink (contact stays on the vendor)

async function auth() {
  const session = await getServerSession(authOptions)
  const role = chatInboxRole((session?.user as { role?: string })?.role)
  if (!session?.user?.id || !['ADMIN', 'SALES'].includes(role)) return null
  return { session, role, userId: session.user.id, userName: session.user.name ?? session.user.email ?? 'Unknown' }
}

const CHANNEL_ENTITY = { email: 'EmailInboxConversation', whatsapp: 'WhatsappConversation', instagram: 'InstagramConversation' } as const

export async function GET(req: NextRequest) {
  const a = await auth()
  if (!a) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const sp = req.nextUrl.searchParams
  const channel = sp.get('channel')
  const conversationId = sp.get('conversationId') ?? ''
  if (!isVendorLinkChannel(channel) || !conversationId) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const db = await getDb(a.session)
  const chat = await loadChatForVendorLink(db, channel, conversationId, a.role, a.userId)
  if (!chat) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const [linked, options] = await Promise.all([
    describeLinkedVendor(db, chat),
    searchVendors(db, sp.get('q') ?? '', chat.identity),
  ])
  return NextResponse.json({ linked, options, identity: chat.identity })
}

export async function POST(req: NextRequest) {
  const a = await auth()
  if (!a) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = await req.json().catch(() => null)
  const channel = body?.channel
  const conversationId = typeof body?.conversationId === 'string' ? body.conversationId : ''
  if (!isVendorLinkChannel(channel) || !conversationId) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const isKind = (v: unknown): v is VendorKind => v === 'AGENT' || v === 'SUPPLIER'

  const db = await getDb(a.session)
  const chat = await loadChatForVendorLink(db, channel, conversationId, a.role, a.userId)
  if (!chat) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  let type: VendorKind
  let vendorId: string
  let created = false
  if (body.create) {
    const c = body.create
    const name = typeof c.name === 'string' ? c.name.trim() : ''
    if (!isKind(c.type) || !name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })
    const str = (v: unknown) => (typeof v === 'string' ? v : null)
    const res = await createVendorFromChat(db, c.type, { name, email: str(c.email), phone: str(c.phone), country: str(c.country) }, { id: a.userId, role: a.role })
    type = c.type
    vendorId = res.id
    created = !res.existed
  } else {
    if (!isKind(body.type) || typeof body.id !== 'string') return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
    const exists = body.type === 'AGENT'
      ? await db.agent.findUnique({ where: { id: body.id }, select: { id: true } })
      : await db.supplier.findUnique({ where: { id: body.id }, select: { id: true } })
    if (!exists) return NextResponse.json({ error: 'Vendor not found' }, { status: 404 })
    type = body.type
    vendorId = body.id
  }

  await linkChatToVendor(db, channel, conversationId, type, vendorId, chat.identity, { id: a.userId, name: a.userName })
  const linked = await describeLinkedVendor(db, { agentId: type === 'AGENT' ? vendorId : null, supplierId: type === 'SUPPLIER' ? vendorId : null, identity: chat.identity })

  logActivity({
    userId: a.userId, userName: a.userName, userRole: a.role,
    action: 'UPDATE', entity: CHANNEL_ENTITY[channel], entityId: conversationId,
    detail: `${created ? 'Created and linked' : 'Linked'} ${type === 'AGENT' ? 'agent' : 'supplier'} ${linked?.name ?? vendorId} to chat ${chat.identity.email || chat.identity.phone || chat.identity.instagram || chat.identity.name || conversationId}`,
  }, db).catch(() => {})
  emitTenantEvent(a.session.user.tenantId, 'chat')
  return NextResponse.json({ linked, created })
}

export async function DELETE(req: NextRequest) {
  const a = await auth()
  if (!a) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const sp = req.nextUrl.searchParams
  const channel = sp.get('channel')
  const conversationId = sp.get('conversationId') ?? ''
  if (!isVendorLinkChannel(channel) || !conversationId) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const db = await getDb(a.session)
  const chat = await loadChatForVendorLink(db, channel, conversationId, a.role, a.userId)
  if (!chat) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  await unlinkChatVendor(db, channel, conversationId)
  logActivity({
    userId: a.userId, userName: a.userName, userRole: a.role,
    action: 'UPDATE', entity: CHANNEL_ENTITY[channel], entityId: conversationId,
    detail: `Unlinked vendor / agent from chat ${chat.identity.email || chat.identity.phone || chat.identity.instagram || chat.identity.name || conversationId}`,
  }, db).catch(() => {})
  emitTenantEvent(a.session.user.tenantId, 'chat')
  return NextResponse.json({ ok: true })
}
