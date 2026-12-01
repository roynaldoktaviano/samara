import { PrismaClient } from '@prisma/client'
import { syncChatAssigneesFromFreshchat } from '../src/lib/lead-chat-owner'
const db = new PrismaClient()
syncChatAssigneesFromFreshchat(db, console.log).then(n => console.log('moved', n)).finally(() => db.$disconnect())
