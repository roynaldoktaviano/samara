// How a guest got in touch, per enquiry (Inquiry.source, or LEAD_MAGNET for a PDF request) — the split
// under the Enquiries number on Marketing › Meta Ads. Safe to import in client components.

export interface EnquiryChannels { form: number; leadMagnet: number; wa: number; ig: number; fb: number }

/** Website forms, Meta instant forms and the forms imported from Freshsales all count as 'form'. */
export function enquiryChannel(source: string): keyof EnquiryChannels {
  if (source === 'LEAD_MAGNET') return 'leadMagnet'
  if (source.startsWith('WHATSAPP')) return 'wa' // website button, Click-to-WhatsApp ad, direct chat
  if (source.startsWith('INSTAGRAM')) return 'ig'
  if (source.startsWith('MESSENGER') || source.startsWith('FACEBOOK')) return 'fb'
  return 'form'
}

export function countEnquiryChannels(list: { source: string }[]): EnquiryChannels {
  const n: EnquiryChannels = { form: 0, leadMagnet: 0, wa: 0, ig: 0, fb: 0 }
  for (const e of list) n[enquiryChannel(e.source)]++
  return n
}
