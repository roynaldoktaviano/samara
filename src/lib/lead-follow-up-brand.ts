// Which of our WhatsApp numbers to follow a lead up from — a Mischief lead gets the Mischief
// number, an Otium lead the Otium number, etc. Used to preselect "Brand Number" in the
// Leads › Follow up by WhatsApp dialog (sales can still change it).
//
// Strongest signal first:
//   1. its open deal's brand (newest) — the enquiry being worked, set by the deal maker /
//      Freshsales sync from the acquisition brand or yacht
//   2. its newest enquiry's acquisition brand (site / form / number it came in on)
//   3. the number it last chatted with us on (WhatsApp, then IG / Messenger account)
//   4. the yacht in its Product Interest ("Mischief", "Otium", …)
//   5. its newest Won / Lost deal's brand
// Nothing known → the tenant's main brand.
import type { Prisma, PrismaClient, WhatsappBrand } from '@prisma/client'
import { brandForInquiry } from '@/lib/whatsapp-lead'
import { clampTenantBrand, tenantDefaultBrand, WHATSAPP_BRAND_LABELS } from '@/lib/whatsapp-brands'

type Db = PrismaClient | Prisma.TransactionClient

export interface FollowUpBrand {
  brand: WhatsappBrand
  /** Short why, shown under the select ("Open deal is Mischief"). Null = plain fallback. */
  reason: string | null
}

function brandFromInterest(text: string | null | undefined): WhatsappBrand | null {
  if (!text) return null
  if (/siloina/i.test(text)) return 'SILOINA'
  if (/otium/i.test(text)) return 'OTIUM'
  if (/mischief/i.test(text)) return 'MISCHIEF'
  if (/samara/i.test(text)) return 'SAMARA'
  return null
}

export async function leadFollowUpBrand(db: Db, leadId: string, tenantSlug: string | null | undefined): Promise<FollowUpBrand | null> {
  const lead = await db.lead.findUnique({
    where: { id: leadId },
    select: {
      productInterest: true,
      deals: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' }, select: { brand: true, stage: true, productInterest: true } },
      inquiries: { orderBy: { createdAt: 'desc' }, take: 1, select: { brand: true, website: true, url: true, tripType: true } },
      whatsappConversations: { orderBy: { lastMessageAt: 'desc' }, take: 1, select: { brand: true } },
      instagramConversations: { where: { brand: { not: null } }, orderBy: { lastMessageAt: 'desc' }, take: 1, select: { brand: true } },
    },
  })
  if (!lead) return null
  const pick = (brand: WhatsappBrand, reason: string): FollowUpBrand => {
    const b = clampTenantBrand(tenantSlug, brand)
    return { brand: b, reason: reason.replace('{brand}', WHATSAPP_BRAND_LABELS[b]) }
  }

  const openDeal = lead.deals.find(d => d.stage !== 'CLOSED_WON' && d.stage !== 'CLOSED_LOST')
  if (openDeal) return pick(openDeal.brand, 'Open deal is {brand}')

  const inq = lead.inquiries[0]
  if (inq) {
    let host = inq.website
    if (!host && inq.url) { try { host = new URL(inq.url).hostname } catch { host = null } }
    const b = inq.brand ?? (host || inq.tripType ? brandForInquiry(host, inq.tripType) : null)
    if (b) return pick(b, 'Latest enquiry came in on {brand}')
  }

  const wa = lead.whatsappConversations[0]
  if (wa) return pick(wa.brand, 'Last chatted on the {brand} WhatsApp')
  const ig = lead.instagramConversations[0]
  if (ig?.brand) return pick(ig.brand, 'Last messaged {brand} on Instagram / Messenger')

  const fromInterest = brandFromInterest(lead.productInterest)
  if (fromInterest) return pick(fromInterest, 'Product interest is {brand}')

  const closed = lead.deals[0]
  if (closed) return pick(closed.brand, 'Last deal was {brand}')

  return { brand: tenantDefaultBrand(tenantSlug), reason: null }
}
