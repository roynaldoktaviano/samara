import { NextRequest, NextResponse } from 'next/server'
import { centralDb } from '@/lib/central-db'
import { getTenantDb } from '@/lib/tenant-db'
import { db } from '@/lib/db'
import bcrypt from 'bcryptjs'
import { getClientIp } from '@/lib/client-ip'
import { isRateLimited, recordFailedAttempt, clearAttempts } from '@/lib/rate-limit'

// Simple in-memory rate limiter: max 10 attempts per IP per minute
const rateLimitMap = new Map<string, { count: number; resetAt: number }>()
const RATE_LIMIT = 10
const WINDOW_MS = 60_000

function checkRateLimit(ip: string): boolean {
  const now = Date.now()
  const entry = rateLimitMap.get(ip)
  if (!entry || entry.resetAt < now) {
    rateLimitMap.set(ip, { count: 1, resetAt: now + WINDOW_MS })
    return true
  }
  if (entry.count >= RATE_LIMIT) return false
  entry.count++
  return true
}

// POST { email, password } → returns list of tenants where password matches
export async function POST(req: NextRequest) {
  const ip = getClientIp(req) ?? 'unknown'
  if (!checkRateLimit(ip)) {
    return NextResponse.json({ error: 'Too many attempts. Please wait a minute.' }, { status: 429 })
  }

  const { email, password } = await req.json()
  if (!email || !password) return NextResponse.json({ tenants: [] })

  // This endpoint answers "is this password right?" for any account, super admins included, so
  // it also needs a per-account brake that rotating IPs can't reset: 8 misses / 15 min per email
  // (src/lib/rate-limit.ts). The attempt is counted up front and cleared only on a match.
  const accountKey = `check-tenants:${String(email).trim().toLowerCase()}`
  if (isRateLimited(accountKey)) {
    return NextResponse.json({ error: 'Too many failed attempts for this account. Please try again in 15 minutes.' }, { status: 429 })
  }
  recordFailedAttempt(accountKey)

  // Super admin check
  const centralUser = await centralDb.centralUser.findUnique({
    where: { email },
    select: { isSuperAdmin: true, password: true, isActive: true },
  }).catch(() => null)
  if (centralUser?.isSuperAdmin && centralUser.password) {
    if (!centralUser.isActive) return NextResponse.json({ tenants: [] })
    const valid = await bcrypt.compare(password, centralUser.password)
    if (valid) {
      clearAttempts(accountKey)
      return NextResponse.json({ tenants: [{ tenantId: null, tenantName: 'Super Admin', tenantSlug: 'super-admin', logoUrl: null }] })
    }
    return NextResponse.json({ tenants: [] })
  }

  // Deactivated central users can't log into any tenant
  if (centralUser && !centralUser.isActive) return NextResponse.json({ tenants: [] })

  // Find all tenants this email belongs to in central DB (active tenants only)
  const userTenants = await centralDb.userTenant.findMany({
    where: { user: { email }, tenant: { isActive: true } },
    include: { tenant: { select: { id: true, name: true, slug: true, logoUrl: true, databaseUrl: true } } },
  }).catch(() => [])

  // Verify password in each tenant's DB in parallel
  const results = await Promise.all(
    userTenants.map(async (ut) => {
      try {
        const tenantDb = getTenantDb(ut.tenant.databaseUrl)
        const user = await tenantDb.user.findUnique({ where: { email } })
        if (!user) return null
        const valid = await bcrypt.compare(password, user.password)
        if (!valid) return null
        return { tenantId: ut.tenant.id, tenantName: ut.tenant.name, tenantSlug: ut.tenant.slug, logoUrl: ut.tenant.logoUrl }
      } catch (e) { console.error('[check-tenants] error:', e); return null }
    })
  )

  const matched = results.filter(Boolean) as { tenantId: string; tenantName: string; tenantSlug: string; logoUrl: string | null }[]

  // Check Samara fallback DB for legacy users not yet registered in central
  const alreadyHasSamara = userTenants.some(ut => ut.tenant.slug === 'samara')
  if (!alreadyHasSamara) {
    try {
      const fallbackUser = await db.user.findUnique({ where: { email } })
      if (fallbackUser && await bcrypt.compare(password, fallbackUser.password)) {
        // Find Samara tenant in central DB
        const samaraTenant = await centralDb.tenant.findFirst({ where: { slug: 'samara' } }).catch(() => null)

        if (samaraTenant && !samaraTenant.isActive) {
          // Tenant deactivated — do not offer it as a login option
        } else if (samaraTenant) {
          // Lazy migration: register this user into central DB so future logins use tenantId
          const cu = await centralDb.centralUser.upsert({
            where: { email },
            update: { name: fallbackUser.name ?? undefined },
            create: { email, name: fallbackUser.name ?? undefined, isSuperAdmin: false },
          }).catch(() => null)
          if (cu) {
            await centralDb.userTenant.upsert({
              where: { userId_tenantId: { userId: cu.id, tenantId: samaraTenant.id } },
              update: {},
              create: { userId: cu.id, tenantId: samaraTenant.id },
            }).catch(() => {})
          }
          matched.push({ tenantId: samaraTenant.id, tenantName: samaraTenant.name, tenantSlug: 'samara', logoUrl: samaraTenant.logoUrl })
        } else {
          // Samara tenant not in central DB yet — use empty string, auth.ts will use fallback
          matched.push({ tenantId: '', tenantName: 'Samara Liveaboard', tenantSlug: 'samara', logoUrl: null })
        }
      }
    } catch { /* ignore */ }
  }

  if (matched.length > 0) clearAttempts(accountKey)
  return NextResponse.json({ tenants: matched })
}
