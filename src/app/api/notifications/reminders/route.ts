import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { notifyPurchasingForRequest } from '@/lib/notify-purchasing'
import { sendPushToUsers } from '@/lib/push'

// PRs older than this and still un-verified get nagged...
const PR_STALE_AFTER_MS = 24 * 60 * 60 * 1000
// ...but re-nagged at most once per this window, so the 5-minute poll doesn't spam.
const PR_RENOTIFY_AFTER_MS = 20 * 60 * 60 * 1000

// Legal/compliance documents (NIB, licenses, vessel papers, …) start nagging this many
// days before expiryDate — renewals for these often take weeks, so the lead time is
// longer than the PR/deposit reminders above.
const DOC_WARNING_DAYS = 30
const DOC_RENOTIFY_AFTER_MS = 20 * 60 * 60 * 1000
// Overdue-deposit reminder (invoice already generated, so no auto-cancel) repeats once a day.
const DEPOSIT_RENOTIFY_AFTER_MS = 20 * 60 * 60 * 1000
const HR_ROLES = ['OWNER', 'SUPER_ADMIN', 'HR'] // HR notifications go to owners, not plain ADMIN

export async function POST() {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  try {

    const today = new Date()
    today.setHours(0, 0, 0, 0)
    const in2Days = new Date(today)
    in2Days.setDate(today.getDate() + 2)
    in2Days.setHours(23, 59, 59, 999)

    const bookings = await db.booking.findMany({
      where: { status: 'pending', depositDueDate: { gte: today, lte: in2Days } },
      select: {
        id: true,
        bookingCode: true,
        depositDueDate: true,
        salespersonId: true,
        customer: { select: { name: true } },
      },
    })

    // Build all notification records — only for the booking's salesperson
    const records: { userId: string; type: string; title: string; body: string; bookingId: string }[] = []

    for (const booking of bookings) {
      if (!booking.salespersonId) continue

      const dueDate = new Date(booking.depositDueDate!)
      dueDate.setHours(0, 0, 0, 0)
      const daysUntil = Math.round((dueDate.getTime() - today.getTime()) / 86400000)

      const type =
        daysUntil === 0 ? 'DEPOSIT_DUE_H0' :
        daysUntil === 1 ? 'DEPOSIT_DUE_H1' : 'DEPOSIT_DUE_H2'
      const dayLabel =
        daysUntil === 0 ? 'today!' :
        daysUntil === 1 ? 'tomorrow' : 'in 2 days'

      const title = `Deposit due ${dayLabel}`
      const body  = `${booking.bookingCode} — ${booking.customer.name}. Please follow up with the customer for deposit payment.`

      records.push({ userId: booking.salespersonId, type, title, body, bookingId: booking.id })
    }

    // Query 3: batch upsert — skip already-existing ones
    if (records.length > 0) await db.notification.createMany({ data: records, skipDuplicates: true })

    // Deposit overdue on a booking that already has an invoice — those are no longer
    // auto-cancelled (api/bookings GET), so keep nagging the salesperson once a day until the
    // deposit is paid or Sales cancels it themselves. One row per booking (unique userId+type+
    // bookingId), re-surfaced as unread at most once per DEPOSIT_RENOTIFY_AFTER_MS.
    const overdueBookings = await db.booking.findMany({
      where: {
        status: 'pending',
        depositDueDate: { lt: today },
        salespersonId: { not: null },
        payments: { some: { invoiceGeneratedAt: { not: null }, status: { notIn: ['cancelled', 'rejected'] } } },
      },
      select: { id: true, bookingCode: true, depositDueDate: true, salespersonId: true, customer: { select: { name: true } } },
    })
    let overdueGenerated = 0
    if (overdueBookings.length > 0) {
      const existing = await db.notification.findMany({
        where: { type: 'DEPOSIT_OVERDUE', bookingId: { in: overdueBookings.map(b => b.id) } },
        select: { id: true, userId: true, bookingId: true, createdAt: true },
      })
      const byKey = new Map(existing.map(n => [`${n.userId}|${n.bookingId}`, n]))
      const renotifyCutoff = new Date(Date.now() - DEPOSIT_RENOTIFY_AFTER_MS)
      const pushTo = new Set<string>()
      for (const b of overdueBookings) {
        const due = new Date(b.depositDueDate!)
        due.setHours(0, 0, 0, 0)
        const daysLate = Math.max(1, Math.round((today.getTime() - due.getTime()) / 86400000))
        const title = `🔴 Deposit overdue (${daysLate} ${daysLate === 1 ? 'day' : 'days'})`
        const body = `${b.bookingCode} — ${b.customer.name}. Invoice already sent but the deposit is still unpaid. Follow up with the customer, or cancel the booking if they've dropped out.`
        const prev = byKey.get(`${b.salespersonId}|${b.id}`)
        if (prev && prev.createdAt >= renotifyCutoff) continue
        if (prev) {
          await db.notification.update({ where: { id: prev.id }, data: { title, body, isRead: false, createdAt: new Date() } })
        } else {
          await db.notification.create({ data: { userId: b.salespersonId!, type: 'DEPOSIT_OVERDUE', title, body, bookingId: b.id } })
        }
        pushTo.add(b.salespersonId!)
        overdueGenerated++
      }
      if (pushTo.size > 0) {
        sendPushToUsers(db, [...pushTo], {
          title: 'Deposit overdue',
          body: `${overdueGenerated} ${overdueGenerated === 1 ? 'booking has' : 'bookings have'} an unpaid deposit past its due date.`,
        }).catch(() => {})
      }
    }

    // Purchase requests stuck in DRAFT (submitted but never verified by Purchasing) —
    // nag Purchasing/Admin daily until someone verifies. requestId isn't part of the
    // Notification unique constraint above (that one's keyed on bookingId), so dedup
    // here is manual: skip a PR that already got a reminder within PR_RENOTIFY_AFTER_MS.
    const staleCutoff = new Date(Date.now() - PR_STALE_AFTER_MS)
    const stalePRs = await db.purchaseRequest.findMany({
      where: { status: 'DRAFT', createdAt: { lte: staleCutoff } },
      select: {
        id: true, prNumber: true, createdAt: true, isUrgent: true, division: true,
        requestedByEmployee: { select: { fullName: true } },
        requestedBy: { select: { name: true } },
      },
    })

    let prGenerated = 0
    if (stalePRs.length > 0) {
      const renotifyCutoff = new Date(Date.now() - PR_RENOTIFY_AFTER_MS)
      const alreadyNotified = await db.notification.findMany({
        where: { type: 'PR_VERIFY_REMINDER', requestId: { in: stalePRs.map(pr => pr.id) }, createdAt: { gte: renotifyCutoff } },
        select: { requestId: true },
      })
      const skip = new Set(alreadyNotified.map(n => n.requestId))
      const dueForReminder = stalePRs.filter(pr => !skip.has(pr.id))

      for (const pr of dueForReminder) {
        const daysOld = Math.max(1, Math.floor((Date.now() - pr.createdAt.getTime()) / 86400000))
        const requesterName = pr.requestedByEmployee?.fullName ?? pr.requestedBy.name ?? 'Someone'
        const title = pr.isUrgent
          ? `🔴 Urgent PR not yet verified (${daysOld} ${daysOld === 1 ? 'day' : 'days'})`
          : `PR not yet verified (${daysOld} ${daysOld === 1 ? 'day' : 'days'})`
        const body = `${pr.prNumber} — submitted by ${requesterName}, waiting for verification for ${daysOld} ${daysOld === 1 ? 'day' : 'days'}. Please verify it soon.`
        await notifyPurchasingForRequest(db, pr.division, 'PR_VERIFY_REMINDER', title, body, pr.id)
        prGenerated++
      }
    }

    // Legal documents expiring within DOC_WARNING_DAYS (or already overdue) — nag
    // HR/Admin daily until someone updates the expiry (renews it). Dedup is manual via
    // Notification.legalDocumentId, same reasoning as the PR reminder above.
    const docWarningCutoff = new Date(today)
    docWarningCutoff.setDate(docWarningCutoff.getDate() + DOC_WARNING_DAYS)
    const expiringDocs = await db.legalDocument.findMany({
      where: { expiryDate: { not: null, lte: docWarningCutoff } },
      select: { id: true, name: true, expiryDate: true, legalEntity: { select: { name: true } }, yacht: { select: { name: true } } },
    })

    let docGenerated = 0
    if (expiringDocs.length > 0) {
      const docRenotifyCutoff = new Date(Date.now() - DOC_RENOTIFY_AFTER_MS)
      const alreadyNotifiedDocs = await db.notification.findMany({
        where: { type: 'LEGAL_DOC_EXPIRING', legalDocumentId: { in: expiringDocs.map(d => d.id) }, createdAt: { gte: docRenotifyCutoff } },
        select: { legalDocumentId: true },
      })
      const skipDocs = new Set(alreadyNotifiedDocs.map(n => n.legalDocumentId))
      const dueDocs = expiringDocs.filter(d => !skipDocs.has(d.id))

      if (dueDocs.length > 0) {
        const hrUsers = await db.user.findMany({ where: { role: { in: HR_ROLES as never[] } }, select: { id: true } })
        const docRecords = dueDocs.flatMap(d => {
          const daysLeft = Math.ceil((d.expiryDate!.getTime() - today.getTime()) / 86400000)
          const ownerName = d.legalEntity?.name ?? d.yacht?.name ?? 'Unknown'
          const title = daysLeft < 0
            ? `🔴 Document expired: ${d.name}`
            : daysLeft === 0
              ? `🔴 Document expires today: ${d.name}`
              : `Document expiring in ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}: ${d.name}`
          const body = `${d.name} — ${ownerName}. ${daysLeft < 0 ? `Expired ${Math.abs(daysLeft)} ${Math.abs(daysLeft) === 1 ? 'day' : 'days'} ago.` : `Valid until ${d.expiryDate!.toISOString().slice(0, 10)}.`} Please renew it soon.`
          return hrUsers.map(u => ({ userId: u.id, type: 'LEGAL_DOC_EXPIRING', title, body, legalDocumentId: d.id }))
        })
        await db.notification.createMany({ data: docRecords })
        docGenerated = docRecords.length
        sendPushToUsers(db, [...new Set(docRecords.map(r => r.userId))], {
          title: 'Legal documents expiring or expired',
          body: `${dueDocs.length} ${dueDocs.length === 1 ? 'document needs' : 'documents need'} renewal.`,
        }).catch(() => {})
      }
    }

    return NextResponse.json({ ok: true, generated: records.length, overdueGenerated, prGenerated, docGenerated })
  } catch (error) {
    console.error('Reminder generation failed:', error)
    return NextResponse.json({ error: 'Failed' }, { status: 500 })
  }
}
