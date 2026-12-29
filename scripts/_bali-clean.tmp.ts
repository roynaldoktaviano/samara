/** One-off 29 Des (Roy): hapus baris jasa/ongkos (12) + data tes (8) dari stok Bali. Dry run unless --apply. */
import { PrismaClient } from '@prisma/client'
import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.local' }); dotenv.config({ path: '.env' })
const db = new PrismaClient({ transactionOptions: { timeout: 40_000, maxWait: 10_000 } })
const APPLY = process.argv.includes('--apply'), ROY = 'cmpxhypio002qqqim054d47tq'
const JASA = ['Grab Aulia-Office', 'PELUNASAN POLO SHIRT OTIUM', 'grab belanja barang housekeeping otium', 'grab pengiriman barang ke bandara', 'BIAYAKIRIM/ANGKUTAN',
  'Additional baggage 15kg', 'Vendor to Office (Shower Jet)', 'Office to Cargo', 'Office to Airport', 'Vendor to Office (Bali Dive)', 'Belanja', 'Monthly ChatGPT Plus Subscription']
const TES = ['testing item', 'Something Something', 'BARANG BARU', 'Baarang', '']
const loc = { name: { in: ['Office Bali', 'Bali Dry Storage', 'Bali Cold Storage'] } }
;(async () => {
  try {
    await db.$transaction(async tx => {
      const lots = await tx.stockLot.findMany({ where: { location: loc, quantity: { gt: 0 } }, include: { item: { select: { name: true } }, location: { select: { name: true } } } })
      const nm = (l: typeof lots[number]) => (l.item?.name ?? l.itemName ?? '').trim()
      const jasa = lots.filter(l => JASA.includes(nm(l))), tes = lots.filter(l => TES.includes(nm(l)))
      const val = (x: typeof lots) => x.reduce((s, l) => s + l.quantity * l.costPerUnit, 0)
      console.log('jasa', jasa.length, val(jasa), '| tes', tes.length, val(tes), '| total baris', lots.length, val(lots))
      if (jasa.length !== 12 || tes.length !== 8) throw new Error('jumlah baris tidak sesuai')
      for (const l of [...jasa, ...tes]) {
        console.log('HAPUS', l.location.name, '|', nm(l) || `(kosong) id=${l.id} itemName=${JSON.stringify(l.itemName)}`, '|', l.quantity, '@', l.costPerUnit)
        await tx.stockMovement.create({ data: { id: crypto.randomUUID(), ...(l.itemId ? { itemId: l.itemId } : { itemName: l.itemName }), fromLocationId: l.locationId, quantity: l.quantity, type: 'ADJUSTMENT', referenceId: l.id, referenceType: 'StockLot', notes: `Bali 29 Des 2026 (Roy): ${jasa.includes(l) ? 'jasa/ongkos' : 'data tes'}, dihapus dari stok`, createdById: ROY, unitCost: l.costPerUnit, totalCost: 0 } })
        await tx.stockLot.delete({ where: { id: l.id } })
      }
      if (!APPLY) throw new Error('DRY RUN')
    })
    const left = await db.stockLot.findMany({ where: { location: loc, quantity: { gt: 0 } }, include: { item: { select: { name: true } } } })
    console.log('APPLIED, sisa', left.length, left.map(l => `${l.item?.name ?? l.itemName} ${l.quantity}`))
  } catch (e: any) { if (e.message === 'DRY RUN') console.log(e.message); else throw e }
})().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => db.$disconnect())
