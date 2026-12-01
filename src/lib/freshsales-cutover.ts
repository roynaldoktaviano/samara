/**
 * Freshsales / Freshchat connection switch.
 *
 * Connected by default: the 15-min Freshsales → ERP sync, the archive crawl, the Freshchat
 * import/mirror and the Freshchat-assignee chat sync all run (Freshsales = source of truth while
 * sales still work there). Roy disconnected it on 2026-12-01 and asked to reconnect the same day
 * ("jangan di putus dulu, sambungin lagi"), so the cutover is now a flag, not a code change:
 *
 *   FRESHSALES_DISCONNECTED=1   in the server .env (cp to .next/standalone/.env + pm2 restart)
 *
 * stops every job above, makes the live import routes answer 410 and makes the sync scripts
 * refuse to write — ERP owners / stages / chats are then never overwritten again. The
 * Freshsales* / Freshchat* tables stay as a read-only archive either way.
 */
export const FRESHSALES_DISCONNECTED_MESSAGE =
  'Freshsales/Freshchat are disconnected from the ERP (FRESHSALES_DISCONNECTED=1) — the ERP is the system of record.'

export function freshsalesDisconnected(): boolean {
  return process.env.FRESHSALES_DISCONNECTED === '1'
}

export function assertFreshsalesConnected(): void {
  if (freshsalesDisconnected()) throw new Error(FRESHSALES_DISCONNECTED_MESSAGE)
}
