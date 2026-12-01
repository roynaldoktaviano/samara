// Node-only instrumentation logic, split into its own file per Next.js's
// recommended pattern (see src/instrumentation.ts) so the Node-only imports
// here (Prisma clients, process.on in tenant-db.ts) never get pulled into the
// Edge Runtime's bundle graph — only dynamically imported from a
// NEXT_RUNTIME === 'nodejs' branch.
import { centralDb } from '@/lib/central-db'
import { db } from '@/lib/db'
import { getTenantDb } from '@/lib/tenant-db'

/**
 * A campaign can only be `SENDING` while a `dispatchCampaignEmails` call is
 * actively running in this Node process's memory (see src/lib/marketing.ts).
 * If the process just started, nothing here could possibly still be running —
 * any campaign found in `SENDING` status is necessarily left over from a
 * previous process that died mid-send (e.g. a deploy or restart). Flip those to
 * `PAUSED` so they're clearly resumable from the Email Campaigns list, instead
 * of silently stuck forever in a state the UI treats as "already sent".
 */
async function recoverInterruptedSends() {
  try {
    const tenants = await centralDb.tenant.findMany({ where: { isActive: true }, select: { slug: true, databaseUrl: true } })
    for (const t of tenants) {
      const client = t.databaseUrl === process.env.DATABASE_URL ? db : getTenantDb(t.databaseUrl)
      const stuck = await client.emailCampaign.updateMany({
        where: { status: 'SENDING' },
        data: { status: 'PAUSED' },
      }).catch(() => ({ count: 0 }))
      if (stuck.count > 0) {
        console.log(`[startup-recovery] "${t.slug}": paused ${stuck.count} campaign(s) interrupted by the last restart`)
      }
    }
  } catch (err) {
    console.error('[startup-recovery] failed:', err)
  }
}

const WITA_OFFSET_MS = 8 * 60 * 60 * 1000 // WITA = UTC+8, no daylight saving

/** Ms until the next of the given WITA wall-clock times ([hour, minute]). */
export function msUntilNextWita(times: [number, number][], now = Date.now()): number {
  const wita = new Date(now + WITA_OFFSET_MS)
  let best = Infinity
  for (const [h, m] of times) {
    let at = Date.UTC(wita.getUTCFullYear(), wita.getUTCMonth(), wita.getUTCDate(), h, m) - WITA_OFFSET_MS
    if (at <= now + 1000) at += 24 * 60 * 60 * 1000
    best = Math.min(best, at)
  }
  return best - now
}

/** Runs `fn` every day at fixed WITA times (re-armed after each run, so it never drifts). */
function scheduleDailyAtWita(times: [number, number][], name: string, fn: () => Promise<void>) {
  const arm = () => setTimeout(async () => {
    try { await fn() } catch (err) { console.error(`[scheduler] ${name} failed:`, err) }
    arm()
  }, msUntilNextWita(times))
  arm()
}

export async function startNodeInstrumentation() {
  await recoverInterruptedSends()

  const port = process.env.PORT || 3000
  const cronHeaders = { Authorization: `Bearer ${process.env.CRON_SECRET}` }

  const intervalMs = 10 * 60 * 1000
  setInterval(async () => {
    try {
      await fetch(`http://127.0.0.1:${port}/api/marketing/campaigns/dispatch`, { headers: cronHeaders })
    } catch (err) {
      console.error('[scheduler] dispatch tick failed:', err)
    }
  }, intervalMs)

  // Evaluates every ACTIVE marketing Automation (pre-trip, post-trip, birthday journeys —
  // see src/lib/automations.ts) and sends whatever's newly due. Hourly is plenty since
  // triggers are day-granularity; the enrollment table's unique constraint makes re-running
  // this any number of times a day harmless (never double-emails the same guest).
  const automationsTickIntervalMs = 60 * 60 * 1000
  setInterval(async () => {
    try {
      await fetch(`http://127.0.0.1:${port}/api/marketing/automations/tick`, { headers: cronHeaders })
    } catch (err) {
      console.error('[scheduler] automations tick failed:', err)
    }
  }, automationsTickIntervalMs)

  // Nags a PO's creator once it's gone 3 days with no movement, and escalates to
  // their manager at 5 days — see src/lib/purchasing/stagnantPOCheck.ts. A few times a
  // day is plenty since the thresholds are day-granularity, and the endpoint's own
  // dedup (renotify window / escalate-once-per-stall) makes re-running it harmless.
  const poStagnantCheckIntervalMs = 3 * 60 * 60 * 1000
  setInterval(async () => {
    try {
      await fetch(`http://127.0.0.1:${port}/api/purchasing/orders/stagnant-check`, { headers: cronHeaders })
    } catch (err) {
      console.error('[scheduler] PO stagnant check tick failed:', err)
    }
  }, poStagnantCheckIntervalMs)

  // Moves Sales Pipeline leads to the next rep after 24h without follow-up — see
  // src/lib/lead-stagnant.ts. Every 10 minutes so a lead moves within ~10 min of hitting
  // 24h; the clock restarts on every hand-over, so re-running it is harmless.
  // Only scheduled when LEAD_STAGNANT_CHECK=on (see LEAD_STAGNANT_ENABLED).
  const leadStagnantCheckIntervalMs = 10 * 60 * 1000
  if (process.env.LEAD_STAGNANT_CHECK === 'on') setInterval(async () => {
    try {
      await fetch(`http://127.0.0.1:${port}/api/leads/stagnant-check`, { headers: cronHeaders })
    } catch (err) {
      console.error('[scheduler] lead stagnant check tick failed:', err)
    }
  }, leadStagnantCheckIntervalMs)

  // Sales Pipeline "follow-up due" reminder — tells a lead's owner when the customer has been
  // silent FOLLOW_UP_DUE_DAYS after our last message (src/lib/lead-stage-auto.ts). Called directly
  // rather than through a cron route (those sit behind the login middleware). Production only so
  // a local `next dev` on the same DB doesn't also remind; LEAD_FOLLOWUP_REMINDER=off disables it.
  // followUpRemindedAt makes re-running it harmless.
  if (process.env.NODE_ENV === 'production' && process.env.LEAD_FOLLOWUP_REMINDER !== 'off') {
    const followUpTick = async () => {
      try {
        const { runLeadFollowUpReminders } = await import('@/lib/lead-stage-auto')
        const tenants = await centralDb.tenant.findMany({ where: { isActive: true }, select: { slug: true, databaseUrl: true } })
        for (const t of tenants) {
          const client = t.databaseUrl === process.env.DATABASE_URL ? db : getTenantDb(t.databaseUrl)
          await runLeadFollowUpReminders(client).catch(err => console.error(`[scheduler] lead follow-up reminder "${t.slug}" failed:`, err))
        }
      } catch (err) {
        console.error('[scheduler] lead follow-up reminder tick failed:', err)
      }
    }
    setTimeout(followUpTick, 5 * 60_000)
    setInterval(followUpTick, 60 * 60 * 1000)
  }

  // Freshsales / Freshchat were disconnected on 2026-12-01 (src/lib/freshsales-cutover.ts): the
  // archive crawl, the 15-min Freshsales → ERP sync, the Freshchat import/mirror and the
  // Freshchat-assignee chat sync no longer run. Only the ERP-side Leads source refresh stays.
  if (process.env.NODE_ENV === 'production') {
    let refreshing = false
    const entrySourceTick = async () => {
      if (refreshing) return
      refreshing = true
      try {
        const { refreshLeadEntrySources } = await import('@/lib/lead-entry-source')
        const changed = await refreshLeadEntrySources(db)
        if (changed) console.log(`[lead-entry-source] ${changed} updated`)
      } catch (err) {
        console.error('[lead-entry-source] tick failed:', err)
      } finally {
        refreshing = false
      }
    }
    setTimeout(entrySourceTick, 4 * 60_000)
    setInterval(entrySourceTick, 15 * 60_000)
  }

  // Creates the next copy of weekly/monthly/yearly My Works tasks once their date arrives —
  // see spawnRecurringTodos in src/lib/todo.ts. Hourly is plenty for day-granularity dates, and
  // the per-series claim makes re-running it harmless.
  const myWorksRecurringIntervalMs = 60 * 60 * 1000
  setInterval(async () => {
    try {
      await fetch(`http://127.0.0.1:${port}/api/my-works/recurring-tick`, { headers: cronHeaders })
    } catch (err) {
      console.error('[scheduler] my-works recurring tick failed:', err)
    }
  }, myWorksRecurringIntervalMs)

  // Rebuilds the Google Ads offline-conversion Google Sheet — full-refresh/idempotent (see
  // rebuildGoogleAdsConversionsSheet), so running this more often than Google Ads actually
  // reads the sheet is harmless. A few hours' cadence is enough for same-day attribution.
  const googleAdsSyncIntervalMs = 3 * 60 * 60 * 1000
  setInterval(async () => {
    try {
      await fetch(`http://127.0.0.1:${port}/api/marketing/google-ads-conversions/sync`, { headers: cronHeaders })
    } catch (err) {
      console.error('[scheduler] google-ads-conversions sync tick failed:', err)
    }
  }, googleAdsSyncIntervalMs)

  // Meta Conversions API, live: every minute, AC / Invoice / Purchase of the deals whose stage just
  // changed go straight to the brand's Meta dataset (src/app/api/marketing/meta-capi/live). Only when
  // META_CAPI_ENABLED=1; a tick never overlaps the previous one.
  if (process.env.META_CAPI_ENABLED === '1') {
    let metaCapiBusy = false
    setInterval(async () => {
      if (metaCapiBusy) return
      metaCapiBusy = true
      try {
        await fetch(`http://127.0.0.1:${port}/api/marketing/meta-capi/live`, { headers: cronHeaders })
      } catch (err) {
        console.error('[scheduler] meta-capi live tick failed:', err)
      } finally { metaCapiBusy = false }
    }, 60_000)
  }

  // Go-live offline feed (parity D, src/lib/ad-offline-feed.ts): ledger + feed sheet (+ a preview
  // of the Meta CAPI events, which the meta-capi/live tick and the 00:00 offline-sheets sync send). Only tenants with googleOfflineFeedSheetId set take part. Same schedule as the
  // box runners it replaces (handover §6): booking writer ~05:45 and stage writer ~06:15 WITA, daily —
  // ahead of the Data Manager imports (06:53 / 06:57 / 17:20, set in Data Manager). One run writes
  // every tab, so both slots rewrite the whole sheet.
  scheduleDailyAtWita([[5, 45], [6, 15]], 'offline-feed sync', async () => {
    await fetch(`http://127.0.0.1:${port}/api/marketing/offline-feed/sync`, { headers: cronHeaders })
  })

  // ERP → company-Drive offline-conversion sheets (Stages + Booking, src/lib/ad-offline-sheets.ts):
  // append-only, daily 00:00 WITA, ahead of the Data Manager pulls at 01:00–03:00. Writes only when
  // OFFLINE_SHEETS_ENABLED=1 (switched on after Jay has checked the test rows).
  scheduleDailyAtWita([[0, 0]], 'offline-sheets sync', async () => {
    await fetch(`http://127.0.0.1:${port}/api/marketing/offline-sheets/sync`, { headers: cronHeaders })
  })

  // Instagram Login tokens live 60 days — extend any within 15 days of expiry, per tenant
  // (see refreshIgLoginTokens in src/lib/instagram-login.ts). Daily, plus once at boot so a
  // server that's been down a while catches up.
  const igLoginRefresh = async () => {
    try {
      const { refreshIgLoginTokens } = await import('@/lib/instagram-login')
      const tenants = await centralDb.tenant.findMany({ where: { isActive: true }, select: { id: true } })
      for (const t of tenants) await refreshIgLoginTokens(t.id)
    } catch (err) {
      console.error('[scheduler] instagram login token refresh failed:', err)
    }
  }
  setTimeout(igLoginRefresh, 60_000)
  setInterval(igLoginRefresh, 24 * 60 * 60 * 1000)

  // Facebook Messenger DMs, pulled from each brand Page every 15s — Meta doesn't deliver
  // Page messaging webhooks yet (see src/lib/messenger-sync.ts). Production only, so a local
  // `next dev` on the same DB doesn't also poll; MESSENGER_SYNC=off disables it.
  if (process.env.NODE_ENV === 'production' && process.env.MESSENGER_SYNC !== 'off') {
    let syncing = false
    const messengerTick = async () => {
      if (syncing) return
      syncing = true
      try {
        const { syncMessengerForTenant } = await import('@/lib/messenger-sync')
        const tenants = await centralDb.tenant.findMany({ where: { isActive: true }, select: { id: true, databaseUrl: true } })
        for (const t of tenants) {
          await syncMessengerForTenant(t.databaseUrl === process.env.DATABASE_URL ? db : getTenantDb(t.databaseUrl), t.id)
        }
      } catch (err) {
        console.error('[scheduler] messenger sync failed:', err)
      } finally {
        syncing = false
      }
    }
    // 15s keeps incoming Messenger DMs close to real time: one Graph call per Page per tick
    // (~240/h per Page), well inside Meta's Page rate limit. `syncing` skips overlapping ticks.
    setTimeout(messengerTick, 30_000)
    setInterval(messengerTick, Number(process.env.MESSENGER_SYNC_INTERVAL_MS) || 15_000)
  }
}
