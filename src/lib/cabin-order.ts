// Cabins are named after islands and are always listed in this fixed order
// (ERP, public calendar, agent portal). Unknown names go last, A–Z.
const CABIN_ORDER = ['kelor', 'kanawa', 'padar', 'rinca', 'komodo']

function cabinRank(name: string): number {
  const n = name.toLowerCase()
  const i = CABIN_ORDER.findIndex(k => n.includes(k))
  return i === -1 ? CABIN_ORDER.length : i
}

export function sortCabins<T extends { name: string }>(cabins: T[]): T[] {
  return [...cabins].sort((a, b) => cabinRank(a.name) - cabinRank(b.name) || a.name.localeCompare(b.name))
}
