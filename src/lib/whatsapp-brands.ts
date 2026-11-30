import type { TenantSecretKey } from '@/lib/tenant-secrets-definitions'

// Sales brands — each with its own WhatsApp Business number / Facebook Page / Instagram /
// Google Ads account, configured in Super Admin > tenant secrets (see TENANT_SECRET_DEFINITIONS).
// Fixed set, not admin-configurable, same as the yacht names this mirrors (Samara I/II,
// Mischief, Otium — Samara tenant; Siloina I/II — Siloina tenant, 30 Nov 2026).
// Server loops can walk every brand (each skips brands with no secrets); screens should list
// only the current tenant's brands — tenantBrands().
export const WHATSAPP_BRANDS = ['SAMARA', 'MISCHIEF', 'OTIUM', 'SILOINA'] as const
export type WhatsappBrand = typeof WHATSAPP_BRANDS[number]

export const WHATSAPP_BRAND_LABELS: Record<WhatsappBrand, string> = {
  SAMARA: 'Samara',
  MISCHIEF: 'Mischief',
  OTIUM: 'Otium',
  SILOINA: 'Siloina',
}

// Brands sold by each tenant (by tenant slug). Tenants not listed sell the Samara group.
const TENANT_BRANDS: Record<string, readonly WhatsappBrand[]> = {
  siloina: ['SILOINA'],
}
const DEFAULT_TENANT_BRANDS: readonly WhatsappBrand[] = ['SAMARA', 'MISCHIEF', 'OTIUM']

/** The brands a tenant sells — what brand tabs / selects show. */
export function tenantBrands(tenantSlug: string | null | undefined): readonly WhatsappBrand[] {
  return (tenantSlug && TENANT_BRANDS[tenantSlug]) || DEFAULT_TENANT_BRANDS
}

/** `brand` if the tenant sells it, else the tenant's main brand — a Siloina-tenant enquiry is always Siloina. */
export function clampTenantBrand(tenantSlug: string | null | undefined, brand: WhatsappBrand): WhatsappBrand {
  const brands = tenantBrands(tenantSlug)
  return brands.includes(brand) ? brand : brands[0]
}

/** A tenant's main brand — the fallback when an enquiry's brand can't be told (no site / trip type). */
export function tenantDefaultBrand(tenantSlug: string | null | undefined): WhatsappBrand {
  return tenantBrands(tenantSlug)[0]
}

export const WHATSAPP_GRAPH_VERSION = 'v21.0'

export const WHATSAPP_BRAND_SECRET_KEYS: Record<WhatsappBrand, { phoneNumberId: TenantSecretKey; apiToken: TenantSecretKey; wabaId: TenantSecretKey }> = {
  SAMARA:   { phoneNumberId: 'whatsappSamaraPhoneNumberId',   apiToken: 'whatsappSamaraApiToken',   wabaId: 'whatsappSamaraWabaId' },
  MISCHIEF: { phoneNumberId: 'whatsappMischiefPhoneNumberId', apiToken: 'whatsappMischiefApiToken', wabaId: 'whatsappMischiefWabaId' },
  OTIUM:    { phoneNumberId: 'whatsappOtiumPhoneNumberId',    apiToken: 'whatsappOtiumApiToken',    wabaId: 'whatsappOtiumWabaId' },
  SILOINA:  { phoneNumberId: 'whatsappSiloinaPhoneNumberId',  apiToken: 'whatsappSiloinaApiToken',  wabaId: 'whatsappSiloinaWabaId' },
}

// Extra numbers whose inbound messages still file under this brand but that the ERP never
// sends from (e.g. Samara's old number after moving to a new one) — comma-separated phone
// number IDs. Replies always go out from the brand's main phoneNumberId.
export const WHATSAPP_BRAND_RECEIVE_ONLY_KEYS: Partial<Record<WhatsappBrand, TenantSecretKey>> = {
  SAMARA: 'whatsappSamaraReceiveOnlyPhoneNumberIds',
}

// Only for a number that lives in its own Meta App (separate verify token / app secret) —
// brands not listed use the shared whatsappWebhookSecret / whatsappAppSecret.
export const WHATSAPP_BRAND_WEBHOOK_SECRET_KEYS: Partial<Record<WhatsappBrand, { webhookSecret: TenantSecretKey; appSecret: TenantSecretKey }>> = {
  MISCHIEF: { webhookSecret: 'whatsappMischiefWebhookSecret', appSecret: 'whatsappMischiefAppSecret' },
  OTIUM: { webhookSecret: 'whatsappOtiumWebhookSecret', appSecret: 'whatsappOtiumAppSecret' },
}
