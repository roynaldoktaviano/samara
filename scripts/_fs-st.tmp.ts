import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
const db = new PrismaClient()
db.freshsalesSyncState.findMany().then(r => { for (const s of r) console.log(s.entity, s.status, s.processed, s.total, 'fin', s.finishedAt?.toISOString(), 'upd', s.updatedAt.toISOString(), JSON.stringify(s.cursor).slice(0, 200)) }).finally(() => db.$disconnect())
