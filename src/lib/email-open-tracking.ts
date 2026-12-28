import { appBaseUrl } from '@/lib/lead-magnet-tracking'

// Read receipts for Chat › Email (Roy, 28 Dec 2026). Zoho SMTP can't say whether a guest read the
// email, so the sent HTML carries a 1×1 pixel pointing at /api/public/email-open/<messageId>; the
// guest's mail app loading it marks the EmailInboxMessage opened. Only the sent copy has the pixel
// — bodyHtml (what the ERP shows) never does, so reps reading their own thread don't count.
//
// Limits: mail apps that block images (Outlook default, "ask before showing images") never report
// an open; Apple Mail Privacy Protection loads images on delivery, so an "opened" there may be
// the phone, not the person. Cc/Bcc opens count too (one pixel per message).

export function emailOpenPixelUrl(messageId: string): string {
  return `${appBaseUrl()}/api/public/email-open/${messageId}`
}

export function emailOpenPixelHtml(messageId: string): string {
  return `<img src="${emailOpenPixelUrl(messageId)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;opacity:0" />`
}

// cuid — the only ids this route accepts
export const EMAIL_MESSAGE_ID_RE = /^c[a-z0-9]{20,32}$/
