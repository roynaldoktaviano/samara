import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import * as fsys from 'fs'
const db = new PrismaClient()
async function main() {
  const u = new Map((await db.user.findMany({ select: { id: true, name: true } })).map(x => [x.id, x.name]))
  const n = (id: string) => id ? u.get(id) ?? id : '(none)'
  const lines = fsys.readFileSync(process.argv[2], 'utf8').split('\n').slice(1)
  const T: Record<string, number> = {}
  const parse = (l: string) => l.match(/("([^"]|"")*"|[^,]*)/g)!.filter((_, i) => i % 2 === 0).map(x => x.replace(/^"|"$/g, ''))
  for (const l of lines) { const [kind, action, , , , field, from, to] = parse(l)
    if (field === 'ownerId' || field === 'owner') { const k = `${kind} ${action}: ${n(from)} → ${n(to)}`; T[k] = (T[k] ?? 0) + 1 } }
  console.log(Object.entries(T).sort((a, b) => b[1] - a[1]).slice(0, 30))
}
main().finally(() => db.$disconnect())
