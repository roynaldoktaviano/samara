'use client'

import { useEffect } from 'react'
import { useSession } from 'next-auth/react'
import { tenantBrands, type WhatsappBrand } from '@/lib/whatsapp-brands'

/** The brands the signed-in tenant sells (Samara tenant: Samara / Mischief / Otium; Siloina tenant: Siloina). Stable reference. */
export function useTenantBrands(): readonly WhatsappBrand[] {
  const { data: session } = useSession()
  return tenantBrands((session?.user as { tenantSlug?: string } | undefined)?.tenantSlug)
}

/** Moves a brand picker that starts on another tenant's brand (e.g. the 'SAMARA' default) onto this tenant's first brand. */
export function useKeepBrandInTenant(brands: readonly WhatsappBrand[], brand: WhatsappBrand | 'all', setBrand: (b: WhatsappBrand) => void) {
  useEffect(() => {
    if (brand !== 'all' && !brands.includes(brand)) setBrand(brands[0])
  }, [brands, brand, setBrand])
}
