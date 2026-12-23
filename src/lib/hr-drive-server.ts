import crypto from 'crypto'
import bcrypt from 'bcryptjs'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { getServerSession, type Session } from 'next-auth'
import type { HrDriveItem, HrDriveShare } from '@prisma/client'
import { authOptions } from '@/lib/auth'
import { logActivity } from '@/lib/activity'
import { getDb } from '@/lib/get-db'
import { centralDb } from '@/lib/central-db'
import { deleteFromR2 } from '@/lib/r2'
import { HR_DRIVE_TRASH_DAYS, type DriveAccess, type DriveCrumb, type DriveItem } from '@/lib/hr-drive'

// Drive (menu "Drive"; the code and API keep the old "hr-drive" names). Every ERP account has
// its own drive. Access, in two layers:
//  1. Account: any signed-in user except the BOT role. What they see is their own items plus
//     what someone shared with them (HrDriveShare, Viewer / Editor, inherited down a folder).
//  2. Drive password: each account sets its own (bcrypt hash in SystemSetting
//     'hr-drive-password:<userId>'), confirming with their login password, which is also how a
//     forgotten one is reset. Entering it (POST /api/hr/drive/unlock) sets a signed httpOnly
//     cookie bound to the user, tenant and their current password, valid UNLOCK_TTL_MS.
//     Changing it locks that account's other sessions only.

type Db = Awaited<ReturnType<typeof getDb>>

const PASSWORD_KEY_PREFIX = 'hr-drive-password:'
const COOKIE = 'hr_drive_unlock'
const COOKIE_PATH = '/api/hr/drive'
const UNLOCK_TTL_MS = 2 * 60 * 60 * 1000

export const R2_PREFIX = 'private/hr-drive/'
export const R2_KEY_PATTERN = /^private\/hr-drive\/[0-9a-f-]{36}\/[^/]{1,120}$/

function secret() {
  const s = process.env.NEXTAUTH_SECRET
  if (!s) throw new Error('NEXTAUTH_SECRET is not set')
  return s
}

function sign(body: string) {
  return crypto.createHmac('sha256', secret()).update(`hr-drive-unlock:${body}`).digest('base64url')
}

/** Short fingerprint of the stored hash: a cookie made before a password change stops working. */
function passwordFingerprint(hash: string) {
  return crypto.createHash('sha256').update(hash).digest('base64url').slice(0, 16)
}

export function userName(session: Session): string {
  return session.user.name || session.user.email || 'Unknown'
}

// ── Gates ───────────────────────────────────────────────────────────────────────────────

export type DriveGate = { session: Session; db: Db; userId: string }

/** Signed in, not the BOT account (no password check): lock screen, unlock, password routes. */
export async function driveAccountGate(): Promise<DriveGate | { error: NextResponse }> {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  if (session.user.role === 'BOT') return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  const db = await getDb(session)
  await ensureOwners(db)
  return { session, db, userId: session.user.id }
}

/** Account gate + this account's drive unlocked: every route that reads or changes files. */
export async function requireDrive(): Promise<DriveGate | { error: NextResponse }> {
  const gate = await driveAccountGate()
  if ('error' in gate) return gate
  const hash = await getDrivePasswordHash(gate.db, gate.userId)
  if (!hash || !(await isUnlocked(gate.session, hash))) {
    return { error: NextResponse.json({ error: 'Drive is locked', locked: true, passwordSet: !!hash }, { status: 423 }) }
  }
  return gate
}

// ── Password + unlock cookie ────────────────────────────────────────────────────────────

export async function getDrivePasswordHash(db: Db, userId: string): Promise<string | null> {
  const row = await db.systemSetting.findUnique({ where: { key: PASSWORD_KEY_PREFIX + userId }, select: { textValue: true } })
  return row?.textValue || null
}

export async function saveDrivePassword(db: Db, userId: string, password: string, updatedBy: string): Promise<string> {
  const hash = await bcrypt.hash(password, 10)
  const key = PASSWORD_KEY_PREFIX + userId
  await db.systemSetting.upsert({
    where: { key },
    create: { key, textValue: hash, updatedBy },
    update: { textValue: hash, updatedBy },
  })
  return hash
}

export function checkDrivePassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash)
}

/**
 * The signed-in user's own login password. Super admins live in the central DB; one who opened
 * this ERP from the dashboard confirms with their super admin password (same as payroll unlock).
 */
export async function checkAccountPassword(session: Session, db: Db, password: string): Promise<boolean> {
  const centralId = session.user.isSuperAdmin ? session.user.id : session.user.enteredBySuperAdminId
  const hash = centralId
    ? (await centralDb.centralUser.findUnique({ where: { id: centralId }, select: { password: true } }))?.password
    : (await db.user.findUnique({ where: { id: session.user.id }, select: { password: true } }))?.password
  return !!hash && bcrypt.compare(password, hash)
}

export function setUnlockCookie(res: NextResponse, session: Session, hash: string) {
  const body = Buffer.from(JSON.stringify({
    uid: session.user.id,
    tid: session.user.tenantId ?? null,
    pw: passwordFingerprint(hash),
    exp: Date.now() + UNLOCK_TTL_MS,
  })).toString('base64url')
  res.cookies.set(COOKIE, `${body}.${sign(body)}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: COOKIE_PATH,
    maxAge: UNLOCK_TTL_MS / 1000,
  })
}

export function clearUnlockCookie(res: NextResponse) {
  res.cookies.set(COOKIE, '', { path: COOKIE_PATH, maxAge: 0 })
}

export async function isUnlocked(session: Session, hash: string): Promise<boolean> {
  const raw = (await cookies()).get(COOKIE)?.value
  if (!raw) return false
  const [body, sig] = raw.split('.')
  if (!body || !sig) return false
  const expected = sign(body)
  if (expected.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return false
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { uid?: string; tid?: string | null; pw?: string; exp?: number }
    return p.uid === session.user.id
      && (p.tid ?? null) === (session.user.tenantId ?? null)
      && p.pw === passwordFingerprint(hash)
      && !!p.exp && p.exp > Date.now()
  } catch {
    return false
  }
}

// ── Owners (one-time move from the single shared HR Drive) ─────────────────────────────

/**
 * Rows from before per-account drives have no owner. Each tree goes to whoever created its
 * top-level item, so a folder and everything in it stay together in one person's drive (they
 * can share it back with the rest of HR). Cheap no-op once done: one indexed count.
 */
async function ensureOwners(db: Db) {
  if (!(await db.hrDriveItem.count({ where: { ownerId: null } }))) return
  const rows = await db.hrDriveItem.findMany({ select: { id: true, parentId: true, ownerId: true, createdById: true } })
  const byId = new Map(rows.map(r => [r.id, r]))
  const ownerOf = (id: string): string | null => {
    let cur = byId.get(id)
    for (let i = 0; cur && i < 200; i++) {
      if (cur.ownerId) return cur.ownerId
      if (!cur.parentId) return cur.createdById
      cur = byId.get(cur.parentId)
    }
    return null
  }
  const groups = new Map<string, string[]>()
  for (const r of rows) {
    if (r.ownerId) continue
    const owner = ownerOf(r.id)
    if (owner) groups.set(owner, [...(groups.get(owner) ?? []), r.id])
  }
  for (const [ownerId, ids] of groups) {
    await db.hrDriveItem.updateMany({ where: { id: { in: ids }, ownerId: null }, data: { ownerId } })
  }
}

// ── The part of the drive one user can reach ────────────────────────────────────────────

export type TreeRow = Pick<HrDriveItem, 'id' | 'parentId' | 'kind' | 'name' | 'trashedAt'>

/** Ids of items that are trashed or sit inside a trashed folder: hidden outside Trash. */
export function hiddenIds(rows: TreeRow[]): Set<string> {
  const byId = new Map(rows.map(r => [r.id, r]))
  const memo = new Map<string, boolean>()
  const hidden = (id: string, depth = 0): boolean => {
    if (memo.has(id)) return memo.get(id)!
    const r = byId.get(id)
    const value = !r ? true : r.trashedAt ? true : r.parentId && depth < 200 ? hidden(r.parentId, depth + 1) : false
    memo.set(id, value)
    return value
  }
  return new Set(rows.filter(r => hidden(r.id)).map(r => r.id))
}

/** The item and everything below it. */
export function subtreeIds(rows: TreeRow[], rootId: string): string[] {
  const children = new Map<string, string[]>()
  for (const r of rows) if (r.parentId) children.set(r.parentId, [...(children.get(r.parentId) ?? []), r.id])
  const out: string[] = []
  const seen = new Set<string>()
  const stack = [rootId]
  while (stack.length) {
    const id = stack.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    out.push(id)
    stack.push(...(children.get(id) ?? []))
  }
  return out
}

export interface DriveIndex {
  userId: string
  /** My items plus the whole drives of people who shared something with me (filter by access). */
  rows: HrDriveItem[]
  byId: Map<string, HrDriveItem>
  hidden: Set<string>
  access: (id: string | null | undefined) => DriveAccess | null
  /** Live items shared with me whose folder above is not also shared with me. */
  sharedRoots: HrDriveItem[]
  /** Number of people each of my items is shared with. */
  shareCount: Map<string, number>
  ownerNames: Map<string, string>
}

const RANK: Record<DriveAccess, number> = { VIEWER: 1, EDITOR: 2, OWNER: 3 }
export const atLeast = (a: DriveAccess | null, min: DriveAccess) => !!a && RANK[a] >= RANK[min]

export async function loadDrive(db: Db, userId: string): Promise<DriveIndex> {
  const myShares = await db.hrDriveShare.findMany({ where: { userId }, select: { itemId: true, role: true, item: { select: { ownerId: true } } } })
  const otherOwners = [...new Set(myShares.map(s => s.item.ownerId).filter((o): o is string => !!o && o !== userId))]
  const [rows, ownShares, owners] = await Promise.all([
    db.hrDriveItem.findMany({ where: { ownerId: { in: [userId, ...otherOwners] } }, orderBy: { name: 'asc' } }),
    db.hrDriveShare.groupBy({ by: ['itemId'], where: { item: { ownerId: userId } }, _count: { _all: true } }),
    otherOwners.length
      ? db.user.findMany({ where: { id: { in: otherOwners } }, select: { id: true, name: true, email: true } })
      : Promise.resolve([] as { id: string; name: string | null; email: string }[]),
  ])
  const byId = new Map(rows.map(r => [r.id, r]))
  const hidden = hiddenIds(rows)
  const roleOn = new Map(myShares.map(s => [s.itemId, s.role === 'EDITOR' ? 'EDITOR' as const : 'VIEWER' as const]))

  const memo = new Map<string, DriveAccess | null>()
  const access = (id: string | null | undefined): DriveAccess | null => {
    if (!id) return null
    if (memo.has(id)) return memo.get(id)!
    const row = byId.get(id)
    let result: DriveAccess | null = null
    if (row?.ownerId === userId) result = 'OWNER'
    else if (row) {
      let cur: HrDriveItem | undefined = row
      for (let i = 0; cur && i < 200; i++) {
        const r = roleOn.get(cur.id)
        if (r === 'EDITOR') { result = 'EDITOR'; break }
        if (r === 'VIEWER') result = 'VIEWER'
        cur = cur.parentId ? byId.get(cur.parentId) : undefined
      }
    }
    memo.set(id, result)
    return result
  }

  const sharedRoots = rows.filter(r =>
    r.ownerId !== userId && roleOn.has(r.id) && !hidden.has(r.id) && !(r.parentId && access(r.parentId)))

  const ownerNames = new Map<string, string>(owners.map(u => [u.id, u.name || u.email]))
  // An owner who is not a tenant user (super admin): fall back to who made their top-level items.
  for (const r of rows) if (r.ownerId && !ownerNames.has(r.ownerId) && !r.parentId && r.createdByName) ownerNames.set(r.ownerId, r.createdByName)

  return {
    userId, rows, byId, hidden, access, sharedRoots,
    shareCount: new Map(ownShares.map(s => [s.itemId, s._count._all])),
    ownerNames,
  }
}

/**
 * Breadcrumb from the drive root to a folder. For someone else's folder it starts at the
 * topmost folder I can open, so it never shows names of folders that were not shared with me.
 */
export function pathTo(ix: DriveIndex, folderId: string | null): DriveCrumb[] {
  const path: DriveCrumb[] = []
  let cur = folderId ? ix.byId.get(folderId) : undefined
  while (cur && path.length < 200) {
    path.unshift({ id: cur.id, name: cur.name })
    cur = cur.parentId ? ix.byId.get(cur.parentId) : undefined
  }
  const first = path.findIndex(c => ix.access(c.id))
  return first < 0 ? [] : path.slice(first)
}

export function toDto(item: HrDriveItem, ix: DriveIndex): DriveItem {
  const parentAccess = item.parentId ? ix.access(item.parentId) : null
  return {
    id: item.id,
    kind: item.kind === 'FOLDER' ? 'FOLDER' : 'FILE',
    name: item.name,
    parentId: item.parentId,
    locationName: parentAccess ? ix.byId.get(item.parentId!)?.name ?? null : null,
    mimeType: item.mimeType,
    size: item.size,
    color: item.color,
    starred: item.starredBy.includes(ix.userId),
    trashedAt: item.trashedAt?.toISOString() ?? null,
    createdByName: item.createdByName,
    updatedByName: item.updatedByName,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
    access: ix.access(item.id) ?? 'VIEWER',
    ownerName: item.ownerId && item.ownerId !== ix.userId ? ix.ownerNames.get(item.ownerId) ?? null : null,
    shareCount: item.ownerId === ix.userId ? ix.shareCount.get(item.id) ?? 0 : 0,
  }
}

export function cleanName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw.replace(/[\u0000-\u001f/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200)
  return name || null
}

/**
 * Where a new folder / file goes: my My Drive (null) or a live folder I can edit. Returns the
 * owner the new item gets (the folder's owner, so it stays in their drive), or an error.
 */
export async function uploadTarget(gate: DriveGate, parentId: string | null): Promise<{ ownerId: string } | { error: NextResponse }> {
  if (!parentId) return { ownerId: gate.userId }
  const ix = await loadDrive(gate.db, gate.userId)
  const folder = ix.byId.get(parentId)
  if (!folder || folder.kind !== 'FOLDER' || ix.hidden.has(parentId) || !ix.access(parentId)) {
    return { error: NextResponse.json({ error: 'The destination folder no longer exists' }, { status: 404 }) }
  }
  if (!atLeast(ix.access(parentId), 'EDITOR')) {
    return { error: NextResponse.json({ error: 'You can only view this folder' }, { status: 403 }) }
  }
  return { ownerId: folder.ownerId ?? gate.userId }
}

/** Activity Log entry for a drive action (who opened/changed what). */
export function logDrive(gate: { session: Session; db: Db }, action: string, detail: string, entityId?: string) {
  const { session, db } = gate
  return logActivity({
    userId: session.user.id, userName: userName(session), userRole: session.user.role ?? '',
    action, entity: 'HrDrive', entityId, detail: detail.slice(0, 500),
  }, db)
}

export type DriveDb = Db

/** Deletes items with everything inside them, rows first, then their R2 objects. Returns the count. */
export async function deleteForever(db: Db, rootIds: string[]): Promise<number> {
  if (!rootIds.length) return 0
  const roots = await db.hrDriveItem.findMany({ where: { id: { in: rootIds } }, select: { ownerId: true } })
  const owners = [...new Set(roots.map(r => r.ownerId).filter((o): o is string => !!o))]
  const rows = await db.hrDriveItem.findMany({
    where: { ownerId: { in: owners } },
    select: { id: true, parentId: true, kind: true, name: true, trashedAt: true, fileKey: true },
  })
  const ids = new Set(rootIds.flatMap(id => subtreeIds(rows, id)))
  const keys = rows.filter(r => ids.has(r.id) && r.fileKey).map(r => r.fileKey!)
  await db.hrDriveItem.deleteMany({ where: { id: { in: [...ids] } } })
  await Promise.allSettled(keys.map(k => deleteFromR2(k)))
  return ids.size
}

/** Drive empties Trash after HR_DRIVE_TRASH_DAYS; done lazily whenever the owner opens Trash. */
export async function purgeOldTrash(db: Db, userId: string): Promise<void> {
  const cutoff = new Date(Date.now() - HR_DRIVE_TRASH_DAYS * 86400_000)
  const old = await db.hrDriveItem.findMany({ where: { ownerId: userId, trashedAt: { lt: cutoff } }, select: { id: true } })
  await deleteForever(db, old.map(o => o.id))
}

export type { HrDriveShare }
