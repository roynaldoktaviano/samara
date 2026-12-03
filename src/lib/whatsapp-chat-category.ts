// Client-safe constants for WhatsApp chat triage (see src/lib/whatsapp-lead.ts for the
// server-side logic) — kept separate so UI components don't pull in server-only modules.

export const WHATSAPP_CHAT_CATEGORIES = ['UNSORTED', 'SALES', 'GUEST', 'VENDOR', 'SPAM'] as const
export type WhatsappChatCategory = typeof WHATSAPP_CHAT_CATEGORIES[number]

export const WHATSAPP_CHAT_CATEGORY_LABEL: Record<WhatsappChatCategory, string> = {
  UNSORTED: 'Belum dipilah',
  SALES: 'Sales',
  GUEST: 'Tamu (sudah booking)',
  VENDOR: 'Vendor / Partner',
  SPAM: 'Spam / Salah nomor',
}

// Chats that are not customers — Spam / wrong number and Vendor / Partner (Roy, 3 Dec 2026): no lead,
// no deal, the lead panel is switched off (retireSpamChatLead in src/lib/whatsapp-lead.ts).
export const NO_LEAD_CHAT_CATEGORIES = ['SPAM', 'VENDOR'] as const satisfies readonly WhatsappChatCategory[]
export function isNoLeadChatCategory(value: string | null | undefined): boolean {
  return !!value && (NO_LEAD_CHAT_CATEGORIES as readonly string[]).includes(value)
}

export function isWhatsappChatCategory(value: unknown): value is WhatsappChatCategory {
  return typeof value === 'string' && (WHATSAPP_CHAT_CATEGORIES as readonly string[]).includes(value)
}
