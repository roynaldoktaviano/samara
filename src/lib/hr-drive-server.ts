import crypto from 'crypto'
import bcrypt from 'bcryptjs'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { getServerSession, type Session } from 'next-auth'
import type { HrDriveItem } from '@prisma/client'
import { authOptions } from '@/lib/auth'
import { logActivity } from '@/lib/activity'
import { getDb } from '@/lib/get-db'
import { centralDb } from '@/lib/central-db'
import { hrAccessRole, isOwnerAccount, roleMatches } from '@/lib/role-utils'
import { deleteFromR2 } from '@/lib/r2'
import { HR_DRIVE_TRASH_DAYS, type DriveCrumb, type DriveItem } from '@/lib/hr-drive'

// HR Drive access, in two layers:
//  1. Role: OWNER accounts (and a super admin inside the ERP) plus HR-type roles. Fixed here,
//     not via Roles & Permissions, so ticking the menu for another role never opens the files.
//  2. Drive password: one password for the whole drive, set and changed by an owner, stored as
//     a bcrypt hash in SystemSetting. Entering it (POST /api/hr/drive/unlock) sets a signed
//     httpOnly cookie bound to the user, tenant and the current password, valid UNLOCK_TTL_MS.
//     Changing the password locks everyone out again.

type Db = Awaited<ReturnType<typeof getDb>>

export const HR_DRIVE_ROLES = ['OWNER', 'HR']
const PASSWORD_KEY = 'hr-drive-password'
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

type Gate = { session: Session; db: Db; isOwner: boolean }

/** Role check only (no password): for the lock screen's status / unlock / password routes. */
export async function hrDriveRoleGate(): Promise<Gate | { error: NextResponse }> {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  if (!roleMatches(hrAccessRole(session.user), HR_DRIVE_ROLES)) {
    return { error: NextResponse.json({ error: 'HR Drive is for HR and owners only' }, { status: 403 }) }
  }
  return { session, db: await getDb(session), isOwner: isOwnerAccount(session.user) }
}

/** Role check + unlocked drive: every route that reads or changes files. */
export async function requireHrDrive(): Promise<Gate | { error: NextResponse }> {
  const gate = await hrDriveRoleGate()
  if ('error' in gate) return gate
  const hash = await getDrivePasswordHash(gate.db)
  if (!hash || !(await isUnlocked(gate.session, hash))) {
    return { error: NextResponse.json({ error: 'HR Drive is locked', locked: true, passwordSet: !!hash }, { status: 423 }) }
  }
  return gate
}

// ── Password + unlock cookie ────────────────────────────────────────────────────────────

export async function getDrivePasswordHash(db: Db): Promise<string | null> {
  const row = await db.systemSetting.findUnique({ where: { key: PASSWORD_KEY }, select: { textValue: true } })
  return row?.textValue || null
}

export async function saveDrivePassword(db: Db, password: string, updatedBy: string): Promise<string> {
  const hash = await bcrypt.hash(password, 10)
  await db.systemSetting.upsert({
    where: { key: PASSWORD_KEY },
    create: { key: PASSWORD_KEY, textValue: hash, updatedBy },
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

// ── Tree helpers (the whole drive is small enough to load at once) ──────────────────────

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
  const stack = [rootId]
  while (stack.length) {
    const id = stack.pop()!
    if (out.includes(id)) continue
    out.push(id)
    stack.push(...(children.get(id) ?? []))
  }
  return out
}

export function pathTo(rows: TreeRow[], folderId: string | null): DriveCrumb[] {
  const byId = new Map(rows.map(r => [r.id, r]))
  const path: DriveCrumb[] = []
  let cur = folderId ? byId.get(folderId) : undefined
  while (cur && path.length < 200) {
    path.unshift({ id: cur.id, name: cur.name })
    cur = cur.parentId ? byId.get(cur.parentId) : undefined
  }
  return path
}

export function toDto(item: HrDriveItem, userId: string, names: Map<string, string>): DriveItem {
  return {
    id: item.id,
    kind: item.kind === 'FOLDER' ? 'FOLDER' : 'FILE',
    name: item.name,
    parentId: item.parentId,
    locationName: item.parentId ? names.get(item.parentId) ?? null : null,
    mimeType: item.mimeType,
    size: item.size,
    color: item.color,
    starred: item.starredBy.includes(userId),
    trashedAt: item.trashedAt?.toISOString() ?? null,
    createdByName: item.createdByName,
    updatedByName: item.updatedByName,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  }
}

export function cleanName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw.replace(/[\u0000-\u001f/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200)
  return name || null
}

/** A folder that exists and is not in Trash (null = My Drive, always valid). */
export async function liveFolder(db: Db, folderId: string | null): Promise<boolean> {
  if (!folderId) return true
  const rows = await db.hrDriveItem.findMany({ select: { id: true, parentId: true, kind: true, name: true, trashedAt: true } })
  const row = rows.find(r => r.id === folderId)
  return !!row && row.kind === 'FOLDER' && !hiddenIds(rows).has(folderId)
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
  const rows = await db.hrDriveItem.findMany({ select: { id: true, parentId: true, kind: true, name: true, trashedAt: true, fileKey: true } })
  const ids = new Set(rootIds.flatMap(id => subtreeIds(rows, id)))
  const keys = rows.filter(r => ids.has(r.id) && r.fileKey).map(r => r.fileKey!)
  await db.hrDriveItem.deleteMany({ where: { id: { in: [...ids] } } })
  await Promise.allSettled(keys.map(k => deleteFromR2(k)))
  return ids.size
}

/** Drive empties Trash after HR_DRIVE_TRASH_DAYS; done lazily whenever Trash is opened. */
export async function purgeOldTrash(db: Db): Promise<void> {
  const cutoff = new Date(Date.now() - HR_DRIVE_TRASH_DAYS * 86400_000)
  const old = await db.hrDriveItem.findMany({ where: { trashedAt: { lt: cutoff } }, select: { id: true } })
  await deleteForever(db, old.map(o => o.id))
}
