/**
 * Gives a Postgres URL Prisma's connect_timeout (seconds; Prisma's default is 5) unless it already sets one.
 * Neon's compute can take longer than 5s to wake from suspend / come back from a restart, which surfaced as
 * "Can't reach database server" (P1001). Applied only where a PrismaClient is built — never to the URL
 * strings themselves: tenant.databaseUrl is compared with process.env.DATABASE_URL verbatim to find the
 * main tenant, so env and central DB stay as they are.
 */
export function withConnectTimeout(url: string, seconds?: number): string
export function withConnectTimeout(url: string | undefined, seconds?: number): string | undefined
export function withConnectTimeout(url: string | undefined, seconds = 15) {
  if (!url || /[?&]connect_timeout=/.test(url)) return url
  return `${url}${url.includes('?') ? '&' : '?'}connect_timeout=${seconds}`
}
