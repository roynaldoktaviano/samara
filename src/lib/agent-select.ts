import type { Prisma } from '@prisma/client'

// What an Agent row may send to the browser from /api/agents/[id] and create/update responses.
// Never the portal password hash (reduced to hasPortalPassword), the calendar token (only the
// calendar-token route hands it out, behind its own access check) or the contract file itself
// (base64 PDF, served by /api/agents/[id]/contract).
export const AGENT_SAFE_SELECT = {
  id: true, name: true, agentType: true, commission: true, commissionOpenTrip: true, commissionPrivateCharter: true, commissionB2B: true,
  isActive: true, createdAt: true,
  country: true, address: true, email: true, whatsapp: true, note: true, website: true, instagram: true, source: true,
  currentCondition: true, contract: true, contractFileName: true,
  calendarActive: true, portalActive: true, portalPasswordHash: true,
  salespersonId: true,
  salesperson: { select: { id: true, name: true } },
  _count: { select: { bookings: true } },
} satisfies Prisma.AgentSelect

type SafeAgentRow = Prisma.AgentGetPayload<{ select: typeof AGENT_SAFE_SELECT }>

export function toSafeAgent({ portalPasswordHash, ...agent }: SafeAgentRow) {
  return { ...agent, hasPortalPassword: !!portalPasswordHash }
}
