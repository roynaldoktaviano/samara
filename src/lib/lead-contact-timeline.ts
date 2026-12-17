// A lead's contact history: website / instant-form inquiries and chat contacts on one timeline.
// Shared by the Leads detail page and the Sales Pipeline's lead popup.

// One chat contact — see src/lib/lead-contact.ts.
export interface LeadContact {
  id: string
  channel: 'WHATSAPP' | 'INSTAGRAM' | 'MESSENGER' | 'EMAIL'
  brand?: string | null
  message?: string | null
  isFirstContact: boolean
  whatsappConversationId?: string | null
  instagramConversationId?: string | null
  emailConversationId?: string | null
  createdAt: string
}

export const CONTACT_CHANNEL_LABEL: Record<LeadContact['channel'], string> = { WHATSAPP: 'WhatsApp', INSTAGRAM: 'Instagram DM', MESSENGER: 'Messenger', EMAIL: 'Email' }
export const CONTACT_CHANNEL_COLOR: Record<LeadContact['channel'], string> = {
  WHATSAPP: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
  INSTAGRAM: 'bg-pink-100 text-pink-800 dark:bg-pink-950 dark:text-pink-200',
  MESSENGER: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200',
  EMAIL: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
}

// A WhatsApp chat is logged twice: once as the LeadContact (the chat itself) and once as the
// Inquiry carrying its attribution (ad referral / website tap / direct — src/lib/wa-tap.ts,
// src/lib/wa-chat-attribution.ts) — as is an Instagram / Messenger DM opened from an ad, whose Inquiry is
// recognised by its source (INSTAGRAM_AD / MESSENGER_AD, src/lib/meta-dm-attribution.ts). Pair them so the timeline shows one card per chat.
const CONTACT_PAIR_WINDOW_MS = 24 * 60 * 60 * 1000
export function pairChatInquiries<I extends { id: string; createdAt: string; whatsappConversationId?: string | null; source?: string }>(contacts: LeadContact[], inquiries: I[]) {
  const used = new Set<string>()
  const chatEntries = contacts.map(chat => {
    let match: I | null = null
    if (chat.whatsappConversationId || chat.instagramConversationId) {
      const at = new Date(chat.createdAt).getTime()
      let best = Infinity
      for (const inq of inquiries) {
        if (used.has(inq.id)) continue
        if (chat.whatsappConversationId ? inq.whatsappConversationId !== chat.whatsappConversationId : inq.source !== `${chat.channel}_AD`) continue
        const d = Math.abs(new Date(inq.createdAt).getTime() - at)
        if (d < CONTACT_PAIR_WINDOW_MS && d < best) { best = d; match = inq }
      }
      if (match) used.add(match.id)
    }
    return { at: chat.createdAt, chat: chat as LeadContact | null, inq: match }
  })
  return [
    ...chatEntries,
    ...inquiries.filter(i => !used.has(i.id)).map(inq => ({ at: inq.createdAt, chat: null as LeadContact | null, inq: inq as I | null })),
  ].sort((a, b) => b.at.localeCompare(a.at))
}
