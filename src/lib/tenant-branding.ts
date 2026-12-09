import { SAMARA_LOGO, SAMARA_LOGO_WHITE } from '@/lib/brand'

export type TenantBranding = {
  logoUrl: string
  // Variant for dark backgrounds (dark-mode sidebar, login transition overlay).
  logoOnDark?: string
  name: string
  bgColor: string
  sidebarBg?: string
  primaryColor?: string
  primaryHover?: string
  showName?: boolean
}

// Static color/theme config per tenant slug.
// logoUrl and name here are fallbacks only — runtime always prefers session.tenantLogoUrl.
// To add a new tenant's custom theme, add an entry here and redeploy.
const TENANT_MAP: Record<string, TenantBranding> = {
  samara: {
    logoUrl:    SAMARA_LOGO,
    logoOnDark: SAMARA_LOGO_WHITE,
    name:     'Samara Liveaboard',
    bgColor:  '#0c2e3a',
    showName: true,
  },
  siloina: {
    logoUrl:      'https://siloina.com/wp-content/uploads/2024/09/Siloina-Logo.png',
    name:         'Siloina Surf Charter',
    bgColor:      '#1a3050',
    sidebarBg:    '#8a9c7e',
    primaryColor: '#5F6957',
    primaryHover: '#4e5847',
    showName:     true,
  },
}

const DEFAULT: TenantBranding = {
  logoUrl:    SAMARA_LOGO,
  logoOnDark: SAMARA_LOGO_WHITE,
  name:     'Samara Liveaboard',
  bgColor:  '#0c2e3a',
  showName: true,
}

export function getTenantBranding(slug?: string | null, overrides?: { logoUrl?: string | null; name?: string }): TenantBranding {
  const base = (slug && TENANT_MAP[slug]) ? TENANT_MAP[slug] : DEFAULT
  return {
    ...base,
    ...(overrides?.logoUrl && overrides.logoUrl !== base.logoUrl ? { logoUrl: overrides.logoUrl, logoOnDark: undefined } : {}),
    ...(overrides?.name    ? { name:    overrides.name    } : {}),
  }
}
