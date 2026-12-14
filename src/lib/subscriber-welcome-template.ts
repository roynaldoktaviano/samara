// Subscriber welcome email: {{variables}} + the default design (same look as the lead-magnet email,
// src/lib/lead-magnet-template.ts, whose {{variable}} renderer it reuses). Kept free of server-only
// imports — the Marketing › Subscriber Template editor renders its preview with it.

export const SUBSCRIBER_WELCOME_VARIABLES: { key: string; label: string }[] = [
  { key: 'guest_name', label: 'Subscriber name (first name, else full name, else "there")' },
  { key: 'guest_full_name', label: 'Subscriber full name' },
  { key: 'hero_image', label: 'Hero image URL' },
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
  { key: 'unsubscribe_url', label: 'Unsubscribe link (added to the footer automatically if missing)' },
]

/** Sample values for the editor preview. */
export function sampleSubscriberWelcomeVars(brandName: string): Record<string, string> {
  return {
    guest_name: 'Sarah', guest_full_name: 'Sarah Johnson',
    hero_image: 'https://placehold.co/1200x700/13263D/B08D57?text=Hero+Image', sender_name: `The ${brandName} Team`, sender_title: '',
    reply_email: 'inquiry@reply.example.com',
    sender_email: 'info@example.com', sender_phone: '+62 812 0000 0000', sender_whatsapp: '6281200000000',
    brand_name: brandName, brand_name_caps: brandName.toUpperCase(), brand_website: 'https://example.com', brand_instagram: 'https://instagram.com/',
    brand_whatsapp: 'https://wa.me/', company_address: 'Bali, Indonesia', unsubscribe_url: 'https://example.com/unsubscribe',
  }
}

/** Unsubscribe footer appended to a design that has no {{unsubscribe_url}} of its own. */
export function unsubscribeFooterHtml(url: string): string {
  const safe = url.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  const footer = `<div style="text-align:center;padding:18px 12px 28px;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:16px;color:#8A8A8A;">You are receiving this email because you subscribed on our website. <a href="${safe}" style="color:#8A8A8A;text-decoration:underline;">Unsubscribe</a></div>`
  return footer
}

export const DEFAULT_SUBSCRIBER_WELCOME_SUBJECT = 'Welcome aboard, {{guest_name}} — {{brand_name}}'

export const DEFAULT_SUBSCRIBER_WELCOME_HTML = `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="x-apple-disable-message-reformatting">
<title>Welcome Aboard</title>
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
  }
</style>
</head>
<body style="margin:0; padding:0; background:#ECE7DE;">

<!-- Preheader (hidden preview text) -->
<div style="display:none; max-height:0; overflow:hidden; mso-hide:all; font-size:1px; color:#ECE7DE; line-height:1px;">
  Thank you for joining us — voyages, new itineraries and private offers, straight to your inbox.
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

    <!-- Hero image -->
    <tr>
      <td style="background:#0B1A2C;">
        <img src="{{hero_image}}" width="600" alt="{{brand_name}}" style="width:100%; max-width:600px; height:auto;">
      </td>
    </tr>

    <!-- Hero text -->
    <tr>
      <td class="px" align="center" style="background:#0B1A2C; padding:46px 60px 54px;">
        <div class="sans" style="font-family:'Montserrat', Arial, sans-serif; font-size:10px; letter-spacing:4px; color:#B08D57; text-transform:uppercase;">Thank You For Joining Us</div>
        <div class="serif hero-title" style="font-family:'Cormorant Garamond', Georgia, serif; font-size:46px; line-height:52px; color:#F4EFE6; font-weight:300; padding-top:16px;">
          Welcome<br><em style="font-style:italic; color:#D9C29A;">Aboard</em>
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
          Thank you for subscribing to {{brand_name}}. From now on you will be among the first to hear about new voyages, seasonal itineraries and the private offers we share only with our guests.
        </p>
        <p class="sans" style="margin:0; font-family:'Montserrat', Arial, sans-serif; font-size:13px; line-height:24px; color:#4A4A4A; font-weight:300;">
          Already dreaming of a journey? Simply reply to this email or message us on WhatsApp — our team will gladly shape it around you.
        </p>
      </td>
    </tr>

    <!-- CTA button -->
    <tr>
      <td align="center" style="padding:34px 40px 30px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0">
          <tr>
            <td align="center" style="background:#0B1A2C;">
              <a class="btn sans" href="{{brand_website}}" target="_blank"
                 style="display:inline-block; padding:17px 46px; font-family:'Montserrat', Arial, sans-serif; font-size:11px; letter-spacing:4px; text-transform:uppercase; color:#F4EFE6; text-decoration:none; border:1px solid #0B1A2C;">
                Explore Our Voyages
              </a>
            </td>
          </tr>
        </table>
      </td>
    </tr>

    <!-- Signature -->
    <tr>
      <td class="px" style="padding:30px 64px 50px;">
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
          You are receiving this email because you subscribed on our website.<br>
          <a href="{{unsubscribe_url}}" style="color:#8A8A8A; text-decoration:underline;">Unsubscribe</a>
        </div>
      </td>
    </tr>

  </table>

</td></tr>
</table>
</body>
</html>
`
