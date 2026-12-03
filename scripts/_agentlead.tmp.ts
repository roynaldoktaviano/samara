import { PrismaClient } from '@prisma/client'
const db = new PrismaClient()
Promise.all([db.agentLead.count(), db.agentLeadContact.count(), db.agentLead.groupBy({ by: ['status'], _count: true }), db.agent.count()]).then(r => console.log(JSON.stringify(r))).finally(() => db.$disconnect())
