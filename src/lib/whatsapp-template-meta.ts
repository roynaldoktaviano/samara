import { getTenantSecret } from '@/lib/tenant-secrets'
import { chatRole, roleMatches } from '@/lib/role-utils'
import { WHATSAPP_BRAND_SECRET_KEYS, WHATSAPP_GRAPH_VERSION, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { countTemplateParams } from '@/lib/whatsapp-templates'

// Creating / editing / deleting WhatsApp Message Templates on Meta straight from the ERP
// (Chat › WhatsApp Templates). Uses the same per-brand WABA id + token as the template
// Sync, i.e. the token's whatsapp_business_management permission.
//
// Scope on purpose: TEXT header (no variables), BODY with positional {{n}} params, FOOTER.
// No media headers / buttons — sendWhatsappTemplateMessage only fills body params, so
// anything else would get approved by Meta but fail to send from the ERP.

const GRAPH = `https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION}`

/** ADMIN (+ chat admins like MARKETING_DIRECTOR) and Marketing write and submit templates. */
export function canManageWhatsappTemplates(role: string | null | undefined): boolean {
  return chatRole(role) === 'ADMIN' || roleMatches(role, ['ADMIN', 'MARKETING'])
}

export const TEMPLATE_CATEGORIES = ['MARKETING', 'UTILITY'] as const
export type TemplateCategory = typeof TEMPLATE_CATEGORIES[number]

/** Statuses Meta reports; only APPROVED templates can be sent. */
export type TemplateStatus = 'APPROVED' | 'PENDING' | 'REJECTED' | 'PAUSED' | 'DISABLED' | 'IN_APPEAL' | 'PENDING_DELETION' | 'DELETED' | 'LIMIT_EXCEEDED'

export interface MetaTemplateContent {
  category: TemplateCategory
  headerText: string | null
  bodyText: string
  footerText: string | null
  bodyExamples: string[]
}

export interface MetaComponent { type: string; format?: string; text?: string; buttons?: { type: string; url?: string }[] }
export interface MetaTemplate {
  id: string
  name: string
  language: string
  status: string
  category?: string
  rejected_reason?: string
  components?: MetaComponent[]
}

/**
 * Meta's own submission rules, checked up front so Marketing sees a clear message instead of
 * a cryptic Graph error (or a rejection a day later).
 */
export function validateTemplateContent(c: MetaTemplateContent): string | null {
  if (!TEMPLATE_CATEGORIES.includes(c.category)) return 'Pick a category: Marketing or Utility'
  if (c.bodyText.length > 1024) return 'Message body can be at most 1024 characters'
  if (/\{\{\s*[^}\d\s][^}]*\}\}/.test(c.bodyText)) return 'Use numbered variables only: {{1}}, {{2}}, …'
  const nums = [...c.bodyText.matchAll(/\{\{(\d+)\}\}/g)].map(m => Number(m[1]))
  const n = countTemplateParams(c.bodyText)
  for (let i = 1; i <= n; i++) if (!nums.includes(i)) return `Variables must be numbered in order without gaps — {{${i}}} is missing`
  const trimmed = c.bodyText.trim()
  if (n > 0 && (/^\{\{\d+\}\}/.test(trimmed) || /\{\{\d+\}\}$/.test(trimmed))) {
    return 'Meta does not allow the message to start or end with a variable — add some text before/after it'
  }
  if (/\{\{\d+\}\}\s*\{\{\d+\}\}/.test(c.bodyText)) return 'Two variables cannot be next to each other — put text between them'
  if (c.bodyExamples.length < n || c.bodyExamples.slice(0, n).some(v => !v.trim())) {
    return 'Give a sample value for every variable — Meta reviews the message with them filled in'
  }
  if (c.headerText) {
    if (c.headerText.length > 60) return 'Header can be at most 60 characters'
    if (/\{\{/.test(c.headerText)) return 'The header cannot contain variables'
  }
  if (c.footerText) {
    if (c.footerText.length > 60) return 'Footer can be at most 60 characters'
    if (/\{\{/.test(c.footerText)) return 'The footer cannot contain variables'
  }
  return null
}

function components(c: MetaTemplateContent) {
  const n = countTemplateParams(c.bodyText)
  return [
    ...(c.headerText ? [{ type: 'HEADER', format: 'TEXT', text: c.headerText }] : []),
    { type: 'BODY', text: c.bodyText, ...(n > 0 ? { example: { body_text: [c.bodyExamples.slice(0, n).map(v => v.trim())] } } : {}) },
    ...(c.footerText ? [{ type: 'FOOTER', text: c.footerText }] : []),
  ]
}

export type MetaResult<T> = { ok: true; data: T } | { ok: false; error: string }

async function graph<T>(url: string, token: string, init?: { method?: string; body?: unknown }): Promise<MetaResult<T>> {
  try {
    const res = await fetch(url, {
      method: init?.method ?? 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
      ...(init?.body ? { body: JSON.stringify(init.body) } : {}),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      const e = data?.error ?? {}
      // error_user_msg is Meta's human-readable reason (e.g. "name already exists"); prefer it.
      const msg = [e.error_user_title, e.error_user_msg].filter(Boolean).join(': ') || e.message || `Meta returned ${res.status}`
      return { ok: false, error: `Meta: ${msg}` }
    }
    return { ok: true, data: data as T }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Failed to reach Meta' }
  }
}

export async function brandWabaCredentials(tenantId: string, brand: WhatsappBrand): Promise<MetaResult<{ wabaId: string; apiToken: string }>> {
  const keys = WHATSAPP_BRAND_SECRET_KEYS[brand]
  const [wabaId, apiToken] = await Promise.all([getTenantSecret(tenantId, keys.wabaId), getTenantSecret(tenantId, keys.apiToken)])
  if (!wabaId || !apiToken) {
    return { ok: false, error: 'WhatsApp Business Account ID and API Token must be set for this brand in Super Admin > tenant secrets' }
  }
  return { ok: true, data: { wabaId, apiToken } }
}

export function createMetaTemplate(wabaId: string, token: string, name: string, language: string, c: MetaTemplateContent) {
  return graph<{ id: string; status: string; category: string }>(`${GRAPH}/${wabaId}/message_templates`, token, {
    method: 'POST',
    body: { name, language, category: c.category, components: components(c) },
  })
}

/** Meta only allows editing APPROVED / REJECTED / PAUSED templates; an edit sends it back to review. */
export function editMetaTemplate(templateId: string, token: string, c: MetaTemplateContent) {
  return graph<{ success: boolean }>(`${GRAPH}/${templateId}`, token, {
    method: 'POST',
    body: { category: c.category, components: components(c) },
  })
}

/** Deletes one language of a template (hsm_id + name). The name can't be reused for 30 days. */
export function deleteMetaTemplate(wabaId: string, token: string, templateId: string, name: string) {
  const qs = new URLSearchParams({ hsm_id: templateId, name })
  return graph<{ success: boolean }>(`${GRAPH}/${wabaId}/message_templates?${qs}`, token, { method: 'DELETE' })
}

export async function listMetaTemplates(wabaId: string, token: string): Promise<MetaResult<MetaTemplate[]>> {
  const out: MetaTemplate[] = []
  let url: string | null = `${GRAPH}/${wabaId}/message_templates?fields=id,name,language,status,category,rejected_reason,components&limit=100`
  while (url) {
    const page: MetaResult<{ data?: MetaTemplate[]; paging?: { next?: string } }> = await graph(url, token)
    if (!page.ok) return page
    out.push(...(page.data.data ?? []))
    url = page.data.paging?.next ?? null
  }
  return { ok: true, data: out }
}
