import type { PrismaClient } from '@prisma/client'
import { sendPushToUser } from '@/lib/push'
import { getTenantSecret } from '@/lib/tenant-secrets'
import { sendBulkEmail } from '@/lib/resend-mailer'
import { driveItemPath, type DriveShareRole } from '@/lib/hr-drive'

// "X shared a file with you" (Drive › Share): bell + OS push + email, each carrying the link
// /?open=drive:<id> that opens the item in Drive (src/app/page.tsx). The recipient still needs
// to be signed in and unlock their own drive; the link alone opens nothing.

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))

function noreplyFrom(inboxFrom: string | null) {
  const domain = inboxFrom?.match(/@([^\s>]+)/)?.[1] ?? 'samarayachting.com'
  return `noreply@${domain}`
}

export async function notifyDriveShare(db: PrismaClient, opts: {
  tenantId: string | null | undefined
  actorName: string
  item: { id: string; name: string; kind: string }
  role: DriveShareRole
  recipients: { id: string; email: string; name: string | null }[]
  message?: string | null
}): Promise<void> {
  const { item, role, recipients, actorName } = opts
  if (!recipients.length) return
  const what = item.kind === 'FOLDER' ? 'folder' : 'file'
  const roleLabel = role === 'EDITOR' ? 'Editor' : 'Viewer'
  const title = `${actorName} shared a ${what} with you: ${item.name}`.slice(0, 300)
  const note = opts.message?.trim().slice(0, 500) || null
  const body = `${roleLabel} access${note ? ` · "${note}"` : ''}`.slice(0, 500)
  const path = driveItemPath(item.id)

  try {
    await db.notification.createMany({
      data: recipients.map(r => ({ userId: r.id, type: 'DRIVE_SHARED', title, body, link: `drive:${item.id}` })),
    })
    for (const r of recipients) sendPushToUser(db, r.id, { title, body, url: path }).catch(() => {})
  } catch (e) {
    console.error('[drive-share] notification', e)
  }

  if (!opts.tenantId) return
  try {
    const [apiKey, inboxFrom] = await Promise.all([
      getTenantSecret(opts.tenantId, 'resendApiKey'),
      getTenantSecret(opts.tenantId, 'emailInboxFromAddress'),
    ])
    if (!apiKey) return
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://erp.samarayachting.com'
    const url = `${appUrl}${path}`
    const html = `
      <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;color:#1a252f;">
        <h2 style="color:#a8956a;margin:0 0 16px;">Drive</h2>
        <p style="margin:0 0 12px;"><strong>${esc(actorName)}</strong> shared a ${what} with you as <strong>${roleLabel}</strong>:</p>
        <p style="margin:0 0 12px;padding:12px 14px;border:1px solid #ece6d8;border-radius:8px;font-weight:600;">${esc(item.name)}</p>
        ${note ? `<p style="margin:0 0 12px;color:#5c5648;font-style:italic;">"${esc(note)}"</p>` : ''}
        <p style="margin:24px 0;">
          <a href="${esc(url)}" style="background:#bdac7e;color:#1a252f;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600;">Open in Drive</a>
        </p>
        <p style="color:#8a8378;font-size:12px;border-top:1px solid #ece6d8;padding-top:12px;">
          Sign in to Samara ERP and unlock your drive to open it. Automated email — please don't reply.
        </p>
      </div>`
    const res = await sendBulkEmail({
      apiKey, from: noreplyFrom(inboxFrom), fromName: 'Samara ERP',
      subject: `[Samara ERP] ${actorName} shared "${item.name}" with you`.slice(0, 250),
      recipients: recipients.filter(r => r.email).map(r => ({ email: r.email, htmlFor: html })),
    })
    for (const [email, err] of Object.entries(res.failures)) console.error('[drive-share] email failed', email, err)
  } catch (e) {
    console.error('[drive-share] email', e)
  }
}
