import type { MetaDmPlatform, Prisma, PrismaClient } from '@prisma/client'
import { DM_AD_INQUIRY_SOURCE } from '@/lib/lead-origin'
import { isHttpUrl } from '@/lib/url-safety'
import { finalizeInquiry } from '@/lib/contact-attribution'

// An Instagram / Messenger DM opened from an ad → an Inquiry on the chat's Lead, the DM counterpart
// of a Click-to-WhatsApp chat (src/lib/wa-chat-attribution.ts). Source "INSTAGRAM_AD" /
// "MESSENGER_AD"; adSourceId = the ad id, which ties it to its campaign on Marketing › Meta Ads
// (src/lib/meta-ads-attribution.ts). DMs that didn't come from an ad get no Inquiry.
//
// Meta names the ad in a `referral` block, on the webhook only: the Conversations API the Messenger
// poller reads (src/lib/messenger-sync.ts) doesn't have it. And only for an ad whose button opens the
// DM — someone who saw an ad, went to the profile and wrote from there arrives with no ad id.

/** Meta's `referral` on a DM webhook (message, postback, or an event of its own for an open thread). */
export interface MetaDmReferral {
  ref?: string
  ad_id?: string
  source?: string // "ADS" | "SHORTLINK" | …
  type?: string // "OPEN_THREAD"
  ads_context_data?: { ad_title?: string; photo_url?: string; video_url?: string; post_id?: string; product_id?: string }
}

/** The same ad on the same lead within a day is the same click (Meta re-sends, double subscriptions). */
const SAME_CLICK_MS = 24 * 60 * 60 * 1000

/** Only a referral naming an ad counts — ig.me / m.me links and shop products have none. */
export const isAdReferral = (r: MetaDmReferral | null | undefined): r is MetaDmReferral & { ad_id: string } =>
  !!r?.ad_id && /^\d+$/.test(String(r.ad_id))

const link = (v: string | undefined) => (v && v.length <= 2000 && isHttpUrl(v) ? v : null)

interface DmAd {
  platform: MetaDmPlatform
  conversationId: string
  referral: MetaDmReferral & { ad_id: string }
  text: string | null
  at: Date
}

// Instagram delivers each message twice, ~1s apart (two webhook subscriptions) — both can get here
// before either row is written.
const writing = new Map<string, Promise<string | null>>()

/** Returns the Inquiry of this ad click (new or already there); null when the chat has no Lead. */
export function recordMetaDmAd(db: PrismaClient, p: DmAd): Promise<string | null> {
  const key = `${p.conversationId}:${p.referral.ad_id}`
  const running = writing.get(key)
  if (running) return running
  const run = write(db, p).finally(() => writing.delete(key))
  writing.set(key, run)
  return run
}

async function write(db: PrismaClient, p: DmAd): Promise<string | null> {
  const conv = await db.instagramConversation.findUnique({ where: { id: p.conversationId }, select: { leadId: true, brand: true } })
  if (!conv?.leadId) return null
  const source = DM_AD_INQUIRY_SOURCE[p.platform]
  const adSourceId = String(p.referral.ad_id)
  const same = await db.inquiry.findFirst({
    where: {
      leadId: conv.leadId, source, adSourceId,
      createdAt: { gte: new Date(p.at.getTime() - SAME_CLICK_MS), lte: new Date(p.at.getTime() + SAME_CLICK_MS) },
    },
    select: { id: true },
  })
  if (same) return same.id
  const ad = p.referral.ads_context_data
  const platform = p.platform === 'INSTAGRAM' ? 'instagram' : 'facebook'
  const row = await db.inquiry.create({
    select: { id: true },
    data: {
      source, leadId: conv.leadId, brand: conv.brand,
      message: p.text?.slice(0, 2000) || null,
      adSourceId, adSourceType: 'ad',
      adHeadline: ad?.ad_title?.trim().slice(0, 500) || null,
      adMediaType: ad?.video_url ? 'video' : ad?.photo_url ? 'image' : null,
      adMediaUrl: link(ad?.photo_url) ?? link(ad?.video_url),
      utmSource: platform, utmMedium: 'paid', lastSource: platform, lastMedium: 'paid',
      rawPayload: JSON.parse(JSON.stringify({ referral: p.referral, instagramConversationId: p.conversationId })) as Prisma.InputJsonValue,
      createdAt: p.at,
    },
  })
  await finalizeInquiry(db, row.id, { brand: conv.brand }).catch(e => console.error('[meta-dm] ad attribution', e))
  return row.id
}
