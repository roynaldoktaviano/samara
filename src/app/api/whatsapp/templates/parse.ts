import { countTemplateParams } from '@/lib/whatsapp-templates'
import type { MetaTemplateContent, TemplateCategory } from '@/lib/whatsapp-template-meta'

export interface TemplateInput { name: string; label: string; language: string; bodyText: string; paramLabels: string[] }

// Validates the admin's template form. `name`/`language` must match Meta exactly (Meta
// template names are lowercase letters, digits and underscores), and there must be one
// param label per {{n}} placeholder in the body so the compose form asks for each value.
export function parseTemplateInput(body: Record<string, unknown>): TemplateInput | { error: string } {
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const label = typeof body.label === 'string' ? body.label.trim() : ''
  const language = typeof body.language === 'string' ? body.language.trim() : ''
  const bodyText = typeof body.bodyText === 'string' ? body.bodyText.trim() : ''
  const rawLabels = Array.isArray(body.paramLabels) ? body.paramLabels : []

  if (!/^[a-z0-9_]+$/.test(name)) return { error: 'Template name must match Meta exactly: lowercase letters, numbers and underscores only' }
  if (!language) return { error: 'Language code is required (e.g. en, en_US, id)' }
  if (!bodyText) return { error: 'Body text is required' }

  const paramCount = countTemplateParams(bodyText)
  const paramLabels = rawLabels.slice(0, paramCount).map((l, i) => (typeof l === 'string' && l.trim()) || `Param {{${i + 1}}}`)
  while (paramLabels.length < paramCount) paramLabels.push(`Param {{${paramLabels.length + 1}}}`)

  return { name, label: label || name, language, bodyText, paramLabels }
}

/** Extra fields Meta needs when the template is created/edited from the ERP. */
export function parseMetaContent(body: Record<string, unknown>, bodyText: string): MetaTemplateContent {
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const category = str(body.category).toUpperCase() as TemplateCategory
  const examples = Array.isArray(body.bodyExamples) ? body.bodyExamples.map(v => (typeof v === 'string' ? v : '')) : []
  return {
    category,
    headerText: str(body.headerText) || null,
    bodyText,
    footerText: str(body.footerText) || null,
    bodyExamples: examples.slice(0, countTemplateParams(bodyText)),
  }
}
