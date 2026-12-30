import { readFile } from 'fs/promises'
import path from 'path'
import { PDFDocument, PDFRef, type PDFField } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import type { AgentTypeValue } from '@/lib/agent-type'

// The agreements are the official V4.1 PDFs, used as they are: only their own blank form fields
// are filled in, the wording is never touched. To issue a new version, replace the PDF in
// src/templates/agent-agreement and check the field names below (they differ per document).
const TEMPLATE_DIR = path.join(process.cwd(), 'src/templates/agent-agreement')

const TEMPLATES: Record<AgentTypeValue, { file: string; companyField: string; principalSignatureFields: [string, string] }> = {
  COMMISSION_BASED: { file: 'Samara-Yachting-Commissioned-Agent-Agreement-V4.1.pdf', companyField: 'COMPANY NAME', principalSignatureFields: ['Signature1', 'Signature2'] },
  RESELLER: { file: 'Samara-Yachting-Tour-Package-Wholesale-Agreement-V4.1.pdf', companyField: 'undefined', principalSignatureFields: ['signature', 'Signature18'] },
}

// "COMPANY" under Travel Agent on the signature page (same name in both PDFs)
const SIGNATURE_COMPANY_FIELD = 'undefined_10'

// Signature page, one entry per Principal: PT Samara Yacht Management, PT Samara Wisata Bahari
const PRINCIPAL_FIELDS = [
  { signatory: 'undefined_2', name: 'undefined_3', placeDate: 'undefined_5' },
  { signatory: 'undefined_6', name: 'undefined_7', placeDate: 'undefined_9' },
]
// Marc signs for both Principals
const PRINCIPAL_SIGNATORY = { name: 'Marc Christoffel', title: 'Director' }
const SIGNATURE_IMAGE = path.join(process.cwd(), 'public/signature-marc.png')
const SIGNED_IN = 'Denpasar'

const LINE_HEIGHT = 1.2

export interface AgreementAgent {
  name: string
  agentType: AgentTypeValue
  address: string | null
  email: string | null
  country: string | null
}

// Word-wraps using per-character widths (at size 1) measured once. Shaping whole strings with the
// font for every word and size is so slow that a long address blocked the server for minutes.
function wrapText(text: string, widthOf: (s: string) => number, maxWidth: number) {
  const lines: string[] = []
  let line = ''
  for (let word of text.split(' ')) {
    if (line && widthOf(`${line} ${word}`) <= maxWidth) { line += ` ${word}`; continue }
    if (line) lines.push(line)
    // A single word wider than the box (e.g. a URL) is cut across lines
    while (word.length > 1 && widthOf(word) > maxWidth) {
      let end = word.length - 1
      while (end > 1 && widthOf(word.slice(0, end)) > maxWidth) end--
      lines.push(word.slice(0, end))
      word = word.slice(end)
    }
    line = word
  }
  lines.push(line)
  return lines
}

/** signDate: as printed, e.g. "30 December 2026" */
export async function buildAgentAgreementPdf(agent: AgreementAgent, signDate: string) {
  const template = TEMPLATES[agent.agentType]
  const [pdfBytes, fontBytes, signatureBytes] = await Promise.all([
    readFile(path.join(TEMPLATE_DIR, template.file)),
    readFile(path.join(TEMPLATE_DIR, 'Montserrat-Regular.ttf')),
    readFile(SIGNATURE_IMAGE),
  ])
  const doc = await PDFDocument.load(pdfBytes)
  doc.registerFontkit(fontkit)
  const font = await doc.embedFont(fontBytes, { subset: true })
  const supported = new Set(font.getCharacterSet())
  const form = doc.getForm()
  const charWidths = new Map<string, number>()
  const widthOf = (s: string) => {
    let total = 0
    for (const c of s) {
      let w = charWidths.get(c)
      if (w === undefined) { w = font.widthOfTextAtSize(c, 1); charWidths.set(c, w) }
      total += w
    }
    return total
  }

  const fieldPlace = (field: PDFField) => {
    const widget = field.acroField.getWidgets()[0]
    const page = doc.getPages().find(p => p.ref === widget.P())
    if (!page) throw new Error(`Agreement template: no page for field "${field.getName()}"`)
    return { page, box: widget.getRectangle() }
  }

  // form.removeField() throws on these templates: their empty fields have no appearance stream
  const removeField = (field: PDFField) => {
    const { page } = fieldPlace(field)
    const kids = field.acroField.Kids()?.asArray().filter((k): k is PDFRef => k instanceof PDFRef) ?? []
    for (const ref of [field.ref, ...kids]) page.node.removeAnnot(ref)
    form.acroForm.removeField(field.acroField)
  }

  // The value is drawn on the page and the form field removed: PDF viewers redraw field values in
  // their own font (Helvetica), page text always looks like the rest of the document.
  const fill = (fieldName: string, value: string | null) => {
    const text = (value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim()
    // Script the font can't draw (e.g. Chinese): leave the field blank and editable, not garbled
    if (!text || [...text].some(c => !supported.has(c.codePointAt(0)!))) return
    const field = form.getTextField(fieldName)
    const { page, box } = fieldPlace(field)
    const width = box.width - 4
    let size = 9
    while (size > 7 && widthOf(text) * size > width) size -= 0.5
    let lines = [text]
    if (widthOf(text) * size > width) {
      // Long address: wrap, shrinking until every line fits the box
      lines = wrapText(text, widthOf, width / size)
      while (size > 3.5 && lines.length * LINE_HEIGHT * size > box.height - 1) {
        size -= 0.25
        lines = wrapText(text, widthOf, width / size)
      }
    }
    const lastBaseline = box.y + (lines.length > 1 ? 3 : 6)
    lines.forEach((line, i) => {
      page.drawText(line, { x: box.x + 2, y: lastBaseline + (lines.length - 1 - i) * LINE_HEIGHT * size, size, font })
    })
    removeField(field)
  }

  fill(template.companyField, agent.name)
  fill('ADDRESS', agent.address)
  fill('EMAIL', agent.email)
  fill('COUNTRY', agent.country)

  // Signature page
  fill('in', SIGNED_IN)
  fill('on', signDate)
  fill(SIGNATURE_COMPANY_FIELD, agent.name)
  const signature = await doc.embedPng(signatureBytes)
  PRINCIPAL_FIELDS.forEach((fields, i) => {
    fill(fields.signatory, PRINCIPAL_SIGNATORY.title)
    fill(fields.name, PRINCIPAL_SIGNATORY.name)
    fill(fields.placeDate, `${SIGNED_IN}, ${signDate}`)
    const field = form.getSignature(template.principalSignatureFields[i])
    const { page, box } = fieldPlace(field)
    const width = 116
    page.drawImage(signature, { x: box.x + 2, y: box.y + 2, width, height: width * signature.height / signature.width })
    removeField(field)
  })

  return doc.save({ updateFieldAppearances: false })
}
