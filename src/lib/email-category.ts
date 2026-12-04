// What an Email Inbox thread is — picked by the rep in the panel beside the thread (Roy, 4 Dec 2026),
// like the WhatsApp chat triage (src/lib/whatsapp-chat-category.ts). Client-safe constants.
// null on the thread = not sorted yet.

export const EMAIL_CATEGORIES = ['LEAD', 'GUEST', 'VENDOR', 'INTERNAL', 'SPAM'] as const
export type EmailCategory = typeof EMAIL_CATEGORIES[number]

export const EMAIL_CATEGORY_LABEL: Record<EmailCategory, string> = {
  LEAD: 'Lead',
  GUEST: 'Guest (booked)',
  VENDOR: 'Vendor / Agent',
  INTERNAL: 'Internal / Notification',
  SPAM: 'Spam',
}

export const EMAIL_CATEGORY_COLOR: Record<EmailCategory, string> = {
  LEAD: 'bg-success/10 text-success',
  GUEST: 'bg-info/10 text-info',
  VENDOR: 'bg-warning/10 text-warning',
  INTERNAL: 'bg-muted text-muted-foreground',
  SPAM: 'bg-destructive/10 text-destructive',
}

// Not a customer: the lead panel is replaced by a note (no lead / deal from this thread)
export const NO_LEAD_EMAIL_CATEGORIES: readonly EmailCategory[] = ['VENDOR', 'INTERNAL', 'SPAM']

export function isEmailCategory(value: unknown): value is EmailCategory {
  return typeof value === 'string' && (EMAIL_CATEGORIES as readonly string[]).includes(value)
}
