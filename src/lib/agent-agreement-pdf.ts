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

function countLines(text: string, font: PDFFont, size: number, width: number) {
  let lines = 1
  let line = ''
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word
    if (line && font.widthOfTextAtSize(next, size) > width) { lines++; line = word } else line = next
  }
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

  const fill = (fieldName: string, value: string | null) => {
    const text = (value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim()
    // Script the font can't draw (e.g. Chinese): leave the field blank and editable, not garbled
    if (!text || [...text].some(c => !supported.has(c.codePointAt(0)!))) return
    const field = form.getTextField(fieldName)
    const box = field.acroField.getWidgets()[0].getRectangle()
    const width = box.width - 6
    let size = 9
    while (size > 7 && font.widthOfTextAtSize(text, size) > width) size -= 0.5
    if (font.widthOfTextAtSize(text, size) > width) {
      // Long address: wrap, shrinking until every line fits the box
      field.enableMultiline()
      while (size > 3.5 && countLines(text, font, size, width) * font.heightAtSize(size) * 1.2 > box.height - 2) size -= 0.25
    }
    field.setText(text)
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
