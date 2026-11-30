// WhatsApp Business profile limits/options (Cloud API whatsapp_business_profile), shared by
// Chat › WhatsApp Profile (src/components/whatsapp/WhatsappProfileSettings.tsx) and its API.

export const WA_PROFILE_LIMITS = { about: 139, address: 256, description: 512, email: 128, website: 256 } as const

export const WA_PROFILE_VERTICALS: { value: string; label: string }[] = [
  { value: 'TRAVEL', label: 'Travel & Transportation' },
  { value: 'HOTEL', label: 'Hotel & Lodging' },
  { value: 'EVENT_PLAN', label: 'Event Planning & Service' },
  { value: 'ENTERTAIN', label: 'Entertainment' },
  { value: 'RESTAURANT', label: 'Restaurant' },
  { value: 'PROF_SERVICES', label: 'Professional Services' },
  { value: 'RETAIL', label: 'Shopping & Retail' },
  { value: 'OTHER', label: 'Other' },
]
