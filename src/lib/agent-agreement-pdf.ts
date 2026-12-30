import { readFile } from 'fs/promises'
import path from 'path'
import { PDFDocument, type PDFFont } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import type { AgentTypeValue } from '@/lib/agent-type'

// The agreements are the official V4.1 PDFs, used as they are: only their own blank form fields
// are filled in, the wording is never touched. To issue a new version, replace the PDF in
// src/templates/agent-agreement and check the field names below (they differ per document).
const TEMPLATE_DIR = path.join(process.cwd(), 'src/templates/agent-agreement')

const TEMPLATES: Record<AgentTypeValue, { file: string; companyField: string }> = {
  COMMISSION_BASED: { file: 'Samara-Yachting-Commissioned-Agent-Agreement-V4.1.pdf', companyField: 'COMPANY NAME' },
  RESELLER: { file: 'Samara-Yachting-Tour-Package-Wholesale-Agreement-V4.1.pdf', companyField: 'undefined' },
}

// "COMPANY" under Travel Agent on the signature page (same name in both PDFs)
const SIGNATURE_COMPANY_FIELD = 'undefined_10'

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

export async function buildAgentAgreementPdf(agent: AgreementAgent) {
  const template = TEMPLATES[agent.agentType]
  const [pdfBytes, fontBytes] = await Promise.all([
    readFile(path.join(TEMPLATE_DIR, template.file)),
    readFile(path.join(TEMPLATE_DIR, 'Montserrat-Regular.ttf')),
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

  const fill = (fieldName: string, value: string | null) => {
    const text = (value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim()
    // Script the font can't draw (e.g. Chinese): leave the field blank and editable, not garbled
    if (!text || [...text].some(c => !supported.has(c.codePointAt(0)!))) return
    const field = form.getTextField(fieldName)
    const box = field.acroField.getWidgets()[0].getRectangle()
    const width = box.width - 6
    let size = 9
    while (size > 7 && widthOf(text) * size > width) size -= 0.5
    let lines = [text]
    if (widthOf(text) * size > width) {
      // Long address: wrap, shrinking until every line fits the box
      field.enableMultiline()
      const lineHeight = font.heightAtSize(1) * 1.2
      lines = wrapText(text, widthOf, width / size)
      while (size > 3.5 && lines.length * lineHeight * size > box.height - 2) {
        size -= 0.25
        lines = wrapText(text, widthOf, width / size)
      }
    }
    // Explicit line breaks, so pdf-lib doesn't have to search for them itself (also very slow)
    field.setText(lines.join('\n'))
    field.setFontSize(size)
    field.updateAppearances(font)
    field.enableReadOnly()
  }

  fill(template.companyField, agent.name)
  fill('ADDRESS', agent.address)
  fill('EMAIL', agent.email)
  fill('COUNTRY', agent.country)
  fill(SIGNATURE_COMPANY_FIELD, agent.name)

  return doc.save({ updateFieldAppearances: false })
}
