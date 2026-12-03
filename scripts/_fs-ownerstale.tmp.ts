import { PrismaClient } from '@prisma/client'
import * as fsys from 'fs'
const db = new PrismaClient()
async function main() {
  const L = JSON.parse(fsys.readFileSync(process.argv[2], 'utf8'))
  const on = new Map<string, string>((L.owners.users).map((u: any) => [String(u.id), `${u.display_name}${u.is_active ? '' : ' (inactive)'}`]))
  const a = new Map((await db.freshsalesContact.findMany({ select: { id: true, ownerFsId: true, fsUpdatedAt: true } })).map(c => [c.id, c]))
  const T: Record<string, number> = {}; let newer = 0
  for (const c of L.contacts) { const x = a.get(c.id); if (!x || (x.ownerFsId ?? null) === c.owner) continue
    const k = `${on.get(x.ownerFsId ?? '') ?? x.ownerFsId ?? '(none)'} → ${on.get(c.owner) ?? c.owner ?? '(none)'}`; T[k] = (T[k] ?? 0) + 1
    if (c.updated && x.fsUpdatedAt && new Date(c.updated) > x.fsUpdatedAt) newer++ }
  console.log(Object.entries(T).sort((a, b) => b[1] - a[1]).slice(0, 25), 'live updated newer than archive:', newer)
  console.log('FS users:', [...on.values()])
}
main().finally(() => db.$disconnect())
