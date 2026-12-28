import { PrismaClient } from '@prisma/central-client'
import bcrypt from 'bcryptjs'

const db = new PrismaClient()

// Tenant DB URLs come from the environment. They were hardcoded here (with the Neon owner
// password) and committed to git; never put credentials back in this file.
function requireEnv(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`Set ${name} to run the central seed`)
  return v
}

async function main() {
  // Super admin
  // Password only used when the account is first created — never reset on re-seed.
  // Change it afterwards with scripts/set-superadmin-password.ts.
  const initialPassword = process.env.SUPERADMIN_INITIAL_PASSWORD
  if (!initialPassword || initialPassword.length < 14) throw new Error('Set SUPERADMIN_INITIAL_PASSWORD (min 14 chars) to run the central seed')
  const hashed = await bcrypt.hash(initialPassword, 12)
  const superAdmin = await db.centralUser.upsert({
    where: { email: 'superadmin@samarayachting.com' },
    update: { isSuperAdmin: true, name: 'Super Admin', isActive: true },
    create: { email: 'superadmin@samarayachting.com', password: hashed, name: 'Super Admin', isSuperAdmin: true },
  })
  console.log('✅ Super admin:', superAdmin.email)

  // Tenant: Samara
  const samara = await db.tenant.upsert({
    where: { slug: 'samara' },
    update: { name: 'Samara Yachting', isActive: true },
    create: {
      name: 'Samara Yachting',
      slug: 'samara',
      databaseUrl: requireEnv('SEED_SAMARA_DATABASE_URL'),
      directUrl: requireEnv('SEED_SAMARA_DIRECT_URL'),
    },
  })
  console.log('✅ Tenant samara:', samara.id)

  // Tenant: Siloina
  const siloina = await db.tenant.upsert({
    where: { slug: 'siloina' },
    update: { name: 'Siloina', isActive: true },
    create: {
      name: 'Siloina',
      slug: 'siloina',
      databaseUrl: requireEnv('SEED_SILOINA_DATABASE_URL'),
      directUrl: requireEnv('SEED_SILOINA_DIRECT_URL'),
    },
  })
  console.log('✅ Tenant siloina:', siloina.id)

  await db.$disconnect()
}

main().catch(e => { console.error(e); process.exit(1) })
