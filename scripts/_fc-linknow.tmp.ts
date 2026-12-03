import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import { linkFreshchatConversations } from '../src/lib/freshchat-import'
const db = new PrismaClient()
linkFreshchatConversations(db).then(() => console.log('linked')).finally(() => db.$disconnect())
