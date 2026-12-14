// Lead-magnet auto email: {{variables}} + the default design (Roy's "luxury PDF" template, 9 Dec 2026).
// Kept free of server-only imports — the Marketing › Lead Magnet editor renders its preview with it.

export const LEAD_MAGNET_VARIABLES: { key: string; label: string }[] = [
  { key: 'guest_name', label: 'Guest name (first name, else full name)' },
  { key: 'guest_full_name', label: 'Guest full name' },
  { key: 'destination', label: 'Destination name' },
  { key: 'pdf_title', label: 'PDF title' },
  { key: 'pdf_size', label: 'PDF size, e.g. 2.4 MB' },
  { key: 'pdf_pages', label: 'PDF pages, e.g. 12 pages' },
  { key: 'pdf_link', label: 'PDF link (View Document button)' },
  { key: 'hero_image', label: 'Hero image URL (destination, else brand)' },
  { key: 'sender_name', label: 'Brand sender name (e.g. The Otium Team)' },
  { key: 'sender_title', label: 'Brand sender title' },
  { key: 'sender_email', label: 'Brand sender email (else its Reply-To)' },
  { key: 'reply_email', label: 'Reply address that lands in Chat › Email — use it in every mailto: link' },
  { key: 'sender_phone', label: 'Brand sender phone as typed' },
  { key: 'sender_whatsapp', label: 'Brand sender phone, digits only (for wa.me/…)' },
  { key: 'brand_name', label: 'Brand name, e.g. Otium' },
  { key: 'brand_name_caps', label: 'Brand name in capitals, e.g. OTIUM' },
  { key: 'brand_website', label: 'Brand website URL' },
  { key: 'brand_instagram', label: 'Brand Instagram URL' },
  { key: 'brand_whatsapp', label: 'Brand WhatsApp URL' },
  { key: 'company_address', label: 'Company address' },
]

export type LeadMagnetVars = Record<string, string>

// The spellings of the original design file still work when it is pasted in as-is.
const ALIASES: Record<string, string> = {
  'guest name': 'guest_name', 'charter proposal 2026': 'pdf_title', '2.4 mb': 'pdf_size', '12 pages': 'pdf_pages',
  'pdf_link': 'pdf_link', 'sender name': 'sender_name', 'charter manager': 'sender_title', 'email': 'sender_email',
  'email@domain.com': 'sender_email', 'phone': 'sender_whatsapp', '+62 000 0000 0000': 'sender_phone',
  'website': 'brand_website', 'instagram': 'brand_instagram', 'whatsapp': 'brand_whatsapp', 'company address': 'company_address',
}

function keyOf(raw: string): string {
  const k = raw.trim().toLowerCase()
  return ALIASES[k] ?? k.replace(/\s+/g, '_')
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/** Fills {{variables}} (HTML-escaped). Unknown ones are left visible so a typo shows in the preview. */
export function renderLeadMagnetHtml(html: string, vars: LeadMagnetVars): string {
  const out = html.replace(/\{\{\s*([^{}]{1,60}?)\s*\}\}/g, (m, raw: string) => {
    const k = keyOf(raw)
    return k in vars ? escapeHtml(vars[k] ?? '') : m
  })
  // No hero image anywhere → drop the empty <img> instead of showing a broken picture.
  return out.replace(/<img\b[^>]*\bsrc=(""|'')[^>]*>/gi, '')
}

/** Subject line: same variables, plain text. */
export function renderLeadMagnetSubject(subject: string, vars: LeadMagnetVars): string {
  return subject.replace(/\{\{\s*([^{}]{1,60}?)\s*\}\}/g, (m, raw: string) => {
    const k = keyOf(raw)
    return k in vars ? (vars[k] ?? '') : m
  }).replace(/\s+/g, ' ').trim()
}

export function formatPdfSize(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function formatPdfPages(pages: number | null | undefined): string {
  return pages && pages > 0 ? `${pages} page${pages === 1 ? '' : 's'}` : ''
}

/** Sample values for the editor preview. */
export function sampleLeadMagnetVars(brandName: string): LeadMagnetVars {
  return {
    guest_name: 'Sarah', guest_full_name: 'Sarah Johnson', destination: 'Komodo',
    pdf_title: 'Komodo Charter Proposal 2026', pdf_size: '2.4 MB', pdf_pages: '12 pages', pdf_link: 'https://example.com/proposal.pdf',
    hero_image: 'https://placehold.co/1200x700/13263D/B08D57?text=Hero+Image', sender_name: `The ${brandName} Team`, sender_title: 'Charter Team',
    reply_email: 'inquiry@reply.example.com',
    sender_email: 'charter@example.com', sender_phone: '+62 812 0000 0000', sender_whatsapp: '6281200000000',
    brand_name: brandName, brand_name_caps: brandName.toUpperCase(), brand_website: 'https://example.com', brand_instagram: 'https://instagram.com/',
    brand_whatsapp: 'https://wa.me/', company_address: 'Bali, Indonesia',
  }
}

// From address per brand when the brand's Sender box is left empty (Roy, 9 Dec 2026). The domain
// must be verified in Resend for the email to go out.
export const DEFAULT_LEAD_MAGNET_SENDER: Partial<Record<string, string>> = {
  SAMARA: 'info@samarayachting.com',
  MISCHIEF: 'info@mischief.com',
  OTIUM: 'info@otiumyacht.com',
}

export const DEFAULT_LEAD_MAGNET_SUBJECT = 'Your {{destination}} charter proposal from {{brand_name}}'

export const DEFAULT_LEAD_MAGNET_HTML = `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="x-apple-disable-message-reformatting">
<title>Your Private Charter Proposal</title>
<!--[if mso]><style>* { font-family: Georgia, serif !important; }</style><![endif]-->
<style>
  @import url('https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,500;1,300;1,400&family=Montserrat:wght@300;400;500&display=swap');
  body, table, td, a { -webkit-text-size-adjust:100%; -ms-text-size-adjust:100%; }
  table, td { mso-table-lspace:0pt; mso-table-rspace:0pt; border-collapse:collapse; }
  img { border:0; outline:none; text-decoration:none; display:block; }
  body { margin:0 !important; padding:0 !important; width:100% !important; background:#ECE7DE; }
  a { color:#B08D57; }
  .serif { font-family:'Cormorant Garamond', Georgia, 'Times New Roman', serif; }
  .sans  { font-family:'Montserrat', 'Helvetica Neue', Arial, sans-serif; }
  .btn:hover { background:#B08D57 !important; color:#0B1A2C !important; }
  @media screen and (max-width:620px) {
    .container { width:100% !important; }
    .px { padding-left:28px !important; padding-right:28px !important; }
    .hero-title { font-size:38px !important; line-height:44px !important; }
    .stack { display:block !important; width:100% !important; text-align:center !important; }
    .stack-pad { padding:0 0 18px 0 !important; }
  }
</style>
</head>
<body style="margin:0; padding:0; background:#ECE7DE;">

<!-- Preheader (hidden preview text) -->
<div style="display:none; max-height:0; overflow:hidden; mso-hide:all; font-size:1px; color:#ECE7DE; line-height:1px;">
  Your private charter proposal is attached — a curated voyage prepared exclusively for you.
</div>

<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ECE7DE;">
<tr><td align="center" style="padding:40px 12px;">

  <table role="presentation" class="container" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px; max-width:600px; background:#FBF8F3;">

    <!-- Header / logo -->
    <tr>
      <td align="center" style="background:#0B1A2C; padding:38px 40px 34px;">
        <!-- Replace this text with your logo: <img src="https://yourdomain.com/logo-white.png" width="140" alt="{{brand_name_caps}}"> -->
        <div class="serif" style="font-family:'Cormorant Garamond', Georgia, serif; font-size:30px; letter-spacing:12px; color:#F4EFE6; font-weight:400; padding-left:12px;">{{brand_name_caps}}</div>
        <div class="sans" style="font-family:'Montserrat', Arial, sans-serif; font-size:9px; letter-spacing:5px; color:#B08D57; text-transform:uppercase; padding-top:8px; padding-left:5px;">Private Yacht Charter</div>
      </td>
    </tr>

    <!-- Hero image (destination hero, else the brand's) -->
    <tr>
      <td style="background:#0B1A2C;">
        <img src="{{hero_image}}" width="600" alt="{{destination}}" style="width:100%; max-width:600px; height:auto;">
      </td>
    </tr>

    <!-- Hero text -->
    <tr>
      <td class="px" align="center" style="background:#0B1A2C; padding:46px 60px 54px;">
        <div class="sans" style="font-family:'Montserrat', Arial, sans-serif; font-size:10px; letter-spacing:4px; color:#B08D57; text-transform:uppercase;">Prepared Exclusively For You</div>
        <div class="serif hero-title" style="font-family:'Cormorant Garamond', Georgia, serif; font-size:46px; line-height:52px; color:#F4EFE6; font-weight:300; padding-top:16px;">
          Your Voyage,<br><em style="font-style:italic; color:#D9C29A;">Curated</em>
        </div>
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin-top:26px;">
          <tr><td width="60" height="1" style="background:#B08D57; font-size:0; line-height:0;">&nbsp;</td></tr>
        </table>
      </td>
    </tr>

    <!-- Body copy -->
    <tr>
      <td class="px" style="padding:56px 64px 18px;">
        <p class="serif" style="margin:0 0 22px; font-family:'Cormorant Garamond', Georgia, serif; font-size:22px; line-height:30px; color:#0B1A2C; font-style:italic;">
          Dear {{guest_name}},
        </p>
        <p class="sans" style="margin:0 0 18px; font-family:'Montserrat', Arial, sans-serif; font-size:13px; line-height:24px; color:#4A4A4A; font-weight:300;">
          Thank you for your interest in sailing with us. It is our pleasure to share the document you requested — a considered overview of your journey, from secluded anchorages to the details that make every day aboard unhurried.
        </p>
        <p class="sans" style="margin:0; font-family:'Montserrat', Arial, sans-serif; font-size:13px; line-height:24px; color:#4A4A4A; font-weight:300;">
          Please find it attached below. Should you wish to adjust any part of the itinerary, our team is at your disposal.
        </p>
      </td>
    </tr>

    <!-- PDF attachment card -->
    <tr>
      <td class="px" style="padding:30px 64px 10px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #D9C9AE; background:#FFFFFF;">
          <tr>
            <td style="padding:26px 28px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td class="stack stack-pad" width="64" valign="middle" style="padding-right:20px;">
                    <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center">
                      <tr>
                        <td width="52" height="64" align="center" valign="middle" style="background:#0B1A2C; border-bottom:3px solid #B08D57;">
                          <span class="sans" style="font-family:'Montserrat', Arial, sans-serif; font-size:11px; letter-spacing:2px; color:#F4EFE6; font-weight:500;">PDF</span>
                        </td>
                      </tr>
                    </table>
                  </td>
                  <td class="stack stack-pad" valign="middle">
                    <div class="sans" style="font-family:'Montserrat', Arial, sans-serif; font-size:9px; letter-spacing:3px; color:#B08D57; text-transform:uppercase;">Attached Document</div>
                    <div class="serif" style="font-family:'Cormorant Garamond', Georgia, serif; font-size:22px; line-height:28px; color:#0B1A2C; padding-top:4px;">{{pdf_title}}</div>
                    <div class="sans" style="font-family:'Montserrat', Arial, sans-serif; font-size:11px; color:#8A8A8A; padding-top:4px; font-weight:300;">PDF &nbsp;·&nbsp; {{pdf_size}} &nbsp;·&nbsp; {{pdf_pages}}</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>

    <!-- CTA button -->
    <tr>
      <td align="center" style="padding:34px 40px 56px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0">
          <tr>
            <td align="center" style="background:#0B1A2C;">
              <a class="btn sans" href="{{pdf_link}}" target="_blank"
                 style="display:inline-block; padding:17px 46px; font-family:'Montserrat', Arial, sans-serif; font-size:11px; letter-spacing:4px; text-transform:uppercase; color:#F4EFE6; text-decoration:none; border:1px solid #0B1A2C;">
                View Document
              </a>
            </td>
          </tr>
        </table>
        <div class="sans" style="font-family:'Montserrat', Arial, sans-serif; font-size:10px; color:#9A9A9A; padding-top:14px; letter-spacing:1px; font-weight:300;">
          Or download the attachment included with this email
        </div>
      </td>
    </tr>

    <!-- Signature -->
    <tr>
      <td class="px" style="padding:52px 64px 50px;">
        <p class="sans" style="margin:0 0 20px; font-family:'Montserrat', Arial, sans-serif; font-size:13px; line-height:24px; color:#4A4A4A; font-weight:300;">
          We look forward to welcoming you aboard.
        </p>
        <div class="serif" style="font-family:'Cormorant Garamond', Georgia, serif; font-size:26px; color:#0B1A2C; font-style:italic; font-weight:300;">{{sender_name}}</div>
        <div class="sans" style="font-family:'Montserrat', Arial, sans-serif; font-size:9px; letter-spacing:3px; color:#B08D57; text-transform:uppercase; padding-top:6px;">{{sender_title}}</div>
        <div class="sans" style="font-family:'Montserrat', Arial, sans-serif; font-size:11px; line-height:20px; color:#6A6A6A; padding-top:14px; font-weight:300;">
          <a href="mailto:{{reply_email}}" style="color:#4A4A4A; text-decoration:none;">{{sender_email}}</a><br>
          <a href="https://wa.me/{{sender_whatsapp}}" style="color:#4A4A4A; text-decoration:none;">{{sender_phone}}</a>
        </div>
      </td>
    </tr>

    <!-- Footer -->
    <tr>
      <td align="center" style="background:#000000; padding:44px 40px 40px;">
        <div class="serif" style="font-family:'Cormorant Garamond', Georgia, serif; font-size:20px; letter-spacing:9px; color:#F4EFE6; padding-left:9px;">{{brand_name_caps}}</div>
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:18px auto;">
          <tr><td width="40" height="1" style="background:#B08D57; font-size:0; line-height:0;">&nbsp;</td></tr>
        </table>
        <div class="sans" style="font-family:'Montserrat', Arial, sans-serif; font-size:10px; letter-spacing:3px; text-transform:uppercase;">
          <a href="{{brand_website}}" style="color:#D9C29A; text-decoration:none;">Website</a>
          <span style="color:#444444;">&nbsp;&nbsp;·&nbsp;&nbsp;</span>
          <a href="{{brand_instagram}}" style="color:#D9C29A; text-decoration:none;">Instagram</a>
          <span style="color:#444444;">&nbsp;&nbsp;·&nbsp;&nbsp;</span>
          <a href="{{brand_whatsapp}}" style="color:#D9C29A; text-decoration:none;">WhatsApp</a>
        </div>
        <div class="sans" style="font-family:'Montserrat', Arial, sans-serif; font-size:10px; line-height:18px; color:#8A8A8A; padding-top:22px; font-weight:300;">
          {{company_address}}<br>
          This document is confidential and intended solely for the named recipient.
        </div>
      </td>
    </tr>

  </table>

</td></tr>
</table>
</body>
</html>
`
