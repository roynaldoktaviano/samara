import { centralDb } from '../src/lib/central-db'
async function main() {
  const ts = await centralDb.tenant.findMany({ select: { id: true, slug: true, databaseUrl: true, secrets: true } as any }) as any[]
  for (const t of ts) {
    const s = t.secrets && typeof t.secrets === 'object' ? Object.keys(t.secrets).filter(k => /fresh/i.test(k)) : []
    console.log(t.slug, 'matchesLocalDB', t.databaseUrl === process.env.DATABASE_URL, 'fresh secrets:', s)
  }
}
main().finally(() => centralDb.$disconnect())
