// Link a chat (Email Inbox thread / WhatsApp chat / Instagram or Messenger DM) to a Vendor / Agent
// (Roy, 7 Dec 2026): picking "Vendor / Agent" in the panel beside a chat lists our Agents and
// Suppliers to search, pick or create on the spot, and the chat's address / number / IG handle is
// added to that Agent's contacts (or fills the Supplier's empty email / phone) — so it's a real
// connection, not just a label. API: /api/chat/vendor-link. UI: src/components/chat/ChatVendorLink.tsx.
import type { PrismaClient } from '@prisma/client'
import { emailConversationScope } from '@/lib/email-inbox'
import { salesCanAccessConversation } from '@/lib/whatsapp-distribution'
import { retireSpamChatLead } from '@/lib/whatsapp-lead'
import { isNoLeadChatCategory } from '@/lib/whatsapp-chat-category'

export const VENDOR_LINK_CHANNELS = ['email', 'whatsapp', 'instagram'] as const
export type VendorLinkChannel = typeof VENDOR_LINK_CHANNELS[number]
export function isVendorLinkChannel(v: unknown): v is VendorLinkChannel {
  return typeof v === 'string' && (VENDOR_LINK_CHANNELS as readonly string[]).includes(v)
}

export type VendorKind = 'AGENT' | 'SUPPLIER'

export interface VendorOption {
  type: VendorKind
  id: string
  name: string
  email: string | null
  phone: string | null
  // Matched by this chat's email / number / IG handle — listed first as a suggestion
  match?: boolean
}

/** Who is on the other side of the chat — what gets saved as the vendor's contact. */
export interface ChatIdentity {
  name: string | null
  email: string | null
  phone: string | null
  instagram: string | null
  platform: 'EMAIL' | 'WHATSAPP' | 'INSTAGRAM' | 'MESSENGER'
}

interface ChatRow {
  identity: ChatIdentity
  agentId: string | null
  supplierId: string | null
}

/** The chat as the caller may see it (same scope as the chat's own routes), or null. */
export async function loadChatForVendorLink(db: PrismaClient, channel: VendorLinkChannel, id: string, role: string, userId: string): Promise<ChatRow | null> {
  if (channel === 'email') {
    const c = await db.emailInboxConversation.findFirst({
      where: { id, ...emailConversationScope(role, userId) },
      select: { fromEmail: true, fromName: true, agentId: true, supplierId: true },
    })
    if (!c) return null
    return { agentId: c.agentId, supplierId: c.supplierId, identity: { name: c.fromName, email: c.fromEmail.toLowerCase(), phone: null, instagram: null, platform: 'EMAIL' } }
  }
  if (channel === 'whatsapp') {
    const c = await db.whatsappConversation.findUnique({ where: { id }, select: { phone: true, contactName: true, assignedToId: true, agentId: true, supplierId: true } })
    if (!c || (role !== 'ADMIN' && !salesCanAccessConversation(c, userId))) return null
    return { agentId: c.agentId, supplierId: c.supplierId, identity: { name: c.contactName, email: null, phone: c.phone, instagram: null, platform: 'WHATSAPP' } }
  }
  const c = await db.instagramConversation.findUnique({ where: { id }, select: { platform: true, igUsername: true, displayName: true, assignedToId: true, agentId: true, supplierId: true } })
  if (!c || (role !== 'ADMIN' && !salesCanAccessConversation(c, userId))) return null
  return {
    agentId: c.agentId, supplierId: c.supplierId,
    identity: { name: c.displayName || c.igUsername, email: null, phone: null, instagram: c.igUsername?.replace(/^@/, '') || null, platform: c.platform },
  }
}

/** Last 9 digits — enough to match "+62 812-3456-789", "0812 3456 789" and "62812…" to each other. */
function phoneTail(raw: string | null | undefined): string | null {
  const d = (raw ?? '').replace(/\D/g, '')
  return d.length >= 7 ? d.slice(-9) : null
}

function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const ta = phoneTail(a), tb = phoneTail(b)
  return !!ta && ta === tb
}

/**
 * Agents + Suppliers for the picker. With a query: name / email / phone contains it. Without: this
 * chat's matches first (flagged `match`), then the rest alphabetically. Active ones only.
 */
export async function searchVendors(db: PrismaClient, q: string, identity: ChatIdentity | null, limit = 25): Promise<VendorOption[]> {
  const term = q.trim()
  const tail = phoneTail(term)
  const agentWhere = term
    ? { isActive: true, OR: [
        { name: { contains: term, mode: 'insensitive' as const } },
        { email: { contains: term, mode: 'insensitive' as const } },
        { contacts: { some: { OR: [{ name: { contains: term, mode: 'insensitive' as const } }, { email: { contains: term, mode: 'insensitive' as const } }] } } },
        ...(tail ? [{ whatsapp: { contains: tail.slice(-7) } }, { contacts: { some: { whatsapp: { contains: tail.slice(-7) } } } }] : []),
      ] }
    : { isActive: true }
  const supplierWhere = term
    ? { isActive: true, OR: [
        { name: { contains: term, mode: 'insensitive' as const } },
        { email: { contains: term, mode: 'insensitive' as const } },
        { contact: { contains: term, mode: 'insensitive' as const } },
        ...(tail ? [{ phone: { contains: tail.slice(-7) } }] : []),
      ] }
    : { isActive: true }

  const [agents, suppliers, matches] = await Promise.all([
    db.agent.findMany({ where: agentWhere, select: { id: true, name: true, email: true, whatsapp: true }, orderBy: { name: 'asc' }, take: limit }),
    db.supplier.findMany({ where: supplierWhere, select: { id: true, name: true, email: true, phone: true }, orderBy: { name: 'asc' }, take: limit }),
    term || !identity ? Promise.resolve([] as VendorOption[]) : findVendorMatches(db, identity),
  ])
  const list: VendorOption[] = [
    ...agents.map(a => ({ type: 'AGENT' as const, id: a.id, name: a.name, email: a.email, phone: a.whatsapp })),
    ...suppliers.map(s => ({ type: 'SUPPLIER' as const, id: s.id, name: s.name, email: s.email, phone: s.phone })),
  ].sort((a, b) => a.name.localeCompare(b.name))
  const seen = new Set(matches.map(m => `${m.type}:${m.id}`))
  return [...matches, ...list.filter(v => !seen.has(`${v.type}:${v.id}`))].slice(0, limit)
}

/** Agents / Suppliers that already know this chat's email, number or IG handle. */
async function findVendorMatches(db: PrismaClient, identity: ChatIdentity): Promise<VendorOption[]> {
  const out: VendorOption[] = []
  const tail = phoneTail(identity.phone)
  const agentOr = [
    ...(identity.email ? [{ email: { equals: identity.email, mode: 'insensitive' as const } }, { contacts: { some: { email: { equals: identity.email, mode: 'insensitive' as const } } } }] : []),
    ...(tail ? [{ whatsapp: { contains: tail.slice(-7) } }, { contacts: { some: { whatsapp: { contains: tail.slice(-7) } } } }] : []),
    ...(identity.instagram ? [{ instagram: { contains: identity.instagram, mode: 'insensitive' as const } }, { contacts: { some: { instagram: { equals: identity.instagram, mode: 'insensitive' as const } } } }] : []),
  ]
  const supplierOr = [
    ...(identity.email ? [{ email: { equals: identity.email, mode: 'insensitive' as const } }] : []),
    ...(tail ? [{ phone: { contains: tail.slice(-7) } }] : []),
  ]
  if (agentOr.length) {
    const agents = await db.agent.findMany({
      where: { isActive: true, OR: agentOr },
      select: { id: true, name: true, email: true, whatsapp: true, contacts: { select: { whatsapp: true } } },
      take: 10,
    })
    for (const a of agents) {
      // `contains` on the last 7 digits is a loose pre-filter — confirm on the last 9
      if (tail && !identity.email && !identity.instagram && !samePhone(a.whatsapp, identity.phone) && !a.contacts.some(c => samePhone(c.whatsapp, identity.phone))) continue
      out.push({ type: 'AGENT', id: a.id, name: a.name, email: a.email, phone: a.whatsapp, match: true })
    }
  }
  if (supplierOr.length) {
    const suppliers = await db.supplier.findMany({ where: { isActive: true, OR: supplierOr }, select: { id: true, name: true, email: true, phone: true }, take: 10 })
    for (const s of suppliers) {
      if (tail && !identity.email && !samePhone(s.phone, identity.phone)) continue
      out.push({ type: 'SUPPLIER', id: s.id, name: s.name, email: s.email, phone: s.phone, match: true })
    }
  }
  return out
}

export interface LinkedVendor extends VendorOption {
  // The chat's person is on the agent's contact list (always true right after linking)
  contactName: string | null
}

export async function describeLinkedVendor(db: PrismaClient, row: Pick<ChatRow, 'agentId' | 'supplierId' | 'identity'>): Promise<LinkedVendor | null> {
  if (row.agentId) {
    const a = await db.agent.findUnique({ where: { id: row.agentId }, select: { id: true, name: true, email: true, whatsapp: true, contacts: { select: { name: true, email: true, whatsapp: true, instagram: true } } } })
    if (!a) return null
    const contact = a.contacts.find(c => contactMatches(c, row.identity))
    return { type: 'AGENT', id: a.id, name: a.name, email: a.email, phone: a.whatsapp, contactName: contact?.name ?? null }
  }
  if (row.supplierId) {
    const s = await db.supplier.findUnique({ where: { id: row.supplierId }, select: { id: true, name: true, email: true, phone: true, contact: true } })
    if (!s) return null
    return { type: 'SUPPLIER', id: s.id, name: s.name, email: s.email, phone: s.phone, contactName: s.contact }
  }
  return null
}

function contactMatches(c: { email: string | null; whatsapp: string | null; instagram: string | null }, identity: ChatIdentity): boolean {
  if (identity.email && c.email?.trim().toLowerCase() === identity.email) return true
  if (identity.phone && samePhone(c.whatsapp, identity.phone)) return true
  if (identity.instagram && c.instagram?.replace(/^@/, '').toLowerCase() === identity.instagram.toLowerCase()) return true
  return false
}

/**
 * Saves the chat's person on the vendor: an Agent gets an AgentContact (unless one with this
 * email / number / IG already exists) and its own empty email / WhatsApp / Instagram filled; a
 * Supplier (no contact list) gets its empty contact name / email / phone filled.
 */
async function addChatContactToVendor(db: PrismaClient, type: VendorKind, vendorId: string, identity: ChatIdentity, by: { id: string; name: string }): Promise<void> {
  if (type === 'AGENT') {
    const agent = await db.agent.findUnique({ where: { id: vendorId }, select: { name: true, email: true, whatsapp: true, instagram: true, contacts: { select: { email: true, whatsapp: true, instagram: true } } } })
    if (!agent) return
    const hasIdentity = !!(identity.email || identity.phone || identity.instagram)
    if (hasIdentity && !agent.contacts.some(c => contactMatches(c, identity))) {
      await db.agentContact.create({
        data: {
          agentId: vendorId,
          name: identity.name?.trim() || identity.email || identity.phone || (identity.instagram ? `@${identity.instagram}` : agent.name),
          email: identity.email, whatsapp: identity.phone, instagram: identity.instagram,
          addedById: by.id, addedByName: by.name,
        },
      })
    }
    const fill: { email?: string; whatsapp?: string; instagram?: string } = {}
    if (!agent.email && identity.email) fill.email = identity.email
    if (!agent.whatsapp && identity.phone) fill.whatsapp = identity.phone
    if (!agent.instagram && identity.instagram) fill.instagram = `@${identity.instagram}`
    if (Object.keys(fill).length) await db.agent.update({ where: { id: vendorId }, data: fill })
    return
  }
  const s = await db.supplier.findUnique({ where: { id: vendorId }, select: { contact: true, email: true, phone: true } })
  if (!s) return
  const fill: { contact?: string; email?: string; phone?: string } = {}
  if (!s.contact && identity.name?.trim()) fill.contact = identity.name.trim()
  if (!s.email && identity.email) fill.email = identity.email
  if (!s.phone && identity.phone) fill.phone = identity.phone
  if (Object.keys(fill).length) await db.supplier.update({ where: { id: vendorId }, data: fill })
}

/**
 * Links the chat to the vendor and adds its contact. Email / WhatsApp are also sorted as
 * Vendor (WhatsApp: its lead + open deals retired, same as picking Vendor by hand).
 */
export async function linkChatToVendor(db: PrismaClient, channel: VendorLinkChannel, conversationId: string, type: VendorKind, vendorId: string, identity: ChatIdentity, by: { id: string; name: string }): Promise<void> {
  const link = type === 'AGENT' ? { agentId: vendorId, supplierId: null } : { agentId: null, supplierId: vendorId }
  if (channel === 'email') {
    await db.emailInboxConversation.update({ where: { id: conversationId }, data: { ...link, category: 'VENDOR' } })
  } else if (channel === 'whatsapp') {
    const before = await db.whatsappConversation.findUnique({ where: { id: conversationId }, select: { category: true } })
    await db.whatsappConversation.update({ where: { id: conversationId }, data: { ...link, category: 'VENDOR' } })
    if (before && !isNoLeadChatCategory(before.category)) {
      await retireSpamChatLead(db, conversationId).catch(e => console.error('[vendor link] lead retire failed', e))
    }
  } else {
    await db.instagramConversation.update({ where: { id: conversationId }, data: link })
  }
  await addChatContactToVendor(db, type, vendorId, identity, by)
}

export async function unlinkChatVendor(db: PrismaClient, channel: VendorLinkChannel, conversationId: string): Promise<void> {
  const data = { agentId: null, supplierId: null }
  if (channel === 'email') await db.emailInboxConversation.update({ where: { id: conversationId }, data })
  else if (channel === 'whatsapp') await db.whatsappConversation.update({ where: { id: conversationId }, data })
  else await db.instagramConversation.update({ where: { id: conversationId }, data })
}

/** New Agent / Supplier typed in the chat panel — an existing one with the same name is reused. */
export async function createVendorFromChat(db: PrismaClient, type: VendorKind, input: { name: string; email?: string | null; phone?: string | null; country?: string | null }, by: { id: string; role: string }): Promise<{ id: string; existed: boolean }> {
  const name = input.name.trim()
  const email = input.email?.trim() || null
  const phone = input.phone?.trim() || null
  if (type === 'AGENT') {
    const existing = await db.agent.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true } })
    if (existing) return { id: existing.id, existed: true }
    const a = await db.agent.create({
      data: {
        name, email, whatsapp: phone, country: input.country?.trim() || null, source: 'Chat',
        // Same as POST /api/agents: an agent a sales rep adds is theirs
        salespersonId: by.role === 'SALES' ? by.id : null,
      },
      select: { id: true },
    })
    return { id: a.id, existed: false }
  }
  const existing = await db.supplier.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true } })
  if (existing) return { id: existing.id, existed: true }
  const s = await db.supplier.create({ data: { name, email, phone }, select: { id: true } })
  return { id: s.id, existed: false }
}
