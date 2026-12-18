/**
 * Leads Distribution: every channel × brand now has its own pool (no more borrowing the
 * WhatsApp pool, no more Instagram/Email "Samara only"). This fills each EMPTY
 * INSTAGRAM / EMAIL / WEBSITE pool of a brand with that brand's WhatsApp pool + method — the
 * reps those leads were effectively going to before — so nothing goes unassigned after deploy.
 * Pools that already have reps are left alone.
 *
 *   npx tsx scripts/seed-distribution-pools-per-brand.ts           # dry run
 *   npx tsx scripts/seed-distribution-pools-per-brand.ts --apply
 * Run per tenant DB (DATABASE_URL).
 */
import { PrismaClient, type LeadDistributionChannel, type WhatsappBrand } from '@prisma/client'
import { WHATSAPP_BRANDS } from '../src/lib/whatsapp-brands'
import { getWhatsappDistributionMethod, setWhatsappDistributionMethod } from '../src/lib/whatsapp-distribution'

const apply = process.argv.includes('--apply')
const db = new PrismaClient()
const TARGETS: LeadDistributionChannel[] = ['INSTAGRAM', 'EMAIL', 'WEBSITE']

async function main() {
  for (const brand of WHATSAPP_BRANDS as readonly WhatsappBrand[]) {
    const wa = await db.whatsappDistributionParticipant.findMany({ where: { brand, channel: 'WHATSAPP' }, orderBy: { createdAt: 'asc' }, select: { userId: true, percentage: true, user: { select: { name: true } } } })
    if (!wa.length) { console.log(`${brand}: no WhatsApp pool — skipped`); continue }
    const method = await getWhatsappDistributionMethod(db, brand, 'WHATSAPP')
    for (const channel of TARGETS) {
      const has = await db.whatsappDistributionParticipant.count({ where: { brand, channel } })
      if (has) { console.log(`${brand} ${channel}: already ${has} reps — left alone`); continue }
      console.log(`${brand} ${channel}: ${apply ? 'set' : 'would set'} ${method} → ${wa.map(p => p.user?.name).join(', ')}`)
      if (!apply) continue
      for (const p of wa) await db.whatsappDistributionParticipant.create({ data: { userId: p.userId, brand, channel, percentage: p.percentage } })
      await setWhatsappDistributionMethod(db, brand, method, undefined, channel)
    }
  }
}
main().finally(() => db.$disconnect())
