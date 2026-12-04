/**
 * SL1-ST-0207 (Amelie): the DP proof of transfer must be redone. Reverts the confirmed DP
 * payment INV-SL1-ST-0207-01 back to invoice_ready (proof cleared) so Sales sees "Submit Proof"
 * again, and undoes what the confirm did on the booking (depositPaid -= amount, status → pending).
 * Old proof is backed up to BACKUP_DIR before being cleared.
 *
 * Run: npx tsx scripts/reset-sl1-st-0207-proof.ts [--dry-run]
 */
import { PrismaClient } from '@prisma/client'
import { writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'

const db = new PrismaClient()
const BOOKING_CODE = 'SL1-ST-0207'
const INVOICE = 'INV-SL1-ST-0207-01'
const BACKUP_DIR = process.env.BACKUP_DIR || join(process.cwd(), 'scripts/.backup')

async function main() {
  const dryRun = process.argv.includes('--dry-run')
  const p = await db.payment.findUnique({ where: { invoiceNumber: INVOICE }, include: { booking: { select: { id: true, bookingCode: true, depositPaid: true, status: true } } } })
  if (!p || p.booking.bookingCode !== BOOKING_CODE) throw new Error('payment not found')
  if (p.status !== 'confirmed') throw new Error(`expected confirmed, got ${p.status}`)
  const newDeposit = Math.max(0, Math.round((p.booking.depositPaid - p.amount) * 100) / 100)
  const newStatus = newDeposit > 0 ? 'partially_paid' : 'pending'
  console.log(`payment ${p.invoiceNumber}: confirmed → invoice_ready, proof cleared (${(p.proofOfTransfer ?? '').length} chars + ${p.proofOfTransferExtra.length} extra)`)
  console.log(`booking ${p.booking.bookingCode}: depositPaid ${p.booking.depositPaid} → ${newDeposit}, status ${p.booking.status} → ${newStatus}`)
  if (dryRun) return

  mkdirSync(BACKUP_DIR, { recursive: true })
  writeFileSync(join(BACKUP_DIR, `${INVOICE}-payment.json`), JSON.stringify(p, null, 2))

  await db.$transaction([
    db.payment.update({
      where: { id: p.id, status: 'confirmed' },
      data: { status: 'invoice_ready', proofOfTransfer: null, proofOfTransferExtra: [], confirmedBy: null, confirmedAt: null },
    }),
    db.booking.update({ where: { id: p.booking.id }, data: { depositPaid: newDeposit, status: newStatus } }),
    db.notification.deleteMany({ where: { paymentId: p.id, type: { in: ['PROOF_SUBMITTED', 'PAYMENT_CONFIRMED'] } } }),
    db.activityLog.create({ data: { userId: 'system', userName: 'System', userRole: 'ADMIN', action: 'UPDATE', entity: 'Payment', entityId: p.id, detail: `Reset bukti transfer ${INVOICE} (${BOOKING_CODE}) — confirm dibatalkan, Sales submit ulang` } }),
  ])
  console.log('done; backup in', BACKUP_DIR)
}
main().finally(() => db.$disconnect())
