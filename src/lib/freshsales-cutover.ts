/**
 * Freshsales / Freshchat connection switch.
 *
 * DISCONNECTED by default (Roy, 10 Dec 2026: "aku mau putuskan konektifitas dengan freshsales").
 * The 15-min Freshsales → ERP sync kept creating sales Leads out of lead-magnet sign-ups (the
 * website form also lands in Freshsales, and the create-only sync then added it to the ERP as a
 * Lead) — lead magnets are subscribers, not sales leads. While disconnected:
 *   - the Freshsales → ERP sync, the archive crawl, the Freshsales task sync and the
 *     Freshchat-assignee chat sync do not run (the Freshchat chat mirror does, on its own switch
 *     since 11 Dec 2026 — see freshchatMirrorEnabled below),
 *   - the live import routes answer 410 and the sync scripts refuse to write,
 * so ERP owners / stages / chats / leads are never written from Freshsales again. The
 * Freshsales* / Freshchat* tables stay as a read-only archive (Freshsales History card).
 *
 * History: disconnected 2026-12-01, reconnected the same day ("jangan di putus dulu, sambungin
 * lagi"), disconnected again 2026-12-10. To reconnect without a code change:
 *
 *   FRESHSALES_DISCONNECTED=0   in the server .env (cp to .next/standalone/.env + pm2 restart)
 */
export const FRESHSALES_DISCONNECTED_MESSAGE =
  'Freshsales/Freshchat are disconnected from the ERP — the ERP is the system of record. Set FRESHSALES_DISCONNECTED=0 to reconnect.'

export function freshsalesDisconnected(): boolean {
  return process.env.FRESHSALES_DISCONNECTED !== '0'
}

export function assertFreshsalesConnected(): void {
  if (freshsalesDisconnected()) throw new Error(FRESHSALES_DISCONNECTED_MESSAGE)
}

/**
 * Freshchat chats → ERP chats runs on its own switch, also while Freshsales is disconnected
 * (Roy, 11 Dec 2026: Messenger from "Mark Dwyer" never reached the ERP). Freshchat holds the
 * Messenger / IG threads of the brand Pages, and Meta shows those to the ERP's own app neither by
 * webhook nor in the Conversations API, so the mirror is the only way they get in. What runs:
 * new-conversation discovery (reads Freshsales contacts + timelines into the archive tables
 * only, src/lib/freshchat-discovery.ts), the Freshchat import and the mirror into ERP threads.
 * It never creates Leads from Freshsales contacts (the lead-magnet problem of 10 Dec), only from
 * chats, by the ERP's own DM rules. FRESHCHAT_MIRROR=off stops it.
 */
export const FRESHCHAT_MIRROR_OFF_MESSAGE = 'The Freshchat chat mirror is switched off (FRESHCHAT_MIRROR=off).'

export function freshchatMirrorEnabled(): boolean {
  return process.env.FRESHCHAT_MIRROR !== 'off'
}

export function assertFreshchatMirrorEnabled(): void {
  if (!freshchatMirrorEnabled()) throw new Error(FRESHCHAT_MIRROR_OFF_MESSAGE)
}
