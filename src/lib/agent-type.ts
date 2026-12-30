// Agent contract type — Reseller vs Commission Based. Each type will carry its own T&C.
// Mirrors the AgentType enum in prisma/schema.prisma.
export const AGENT_TYPES = ['RESELLER', 'COMMISSION_BASED'] as const
export type AgentTypeValue = (typeof AGENT_TYPES)[number]

export const AGENT_TYPE_LABEL: Record<AgentTypeValue, string> = {
  RESELLER: 'Reseller',
  COMMISSION_BASED: 'Commission Based',
}

export const AGENT_TYPE_DESCRIPTION: Record<AgentTypeValue, string> = {
  RESELLER: 'Buys at a net rate and resells to their own clients',
  COMMISSION_BASED: 'Refers guests and earns a % commission per booking',
}

// The agreement each type signs (PDFs in src/templates/agent-agreement)
export const AGENT_TYPE_AGREEMENT: Record<AgentTypeValue, string> = {
  RESELLER: 'Tour Package Wholesale Agreement',
  COMMISSION_BASED: 'Agent Agreement',
}

export function isAgentType(v: unknown): v is AgentTypeValue {
  return typeof v === 'string' && (AGENT_TYPES as readonly string[]).includes(v)
}
