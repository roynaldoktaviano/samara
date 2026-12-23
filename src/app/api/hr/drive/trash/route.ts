import { NextResponse } from 'next/server'
import { deleteForever, logDrive, requireHrDrive } from '@/lib/hr-drive-server'

/** DELETE — empty Trash: deletes every trashed item (and what is inside it) forever. */
export async function DELETE() {
  const gate = await requireHrDrive()
  if ('error' in gate) return gate.error
  const trashed = await gate.db.hrDriveItem.findMany({ where: { trashedAt: { not: null } }, select: { id: true } })
  const count = await deleteForever(gate.db, trashed.map(t => t.id))
  if (count) await logDrive(gate, 'HR_DRIVE_TRASH_EMPTIED', `Emptied Trash (${count} items)`)
  return NextResponse.json({ ok: true, deleted: count })
}
