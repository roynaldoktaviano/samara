// Node-only instrumentation logic, split into its own file per Next.js's
// recommended pattern (see src/instrumentation.ts) so the Node-only imports
// here (Prisma clients, process.on in tenant-db.ts) never get pulled into the
// Edge Runtime's bundle graph — only dynamically imported from a
// NEXT_RUNTIME === 'nodejs' branch.
import { centralDb } from '@/lib/central-db'
import { freshchatMirrorEnabled, freshsalesDisconnected } from '@/lib/freshsales-cutover'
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

  // Task due reminder (src/lib/task-reminder.ts) — bell + push to a task's owner and collaborators
  // at its due time (Sales Pipeline "Add task", My Works tasks with a time). Every minute, every
  // tenant. Production only so a local `next dev` on the same DB doesn't also send;
  // TASK_DUE_REMINDER=off disables it. reminderSentAt makes overlapping runs harmless.
  if (process.env.NODE_ENV === 'production' && process.env.TASK_DUE_REMINDER !== 'off') {
    let reminding = false
    const taskDueTick = async () => {
      if (reminding) return
      reminding = true
      try {
        const { runTaskDueReminders } = await import('@/lib/task-reminder')
        const tenants = await centralDb.tenant.findMany({ where: { isActive: true }, select: { id: true, slug: true, databaseUrl: true } })
        for (const t of tenants) {
          const client = t.databaseUrl === process.env.DATABASE_URL ? db : getTenantDb(t.databaseUrl)
          await runTaskDueReminders(client, t.id).catch(err => console.error(`[scheduler] task due reminder "${t.slug}" failed:`, err))
        }
      } catch (err) {
        console.error('[scheduler] task due reminder tick failed:', err)
      } finally {
        reminding = false
      }
    }
    setInterval(taskDueTick, 60_000)
  }

  // Freshsales archive crawl (src/lib/freshsales-archive.ts) — pulls emails / deal details /
  // timelines into the Freshsales* tables until done. Production only (a local `next dev` on
  // the same DB must not crawl); FRESHSALES_ARCHIVE_SYNC=off disables it. runArchiveCrawl's
  // lease keeps it from running alongside the Mac script, and every tick resumes where the last
  // run stopped, so deploys/restarts just pause it.
  // Off while Freshsales is disconnected (the default since 10 Dec 2026, src/lib/freshsales-cutover.ts).
  if (process.env.NODE_ENV === 'production' && process.env.FRESHSALES_ARCHIVE_SYNC !== 'off' && !freshsalesDisconnected()) {
    let crawling = false
    let lastSkip = ''
    // Logs why a tick did nothing, once per reason, so the server log shows it without spamming
    const skip = (why: string) => { if (why !== lastSkip) console.log(`[freshsales-archive] idle: ${why}`); lastSkip = why }
    const crawlTick = async () => {
      if (crawling) return
      crawling = true
      try {
        const { FreshsalesClient, runArchiveCrawl, archiveCrawlComplete } = await import('@/lib/freshsales-archive')
        const complete = await archiveCrawlComplete(db).catch((e: unknown) => { skip(`archive tables unavailable (${(e as Error)?.message?.slice(0, 120)})`); return null })
        if (complete === null) return
        if (complete) return skip('archive complete')
        const { getTenantSecret } = await import('@/lib/tenant-secrets')
        const tenant = await centralDb.tenant.findFirst({ where: { databaseUrl: process.env.DATABASE_URL }, select: { id: true, slug: true } })
        const apiKey = (tenant && await getTenantSecret(tenant.id, 'freshsalesApiKey')) || process.env.FRESHSALES_API_KEY
        const domain = (tenant && await getTenantSecret(tenant.id, 'freshsalesDomain')) || process.env.FRESHSALES_DOMAIN
        if (!apiKey || !domain) return skip(`no Freshsales credentials (tenant ${tenant ? 'found' : 'not matched to DATABASE_URL'})`)
        const log = (m: string) => console.log(`[freshsales-archive]${m.startsWith(' ') ? '' : ' '}${m}`)
        const fs = new FreshsalesClient(domain, apiKey, log)
        const result = await runArchiveCrawl(db, fs, `server-${process.pid}`, log)
        if (result === 'locked') skip('another process holds the crawl lease')
        else { lastSkip = ''; if (result === 'done') log('crawl complete') }
      } catch (err) {
        console.error('[freshsales-archive] crawl tick failed:', err)
      } finally {
        crawling = false
      }
    }
    setTimeout(crawlTick, 2 * 60_000)
    setInterval(crawlTick, 10 * 60_000)
  }

  // Freshsales → ERP sync (src/lib/freshsales-erp-sync.ts): every 15 min pull what changed in
  // Freshsales and put Lead stage/owner/value + Guest owner back in line with it — Freshsales is
  // the source of truth while sales still work there. Production only; FRESHSALES_ERP_SYNC=off
  // disables it. A lease keeps it from overlapping a manual `scripts/freshsales-erp-sync.ts delta`.
  // Off while Freshsales is disconnected (the default since 10 Dec 2026) — only the Leads source refresh keeps running then.
  // FRESHSALES_ERP_SYNC=create-only (Roy, 4 Dec 2026): the safety net only — people who are in
  // Freshsales but missing from the ERP (a website form the CF7 webhook lost) are added as a Lead +
  // their deals with the Freshsales owner; nothing already in the ERP is changed and the
  // chat-assignee step is skipped. The Freshchat import + mirror still run in create-only (Roy,
  // 5 Dec 2026: "chatnya terputus") — sales still reply from Freshchat on the old Samara number and
  // Meta never echoes those replies to the ERP, so without the mirror the ERP thread only shows the
  // customer's side. The mirror only adds messages (deduped); FRESHCHAT_MIRROR=off skips it.
  if (process.env.NODE_ENV === 'production' && process.env.FRESHSALES_ERP_SYNC !== 'off' && !freshsalesDisconnected()) {
    const createOnly = process.env.FRESHSALES_ERP_SYNC === 'create-only'
    let syncing = false
    // Freshsales deal tasks → ERP (src/lib/freshsales-tasks.ts): hourly, on the open deals (about
    // one request per deal). FRESHSALES_TASK_IMPORT=off skips it.
    let lastTaskImport = 0
    const syncTick = async () => {
      if (syncing) return
      syncing = true
      try {
        const { FreshsalesClient } = await import('@/lib/freshsales-archive')
        const { runFreshsalesErpSync } = await import('@/lib/freshsales-erp-sync')
        const { getTenantSecret } = await import('@/lib/tenant-secrets')
        const tenant = await centralDb.tenant.findFirst({ where: { databaseUrl: process.env.DATABASE_URL }, select: { id: true, slug: true } })
        const apiKey = (tenant && await getTenantSecret(tenant.id, 'freshsalesApiKey')) || process.env.FRESHSALES_API_KEY
        const domain = (tenant && await getTenantSecret(tenant.id, 'freshsalesDomain')) || process.env.FRESHSALES_DOMAIN
        if (!apiKey || !domain) return
        const log = (m: string) => console.log(`[freshsales-erp-sync] ${m.trim()}`)
        const fsClient = new FreshsalesClient(domain, apiKey, log)
        await runFreshsalesErpSync(db, fsClient, `server-${process.pid}`, log, { createOnly, tenantId: tenant?.id ?? null, tenantSlug: tenant?.slug })
        // Read-only Freshchat chat history (WhatsApp / IG / Messenger / web) — new + recently active
        // conversations; needs FRESHCHAT_API_TOKEN + FRESHCHAT_API_URL in the server env.
        if (process.env.FRESHCHAT_MIRROR !== 'off') {
          const { freshchatFromEnv, runFreshchatSync } = await import('@/lib/freshchat-import')
          const fc = freshchatFromEnv(log)
          if (fc) {
            await runFreshchatSync(db, fc, { log })
            // …and copy new messages into the ERP's own WhatsApp / IG / Messenger threads
            const { mirrorFreshchatToErpChats } = await import('@/lib/freshchat-mirror')
            await mirrorFreshchatToErpChats(db, { apply: true, log, tenantId: tenant?.id })
          } else log('freshchat: FRESHCHAT_API_TOKEN / FRESHCHAT_API_URL missing — chats not mirrored')
        }
        // Chats copied from Freshchat are held by their Freshchat assignee (ERP only — never written
        // back). Not in create-only: ERP chat owners are no longer overwritten from Freshchat.
        if (!createOnly) {
          const { syncChatAssigneesFromFreshchat } = await import('@/lib/lead-chat-owner')
          await syncChatAssigneesFromFreshchat(db, log)
        }
        // Re-derive each lead's source (Leads page tabs) now that new chats / details are in.
        const { refreshLeadEntrySources } = await import('@/lib/lead-entry-source')
        const changed = await refreshLeadEntrySources(db)
        if (changed) log(`lead entry source: ${changed} updated`)
        if (process.env.FRESHSALES_TASK_IMPORT !== 'off' && Date.now() - lastTaskImport >= 60 * 60_000) {
          lastTaskImport = Date.now()
          try {
            const { importFreshsalesTasks } = await import('@/lib/freshsales-tasks')
            const t = await importFreshsalesTasks(db, fsClient, { apply: true, scope: 'open', log })
            if (t.created || t.updated || t.deleted) {
              log(`tasks: +${t.created} new, ${t.updated} updated, ${t.deleted} removed (${t.deals} deals, ${t.requests} req)`)
              const { emitTenantEvent } = await import('@/lib/realtime-bus')
              emitTenantEvent(tenant?.id, 'my-works')
            }
          } catch (err) {
            console.error('[freshsales-erp-sync] task import failed:', err)
          }
        }
      } catch (err) {
        console.error('[freshsales-erp-sync] tick failed:', err)
      } finally {
        syncing = false
      }
    }
    setTimeout(syncTick, 4 * 60_000)
    setInterval(syncTick, 15 * 60_000)
  } else if (process.env.NODE_ENV === 'production' && freshsalesDisconnected()) {
    // Disconnected from Freshsales: the Leads source refresh (ERP-only) still runs on its own.
    const entrySourceTick = async () => {
      try {
        const { refreshLeadEntrySources } = await import('@/lib/lead-entry-source')
        const changed = await refreshLeadEntrySources(db)
        if (changed) console.log(`[lead-entry-source] ${changed} updated`)
      } catch (err) {
        console.error('[lead-entry-source] tick failed:', err)
      }
    }
    setTimeout(entrySourceTick, 4 * 60_000)
    setInterval(entrySourceTick, 15 * 60_000)
  }

  // Freshchat chats → ERP while Freshsales is disconnected (Roy, 11 Dec 2026: Messenger from Mark
  // Dwyer never arrived). Freshchat holds the brand Pages' Messenger / IG threads and Meta shows them
  // to the ERP's app in no other way. Every 10 min: find new conversations (Freshsales contacts +
  // timelines → archive only, src/lib/freshchat-discovery.ts), pull their messages, copy them into
  // the ERP threads; new chats get a Lead + owner by the ERP's DM rules (freshchat-mirror.ts).
  // Never creates Leads from Freshsales contacts. FRESHCHAT_MIRROR=off stops it. While Freshsales
  // is connected the 15-min sync above does all of this instead.
  if (process.env.NODE_ENV === 'production' && freshsalesDisconnected() && freshchatMirrorEnabled()) {
    let mirroring = false
    const freshchatTick = async () => {
      if (mirroring) return
      mirroring = true
      try {
        const log = (m: string) => console.log(`[freshchat-mirror] ${m.trim()}`)
        const { freshchatFromEnv, runFreshchatSync } = await import('@/lib/freshchat-import')
        const fc = freshchatFromEnv(log)
        if (!fc) return log('FRESHCHAT_API_TOKEN / FRESHCHAT_API_URL missing — chats not mirrored')
        const { getTenantSecret } = await import('@/lib/tenant-secrets')
        const tenant = await centralDb.tenant.findFirst({ where: { databaseUrl: process.env.DATABASE_URL }, select: { id: true } })
        const apiKey = (tenant && await getTenantSecret(tenant.id, 'freshsalesApiKey')) || process.env.FRESHSALES_API_KEY
        const domain = (tenant && await getTenantSecret(tenant.id, 'freshsalesDomain')) || process.env.FRESHSALES_DOMAIN
        if (apiKey && domain) {
          const { FreshsalesClient } = await import('@/lib/freshsales-archive')
          const { discoverFreshchatViaFreshsales } = await import('@/lib/freshchat-discovery')
          await discoverFreshchatViaFreshsales(db, new FreshsalesClient(domain, apiKey, log), log)
        } else log('no Freshsales credentials — new Freshchat conversations cannot be discovered')
        await runFreshchatSync(db, fc, { log })
        const { mirrorFreshchatToErpChats } = await import('@/lib/freshchat-mirror')
        const counts = await mirrorFreshchatToErpChats(db, { apply: true, log, tenantId: tenant?.id })
        if (Object.keys(counts).length) {
          const { emitTenantEvent } = await import('@/lib/realtime-bus')
          emitTenantEvent(tenant?.id, 'chat')
          emitTenantEvent(tenant?.id, 'leads')
        }
      } catch (err) {
        console.error('[freshchat-mirror] tick failed:', err)
      } finally {
        mirroring = false
      }
    }
    setTimeout(freshchatTick, 3 * 60_000)
    setInterval(freshchatTick, 10 * 60_000)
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

  // Meta Ads stats (src/lib/meta-ads-insights.ts): per-ad daily plays / ThruPlays / watch time / spend of
  // the last 7 days for every tenant's configured ad accounts, + linked campaign channels' spend. Twice a
  // day — Meta keeps revising recent days. Tenants without a Meta Ads token are skipped.
  scheduleDailyAtWita([[3, 30], [14, 30]], 'meta-ads stats sync', async () => {
    await fetch(`http://127.0.0.1:${port}/api/marketing/meta-ads/sync`, { headers: cronHeaders })
  })

  // Google Ads stats (src/lib/google-ads-insights.ts): campaigns, ad groups / asset groups, ads and the
  // daily stats of the last 14 days for every tenant's configured Google Ads accounts. Twice a day,
  // half an hour after Meta — Google keeps adding conversions to recent days. Unconfigured tenants are skipped.
  scheduleDailyAtWita([[4, 0], [15, 0]], 'google-ads stats sync', async () => {
    await fetch(`http://127.0.0.1:${port}/api/marketing/google-ads/sync`, { headers: cronHeaders })
  })

  // Go-live offline feed (parity D, src/lib/ad-offline-feed.ts): ledger + feed sheet (+ a preview
  // of the Meta CAPI events, which the meta-capi/live tick and the 00:00 offline-sheets sync send). Only tenants with googleOfflineFeedSheetId set take part. Same schedule as the
  // box runners it replaces (handover §6): booking writer ~05:45 and stage writer ~06:15 WITA, daily —
  // ahead of the Data Manager imports (06:53 / 06:57 / 17:20, set in Data Manager). One run writes
  // every tab, so both slots rewrite the whole sheet.
  scheduleDailyAtWita([[5, 45], [6, 15]], 'offline-feed sync', async () => {
    await fetch(`http://127.0.0.1:${port}/api/marketing/offline-feed/sync`, { headers: cronHeaders })
  })

  // Website form submits the site itself refused (reCAPTCHA / spam check / validation): the plugin's
  // browser copy (/api/webhooks/form-capture) becomes the lead when no server copy came within 3 min
  // (src/lib/form-capture.ts) — what Freshsales' form tracker did for us before the cutover. Every
  // minute, every tenant; FORM_CAPTURE_RESCUE=off disables it.
  if (process.env.NODE_ENV === 'production' && process.env.FORM_CAPTURE_RESCUE !== 'off') {
    let rescuing = false
    const rescueTick = async () => {
      if (rescuing) return
      rescuing = true
      try {
        const { processFormCaptures } = await import('@/lib/form-capture')
        const tenants = await centralDb.tenant.findMany({ where: { isActive: true }, select: { id: true, slug: true, databaseUrl: true } })
        for (const t of tenants) {
          await processFormCaptures(t.databaseUrl === process.env.DATABASE_URL ? db : getTenantDb(t.databaseUrl), { id: t.id, slug: t.slug })
            .catch(err => console.error(`[scheduler] form-capture rescue (${t.slug}) failed:`, err))
        }
      } catch (err) {
        console.error('[scheduler] form-capture rescue failed:', err)
      } finally {
        rescuing = false
      }
    }
    setTimeout(rescueTick, 60_000)
    setInterval(rescueTick, 60_000)
  }

  // Marketing › Workflows (src/lib/workflow-engine.ts): enrol new people into published workflows and
  // run the steps that are due. Every minute, every tenant, production only; WORKFLOWS_TICK=off disables it.
  if (process.env.NODE_ENV === 'production' && process.env.WORKFLOWS_TICK !== 'off') {
    let running = false
    const workflowsTick = async () => {
      if (running) return
      running = true
      try {
        const { runWorkflowsTick } = await import('@/lib/workflow-engine')
        const tenants = await centralDb.tenant.findMany({ where: { isActive: true }, select: { id: true, slug: true, databaseUrl: true } })
        for (const t of tenants) {
          await runWorkflowsTick(t.databaseUrl === process.env.DATABASE_URL ? db : getTenantDb(t.databaseUrl), t.id)
            .catch(err => {
              if ((err as { code?: string })?.code === 'P2021') return // tenant without the tables yet (scripts/migrate-workflows.ts)
              console.error(`[scheduler] workflows (${t.slug}) failed:`, err)
            })
        }
      } catch (err) {
        console.error('[scheduler] workflows failed:', err)
      } finally {
        running = false
      }
    }
    setTimeout(workflowsTick, 75_000)
    setInterval(workflowsTick, 60_000)
  }

  // Daily website-form report, 09:00 WITA (src/lib/form-leak-report.ts) → bell + push to ADMIN /
  // OWNER: forms the ERP had to save from the browser copy, sites still on the old plugin, and —
  // while Freshsales is connected — its form contacts with no ERP form enquiry. FORM_LEAK_REPORT=off
  // disables it.
  if (process.env.NODE_ENV === 'production' && process.env.FORM_LEAK_REPORT !== 'off') {
    scheduleDailyAtWita([[9, 0]], 'form-leak report', async () => {
      const { runFormLeakReport } = await import('@/lib/form-leak-report')
      await runFormLeakReport(db, console.log, { freshsales: !freshsalesDisconnected() && process.env.FRESHSALES_ERP_SYNC !== 'off' })
    })
  }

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

  // Comments on the brands' own Instagram posts → Marketing › Comments (syncInstagramComments in
  // src/lib/social-comments.ts). Every 10 min the newest 50 posts per brand; once a day (and at
  // boot) every post. Production only; IG_COMMENTS_SYNC=off disables it.
  if (process.env.NODE_ENV === 'production' && process.env.IG_COMMENTS_SYNC !== 'off') {
    let running = false
    let lastFull = 0
    const igCommentsTick = async () => {
      if (running) return
      running = true
      try {
        const { syncInstagramComments } = await import('@/lib/social-comments')
        const full = Date.now() - lastFull > 24 * 60 * 60 * 1000
        const log = (m: string) => console.log(`[ig-comments] ${m}`)
        const tenants = await centralDb.tenant.findMany({ where: { isActive: true }, select: { id: true, databaseUrl: true } })
        for (const t of tenants) {
          await syncInstagramComments(t.databaseUrl === process.env.DATABASE_URL ? db : getTenantDb(t.databaseUrl), t.id, { full, log })
        }
        if (full) lastFull = Date.now()
      } catch (err) {
        console.error('[ig-comments] sync failed:', err)
      } finally {
        running = false
      }
    }
    setTimeout(igCommentsTick, 2 * 60_000)
    setInterval(igCommentsTick, 10 * 60_000)
  }
}
