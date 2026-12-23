// Contacts tags (Roy, 18 Dec 2026) — what a person is across the ERP, several at once
// (GET /api/contacts computes them):
//  LEAD_FORM   — a lead that came in through a form (website enquiry / Meta instant form)
//  INCOMPLETE_LEAD — a website form the site itself refused (CF7 spam / validation / mail error, closed
//                page) that still reached the ERP: saved from the browser copy (FormCapture outcome
//                'rescued', src/lib/form-capture.ts) or handed over from Freshsales (Inquiry.rawPayload
//                erp_via 'freshsales', src/lib/freshsales-form-handoff.ts) — Roy, 19 Dec 2026
//  LEAD        — a lead from anywhere else (WhatsApp, Instagram, Messenger, email, phone, agent…)
//  IMPORTED    — a lead brought over from Freshsales with no known channel (entrySource OTHER)
//  LEAD_MAGNET — asked for a lead-magnet PDF
//  GUEST       — has a guest profile (booked / travelled)
//  SUBSCRIBER  — on the newsletter list (subscribed, not junk)
//  COMMENTER   — commented on a brand's Facebook / Instagram post / ad (SocialComment, src/lib/social-comments.ts) —
//                Roy, 23 Dec 2026: Marketing's, no sales owner. Not shown to SALES unless it's their lead.
export const CONTACT_TAGS = ['LEAD_FORM', 'INCOMPLETE_LEAD', 'LEAD', 'IMPORTED', 'LEAD_MAGNET', 'GUEST', 'SUBSCRIBER', 'COMMENTER'] as const
export type ContactTag = (typeof CONTACT_TAGS)[number]

export const isContactTag = (v: string): v is ContactTag => (CONTACT_TAGS as readonly string[]).includes(v)

export const CONTACT_TAG_LABEL: Record<ContactTag, string> = {
  LEAD_FORM: 'Lead Form',
  INCOMPLETE_LEAD: 'Incomplete Lead',
  LEAD: 'Lead',
  IMPORTED: 'Imported',
  LEAD_MAGNET: 'Lead Magnet',
  GUEST: 'Guest',
  SUBSCRIBER: 'Subscriber',
  COMMENTER: 'Commenter',
}

export const CONTACT_TAG_CLASS: Record<ContactTag, string> = {
  LEAD_FORM: 'bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300',
  INCOMPLETE_LEAD: 'bg-orange-100 text-orange-700 dark:bg-orange-950 dark:text-orange-300',
  LEAD: 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300',
  IMPORTED: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  LEAD_MAGNET: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
  GUEST: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  SUBSCRIBER: 'bg-teal-100 text-teal-700 dark:bg-teal-950 dark:text-teal-300',
  COMMENTER: 'bg-pink-100 text-pink-700 dark:bg-pink-950 dark:text-pink-300',
}

/** Which of LEAD_FORM / IMPORTED / LEAD a lead is — the TS twin of FORM_LEAD / IMPORTED_LEAD in src/lib/contacts-list.ts. */
export function leadContactTag(l: { entrySource: string | null; leadTag: string | null; freshsalesContactId: string | null; freshsalesDealId: string | null }): ContactTag {
  if (l.entrySource === 'WEBSITE_FORM' || l.entrySource === 'INSTANT_FORM' || l.leadTag === 'FORM_LEAD') return 'LEAD_FORM'
  if ((l.entrySource ?? 'OTHER') === 'OTHER' && (l.freshsalesContactId || l.freshsalesDealId)) return 'IMPORTED'
  return 'LEAD'
}
