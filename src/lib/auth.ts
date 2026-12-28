import { NextAuthOptions } from 'next-auth'
import CredentialsProvider from 'next-auth/providers/credentials'
import bcrypt from 'bcryptjs'
import { db } from '@/lib/db'
import { centralDb } from '@/lib/central-db'
import { getTenantDb } from '@/lib/tenant-db'
import { resolveTenantDbUrl } from '@/lib/tenant-db-url'
import { logActivity } from '@/lib/activity'
import { activeSuperAdmin, consumeSuperAdminTicket, ensureTenantSuperAdminUser } from '@/lib/super-admin-enter'
import { logSuperAdmin } from '@/lib/super-admin-log'
import { effectiveSessionRole } from '@/lib/role-utils'

// In-memory rate limiter for authorize(): max 10 attempts per email per 2 minutes
const authRateMap = new Map<string, { count: number; resetAt: number }>()
function checkAuthRateLimit(email: string): boolean {
  const now = Date.now()
  const key = email.toLowerCase()
  const entry = authRateMap.get(key)
  if (!entry || entry.resetAt < now) {
    authRateMap.set(key, { count: 1, resetAt: now + 120_000 })
    return true
  }
  if (entry.count >= 10) return false
  entry.count++
  return true
}

export const authOptions: NextAuthOptions = {
  providers: [
    CredentialsProvider({
      name: 'credentials',
      credentials: {
        email:    { label: 'Email',     type: 'email' },
        password: { label: 'Password',  type: 'password' },
        tenantId: { label: 'Tenant ID', type: 'text' },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) return null
        if (!checkAuthRateLimit(credentials.email)) {
          console.warn('[auth] rate limit hit for:', credentials.email)
          return null
        }

        // ── 1. Check super admin in central DB ──────────────────────────────
        const centralUser = await centralDb.centralUser.findUnique({
          where: { email: credentials.email },
        }).catch(() => null)

        if (centralUser?.isSuperAdmin && centralUser.password) {
          if (!centralUser.isActive) { console.error('[auth] super admin account deactivated:', credentials.email); return null }
          const valid = await bcrypt.compare(credentials.password, centralUser.password)
          if (!valid) return null
          return {
            id: centralUser.id,
            email: centralUser.email,
            name: centralUser.name ?? 'Super Admin',
            role: 'SUPER_ADMIN',
            isSuperAdmin: true,
          }
        }

        // ── 2. Look up tenant — use tenantId if provided (multi-tenant picker), else findFirst ──
        const tenantWhere = credentials.tenantId
          ? { tenantId: credentials.tenantId, user: { email: credentials.email } }
          : { user: { email: credentials.email } }

        const userTenant = await centralDb.userTenant.findFirst({
          where: tenantWhere,
          include: { tenant: { select: { id: true, slug: true, databaseUrl: true, logoUrl: true, features: true, isActive: true } }, user: true },
        }).catch((e) => { console.error('[auth] userTenant lookup error:', e.message ?? e); return null })

        console.log('[auth] email:', credentials.email, '| userTenant found:', !!userTenant, '| tenant slug:', userTenant?.tenant?.slug)

        if (userTenant) {
          if (!userTenant.tenant.isActive) { console.error('[auth] tenant deactivated:', userTenant.tenant.slug); return null }
          if (!userTenant.user.isActive) { console.error('[auth] central user deactivated:', credentials.email); return null }
          // Verify against tenant DB
          const tenantDb = getTenantDb(userTenant.tenant.databaseUrl)
          const tenantUser = await tenantDb.user.findUnique({
            where: { email: credentials.email },
          }).catch((e) => { console.error('[auth] tenant DB lookup error:', e.message ?? e); return null })
          if (!tenantUser) { console.error('[auth] user not found in tenant DB for:', credentials.email); return null }
          const valid = await bcrypt.compare(credentials.password, tenantUser.password)
          if (!valid) { console.error('[auth] wrong password for:', credentials.email); return null }
          return {
            id: tenantUser.id,
            email: tenantUser.email,
            name: tenantUser.name ?? null,
            role: tenantUser.role,
            tenantId: userTenant.tenant.id,
            tenantSlug: userTenant.tenant.slug,
            tenantLogoUrl: userTenant.tenant.logoUrl ?? undefined,
            tenantFeatures: (userTenant.tenant.features ?? {}) as Record<string, boolean>,
          }
        }

        // ── 3. Fallback: samara neondb (existing users not yet in central) ──
        console.log('[auth] FALLBACK to samara for:', credentials.email)
        const user = await db.user.findUnique({
          where: { email: credentials.email },
        }).catch(() => null)
        if (!user) return null
        const isValid = await bcrypt.compare(credentials.password, user.password)
        if (!isValid) return null

        // Resolve Samara tenant from central DB to get proper tenantId + databaseUrl
        const samaraTenant = await centralDb.tenant.findUnique({
          where: { slug: 'samara' },
          select: { id: true, slug: true, databaseUrl: true, logoUrl: true, features: true, isActive: true },
        }).catch(() => null)

        if (samaraTenant && !samaraTenant.isActive) { console.error('[auth] samara tenant deactivated'); return null }

        // Lazy migration: register user into central DB so future logins use tenantId
        if (samaraTenant) {
          void (async () => {
            try {
              const cu = await centralDb.centralUser.upsert({
                where: { email: credentials.email },
                update: { name: user.name ?? undefined },
                create: { email: credentials.email, name: user.name ?? undefined, isSuperAdmin: false },
              })
              await centralDb.userTenant.upsert({
                where: { userId_tenantId: { userId: cu.id, tenantId: samaraTenant.id } },
                update: {},
                create: { userId: cu.id, tenantId: samaraTenant.id },
              })
            } catch (e) {
              console.error('[auth] lazy migration failed for', credentials.email, (e as Error).message)
            }
          })()
        }

        return {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          tenantId: samaraTenant?.id,
          tenantSlug: 'samara',
          tenantLogoUrl: samaraTenant?.logoUrl ?? undefined,
          tenantFeatures: (samaraTenant?.features ?? {}) as Record<string, boolean>,
        }
      },
    }),
    // Super Admin dashboard → "Open ERP" / ERP → "Back to Super Admin". No password, just a
    // single-use 60-second ticket the server signed for the logged-in super admin
    // (src/lib/super-admin-enter.ts).
    CredentialsProvider({
      id: 'super-admin-ticket',
      name: 'super-admin-ticket',
      credentials: { ticket: { label: 'Ticket', type: 'text' } },
      async authorize(credentials) {
        const ticket = consumeSuperAdminTicket(credentials?.ticket)
        if (!ticket) return null
        const superAdmin = await activeSuperAdmin(ticket.superAdminId).catch(() => null)
        if (!superAdmin) return null

        if (ticket.mode === 'return') {
          return { id: superAdmin.id, email: superAdmin.email, name: superAdmin.name ?? 'Super Admin', role: 'SUPER_ADMIN', isSuperAdmin: true }
        }

        const tenant = await centralDb.tenant.findUnique({
          where: { id: ticket.tenantId },
          select: { id: true, slug: true, logoUrl: true, features: true, isActive: true },
        }).catch(() => null)
        if (!tenant?.isActive) return null
        let tenantUser
        try {
          tenantUser = await ensureTenantSuperAdminUser(await resolveTenantDbUrl(tenant.id), superAdmin)
        } catch (e) {
          console.error('[auth] super admin enter failed:', (e as Error).message)
          return null
        }
        logSuperAdmin({ adminEmail: superAdmin.email, action: 'ENTER_ERP', targetType: 'tenant', targetId: tenant.id, detail: `Opened ${tenant.slug} ERP as SUPER_ADMIN` })
        return {
          id: tenantUser.id,
          email: tenantUser.email,
          name: tenantUser.name ?? null,
          role: tenantUser.role,
          tenantId: tenant.id,
          tenantSlug: tenant.slug,
          tenantLogoUrl: tenant.logoUrl ?? undefined,
          tenantFeatures: (tenant.features ?? {}) as Record<string, boolean>,
          enteredBySuperAdminId: superAdmin.id,
        }
      },
    }),
  ],
  callbacks: {
    async signIn({ user, account }) {
      if (account?.type === 'credentials' && user?.id) {
        const u = user as { id: string; name?: string | null; email?: string | null; role?: string; isSuperAdmin?: boolean }
        if (!u.isSuperAdmin) {
          logActivity({
            userId:   u.id,
            userName: u.name || u.email || 'Unknown',
            userRole: u.role || 'UNKNOWN',
            action:   'LOGIN',
            detail:   'Login successful',
          }).catch(() => {})
        }
      }
      return true
    },
    async jwt({ token, user }) {
      if (user) {
        const u = user as {
          id: string; role: string; isSuperAdmin?: boolean
          tenantId?: string; tenantSlug?: string; tenantLogoUrl?: string
          tenantFeatures?: Record<string, boolean>
          enteredBySuperAdminId?: string
        }
        token.id = u.id
        token.role = u.role
        token.isSuperAdmin = u.isSuperAdmin ?? false
        token.tenantId = u.tenantId
        token.tenantSlug = u.tenantSlug
        token.tenantLogoUrl = u.tenantLogoUrl
        token.tenantFeatures = u.tenantFeatures
        token.enteredBySuperAdminId = u.enteredBySuperAdminId
        // Fixed (non-sliding) lifetime for BOT sessions is enforced in middleware from this.
        if (u.role === 'BOT') token.loginAt = Date.now()
        return token
      }
      // Refresh name/email on subsequent requests
      if (token.isSuperAdmin) return token
      // A user deleted from the tenant (Team → delete) or a deactivated tenant must lose access
      // now, not when the 30-day sliding cookie runs out. Throwing here makes getServerSession
      // return null (every API route 401s) and /api/auth/session clear the cookie (next-auth
      // core/routes/session.js catch → sessionStore.clean()). A DB that's merely unreachable
      // still keeps the existing token, so an outage doesn't log everybody out.
      let revoked: string | null = null
      try {
        let client: typeof db = db
        if (token.tenantId) {
          try {
            client = getTenantDb(await resolveTenantDbUrl(token.tenantId))
          } catch (e) {
            if (/not found or inactive/.test((e as Error).message ?? '')) revoked = 'tenant inactive'
            else throw e
          }
        }
        if (!revoked) {
          const dbUser = await client.user.findUnique({
            where: { id: token.id as string },
            select: { name: true, email: true, role: true },
          })
          if (dbUser) { token.name = dbUser.name; token.email = dbUser.email; token.role = dbUser.role }
          else revoked = 'user deleted'
        }
      } catch (e) {
        // Tenant DB unavailable — return existing token so user stays logged in
        console.error('[auth] JWT refresh failed, keeping existing token:', (e as Error).message)
      }
      if (revoked) throw new Error(`session revoked: ${revoked}`)
      return token
    },
    async session({ session, token }) {
      if (token) {
        session.user.id          = token.id
        // A super admin inside a tenant ERP gets exactly ADMIN's access (see effectiveSessionRole);
        // the real role stays on accountRole for display.
        session.user.role        = effectiveSessionRole(token.role, token.isSuperAdmin)
        session.user.accountRole = token.role
        session.user.enteredBySuperAdminId = token.enteredBySuperAdminId
        session.user.isSuperAdmin = token.isSuperAdmin ?? false
        session.user.tenantId    = token.tenantId
        session.user.tenantSlug  = token.tenantSlug
        // No tenantDbUrl here — the session is served to the browser via /api/auth/session.
        // getDb() resolves the tenant DB server-side from tenantId.
        session.user.tenantLogoUrl = token.tenantLogoUrl
        session.user.tenantFeatures = token.tenantFeatures
      }
      return session
    },
  },
  pages: { signIn: '/login' },
  session: {
    strategy: 'jwt',
    // Sliding window: session stays alive up to 30 days as long as the app is opened
    // at least once every 30 days — each open within that window pushes expiry forward
    // another 30 days (via updateAge), rather than a hard cutoff from first login.
    maxAge:    30 * 24 * 60 * 60,
    updateAge: 24 * 60 * 60,
  },
}
