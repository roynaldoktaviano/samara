/**
 * Freshsales / Freshchat cutover (Roy, 1 Dec 2026: "putus sambungan antara ERP dan Freshsales,
 * aku mau migrasi ke ERP"). From this date the ERP is the sales system of record: nothing is
 * pulled from Freshsales or Freshchat any more, so ERP owners / stages / chats are never
 * overwritten again. The Freshsales* / Freshchat* tables stay as a read-only archive (history
 * panels, Freshchat chip, Freshsales Archive menu, attribution reports keep working on them).
 *
 * Every entry point that talks to the Freshsales / Freshchat API, or replays their data onto
 * ERP records, calls assertFreshsalesConnected(). A one-off manual run can still be forced with
 * FRESHSALES_CUTOVER_OVERRIDE=1 in the environment of that single command.
 */
export const FRESHSALES_DISCONNECTED_AT = '2026-12-01'

export const FRESHSALES_DISCONNECTED_MESSAGE =
  `Freshsales/Freshchat were disconnected from the ERP on ${FRESHSALES_DISCONNECTED_AT} — the ERP is now the system of record.`

export function freshsalesDisconnected(): boolean {
  return process.env.FRESHSALES_CUTOVER_OVERRIDE !== '1'
}

export function assertFreshsalesConnected(): void {
  if (freshsalesDisconnected()) throw new Error(FRESHSALES_DISCONNECTED_MESSAGE)
}
