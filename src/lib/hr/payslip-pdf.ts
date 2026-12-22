import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import PDFDocument from 'pdfkit'
import { terbilang } from '@/lib/terbilang'
import { HR_SIGNATURE_PNG_BASE64 } from '@/lib/hr-signature.server'
import type { PayslipDetail } from '@/lib/hr/payslip-detail'

// Server-side PDF of one payslip, for emailing (HR › Payroll › Email Payslips). Mirrors the
// layout of the print page (src/app/print/payslip/[entryId]/page.tsx) at its own scale: that
// page is 210mm = 794px wide, so every px there is 0.75pt here. Change both together.

export interface PayslipCompany { name: string; address: string; phone: string; email: string }

const GOLD = '#a08a56'
const DARK = '#252d3b'
const LINE = '#d9dee5'
const SOFT = '#f4f6f9'
const MUTED = '#5f6b7d'
const INK = '#1f2937'
const STRONG = '#111827'
const BODY = '#374151'
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

const PX = 0.75
const PAGE_W = 595.28, PAGE_H = 841.89
const L = 18 * 2.8346, R = PAGE_W - 18 * 2.8346, W = R - L
const TOP = 13 * 2.8346, BOTTOM = PAGE_H - 10 * 2.8346

const num = (n: number) => new Intl.NumberFormat('id-ID').format(Math.round(n))
const money = (n: number) => 'Rp ' + num(n)
const fmtDate = (d: string | Date) => new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC' })
const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`

interface Line { label: string; sub?: string; value: number }
type Doc = InstanceType<typeof PDFDocument>
type Font = 'Helvetica' | 'Helvetica-Bold' | 'Helvetica-Oblique'

let logoCache: Buffer | null | undefined
function logo(): Buffer | null {
  if (logoCache !== undefined) return logoCache
  try { logoCache = fs.readFileSync(path.join(process.cwd(), 'public/brand/samara-yachting-logo-dark.png')) } catch { logoCache = null }
  return logoCache
}

export function payslipFileName(d: PayslipDetail): string {
  const { year, month } = d.payrollPeriod
  const name = d.fullNameSnap.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')
  return `Payslip-${year}-${String(month).padStart(2, '0')}-${name}.pdf`
}

/**
 * Emailed payslips open with the employee's date of birth as DDMMYYYY (user's call,
 * 2026-12-22). Birth dates are stored at UTC midnight, so the UTC parts are the calendar day.
 */
export function payslipPdfPassword(birthDate: Date | null | undefined): string | null {
  if (!birthDate) return null
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(birthDate.getUTCDate())}${p(birthDate.getUTCMonth() + 1)}${birthDate.getUTCFullYear()}`
}

export async function renderPayslipPdf(d: PayslipDetail, company: PayslipCompany, opts: { password?: string | null } = {}): Promise<Buffer> {
  const doc = new PDFDocument({
    // AES-128 (PDF 1.7) opens in every common viewer, phones included. The owner password is
    // random — nobody needs it; it only stops readers from lifting the copy/edit restrictions.
    ...(opts.password ? {
      pdfVersion: '1.7' as const,
      userPassword: opts.password,
      ownerPassword: crypto.randomBytes(24).toString('hex'),
      permissions: { printing: 'highResolution' as const, copying: false, modifying: false, annotating: false },
    } : {}),
    size: 'A4',
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
    info: { Title: `Payslip ${MONTH_NAMES[d.payrollPeriod.month - 1]} ${d.payrollPeriod.year} — ${d.fullNameSnap}`, Author: company.name },
  })
  const chunks: Buffer[] = []
  doc.on('data', (c: Buffer) => chunks.push(c))
  const done = new Promise<Buffer>((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject) })

  draw(doc, d, company)
  doc.end()
  return done
}

function draw(doc: Doc, d: PayslipDetail, co: PayslipCompany) {
  const set = (font: Font, sizePx: number, color: string) => doc.font(font).fontSize(sizePx * PX).fillColor(color)
  const text = (s: string, x: number, y: number, o: PDFKit.Mixins.TextOptions = {}) => { doc.text(s, x, y, { lineBreak: true, ...o }); return doc.y }
  const hline = (x1: number, x2: number, y: number, color = LINE, w = 0.75) => doc.save().moveTo(x1, y).lineTo(x2, y).lineWidth(w).strokeColor(color).stroke().restore()
  const vline = (x: number, y1: number, y2: number, color = LINE) => doc.save().moveTo(x, y1).lineTo(x, y2).lineWidth(0.75).strokeColor(color).stroke().restore()
  const fillRect = (x: number, y: number, w: number, h: number, color: string) => doc.save().rect(x, y, w, h).fill(color).restore()
  const strokeRect = (x: number, y: number, w: number, h: number) => doc.save().rect(x, y, w, h).lineWidth(0.75).strokeColor(LINE).stroke().restore()
  // Runs of differently-styled text on one line, right-aligned to `right`.
  const richRight = (parts: [string, Font, string][], sizePx: number, right: number, y: number) => {
    const widths = parts.map(([s, f]) => doc.font(f).fontSize(sizePx * PX).widthOfString(s))
    let x = right - widths.reduce((a, b) => a + b, 0)
    parts.forEach(([s, f, c], i) => { set(f, sizePx, c); doc.text(s, x, y, { lineBreak: false }); x += widths[i] })
  }

  const { year, month, payDate } = d.payrollPeriod
  const att = d.attendanceSummary
  const mealDays = d.mealRate > 0 ? Math.round(d.mealAllowance / d.mealRate) : null
  const mealSub = mealDays != null && d.mealAllowance > 0 ? `(${mealDays} days WFO × ${money(d.mealRate)})` : undefined
  const otherIncome = (d.otherIncomeSnap ?? []) as unknown as { name: string; description?: string; amount: number }[]
  const otherDeduction = (d.otherDeductionSnap ?? []) as unknown as { name: string; description?: string; amount: number }[]

  const earnings: Line[] = [
    { label: 'Basic Salary', value: d.basicSalary },
    { label: 'Function Allowance', value: d.functionAllowance },
    { label: 'Meal Allowance', sub: mealSub, value: d.mealAllowance },
    { label: 'Uang Layar', sub: d.uangLayarTripDays != null ? `(${days(d.uangLayarTripDays)} trip)` : undefined, value: d.uangLayar },
    { label: 'Commission', value: d.commission },
    { label: 'THR', value: d.thr },
    ...otherIncome.map(i => ({ label: i.name, sub: i.description || undefined, value: i.amount })),
  ].filter((e, i) => i === 0 || e.value !== 0)
  const deductions: Line[] = [
    { label: 'BPJS Kesehatan', value: d.bpjsKesehatanEmployee },
    { label: 'BPJS Ketenagakerjaan', value: d.bpjsJhtEmployee + d.bpjsJpEmployee },
    { label: 'Tax (PPh21)', value: d.pph21 },
    { label: 'Loan', value: d.loanDeduction },
    ...otherDeduction.map(i => ({ label: i.name, sub: i.description || undefined, value: i.amount })),
  ].filter(x => x.value !== 0)

  // ── Header ──
  let y = TOP
  const lg = logo()
  if (lg) doc.image(lg, L, y, { height: 40 * PX })
  else { set('Helvetica-Bold', 16, STRONG); text(co.name, L, y + 8, { lineBreak: false }) }
  set('Helvetica-Bold', 22, GOLD); doc.text('PAYSLIP', L, y, { width: W, align: 'right', characterSpacing: 1.1, lineBreak: false })
  const payDateLabel = fmtDate(payDate ?? new Date(Date.UTC(year, month - 1, 25)))
  richRight([['Period: ', 'Helvetica', BODY], [`${MONTH_NAMES[month - 1]} ${year}`, 'Helvetica-Bold', STRONG], ['    |    Pay Date: ', 'Helvetica', BODY], [payDateLabel, 'Helvetica-Bold', STRONG]], 11, R, y + 22 * PX + 6 * PX)
  y += 40 * PX + 12 * PX
  hline(L, R, y, GOLD, 1.5)

  const sectionTitle = (title: string, at: number) => {
    set('Helvetica-Bold', 13, INK); doc.text(title, L, at, { characterSpacing: 0.75, lineBreak: false })
    const lineY = at + 13 * PX + 7 * PX
    hline(L, R, lineY)
    return lineY + 10 * PX
  }

  // ── Employee information ──
  y = sectionTitle('EMPLOYEE INFORMATION', y + 20 * PX)
  const info: [string, string, string, string][] = [
    ['Employee Name', d.fullNameSnap, 'Position', d.positionSnap ?? '—'],
    ['Employee ID', d.employeeNumberSnap, 'Work Location', d.workLocationSnap ?? d.companyNameSnap ?? '—'],
    ['Join Date', d.joinDateSnap ? fmtDate(d.joinDateSnap) : '—', '', ''],
  ]
  const infoCols = [0.18, 0.32, 0.18, 0.32].map(f => f * W)
  const pad = 10 * PX
  for (const row of info) {
    let x = L, rowH = 0
    row.forEach((v, i) => {
      set(i % 2 ? 'Helvetica-Bold' : 'Helvetica', 11, i % 2 ? STRONG : MUTED)
      rowH = Math.max(rowH, doc.heightOfString(v || ' ', { width: infoCols[i] - 2 * pad }))
    })
    rowH += 2 * pad
    row.forEach((v, i) => {
      set(i % 2 ? 'Helvetica-Bold' : 'Helvetica', 11, i % 2 ? STRONG : MUTED)
      if (v) text(v, x + pad, y + pad, { width: infoCols[i] - 2 * pad })
      x += infoCols[i]
    })
    y += rowH
    hline(L, R, y)
  }

  // ── Attendance & leave summary ──
  y = sectionTitle('ATTENDANCE & LEAVE SUMMARY', y + 20 * PX)
  const attHead = ['WFO', 'WFH', 'Annual Leave (Cuti)', 'Sick Leave (Sakit)']
  const attVals = [att.wfo, att.wfh, att.annualLeave, att.sickLeave].map(days)
  const cw = W / 4
  const headH = 10.5 * PX * 1.2 + 16 * PX, valH = 12 * PX * 1.2 + 20 * PX
  fillRect(L, y, W, headH, SOFT)
  attHead.forEach((h, i) => {
    strokeRect(L + i * cw, y, cw, headH); strokeRect(L + i * cw, y + headH, cw, valH)
    set('Helvetica-Bold', 10.5, INK); text(h, L + i * cw, y + 8 * PX, { width: cw, align: 'center' })
    set('Helvetica-Bold', 12, STRONG); text(attVals[i], L + i * cw, y + headH + 10 * PX, { width: cw, align: 'center' })
  })
  y += headH + valH + 6 * PX
  set('Helvetica-Oblique', 9.5, MUTED)
  y = text('*Meal allowance is calculated based on WFO attendance only (excludes WFH & leave).', L, y, { width: W })

  // ── Compensation breakdown ──
  y = sectionTitle('COMPENSATION BREAKDOWN', y + 20 * PX)
  const cols = [0.3, 0.2, 0.3, 0.2].map(f => f * W)
  const xs = [L, L + cols[0], L + cols[0] + cols[1], L + cols[0] + cols[1] + cols[2]]
  const thH = 2 * 11 * PX * 1.2 + 18 * PX
  fillRect(L, y, W, thH, DARK)
  vline(xs[2], y, y + thH, '#3b4558')
  set('Helvetica-Bold', 11, '#ffffff')
  const oneLineTop = y + (thH - 11 * PX * 1.2) / 2, twoLineTop = y + (thH - 2 * 11 * PX * 1.2) / 2
  text('Earnings', xs[0] + pad, oneLineTop, { width: cols[0] - 2 * pad })
  text('Amount\n(IDR)', xs[1] + pad, twoLineTop, { width: cols[1] - 2 * pad, align: 'right' })
  text('Deductions', xs[2] + pad, oneLineTop, { width: cols[2] - 2 * pad })
  text('Amount\n(IDR)', xs[3] + pad, twoLineTop, { width: cols[3] - 2 * pad, align: 'right' })
  y += thH

  const labelH = (l?: Line, w = 0) => {
    if (!l) return 0
    set('Helvetica', 11, INK); let h = doc.heightOfString(l.label, { width: w })
    if (l.sub) { set('Helvetica', 9.5, MUTED); h += 2 * PX + doc.heightOfString(l.sub, { width: w }) }
    return h
  }
  const drawLabel = (l: Line, x: number, w: number, top: number) => {
    set('Helvetica', 11, INK); const after = text(l.label, x, top, { width: w })
    if (l.sub) { set('Helvetica', 9.5, MUTED); text(l.sub, x, after + 2 * PX, { width: w }) }
  }
  const rowCount = Math.max(earnings.length, deductions.length || 1)
  for (let i = 0; i < rowCount; i++) {
    const e = earnings[i], dd = deductions[i]
    const noDeductions = deductions.length === 0 && i === 0
    const contentH = Math.max(labelH(e, cols[0] - 2 * pad), labelH(dd, cols[2] - 2 * pad), 11 * PX * 1.2)
    const rowH = contentH + 2 * pad
    const mid = (h: number) => y + (rowH - h) / 2
    if (e) {
      drawLabel(e, xs[0] + pad, cols[0] - 2 * pad, mid(labelH(e, cols[0] - 2 * pad)))
      set('Helvetica', 11, INK); text(money(e.value), xs[1] + pad, mid(11 * PX * 1.2), { width: cols[1] - 2 * pad, align: 'right' })
    }
    if (noDeductions) {
      set('Helvetica', 11, MUTED)
      text('No deductions this period', xs[2] + pad, mid(11 * PX * 1.2), { width: cols[2] - 2 * pad })
      text(money(0), xs[3] + pad, mid(11 * PX * 1.2), { width: cols[3] - 2 * pad, align: 'right' })
    } else if (dd) {
      drawLabel(dd, xs[2] + pad, cols[2] - 2 * pad, mid(labelH(dd, cols[2] - 2 * pad)))
      set('Helvetica', 11, INK); text(money(dd.value), xs[3] + pad, mid(11 * PX * 1.2), { width: cols[3] - 2 * pad, align: 'right' })
    }
    vline(xs[2], y, y + rowH)
    y += rowH
    hline(L, R, y)
  }
  const totH = 11 * PX * 1.2 + 2 * pad
  fillRect(L, y, W, totH, SOFT)
  vline(xs[2], y, y + totH); hline(L, R, y + totH)
  set('Helvetica-Bold', 11, INK)
  text('Total Earnings', xs[0] + pad, y + pad, { width: cols[0] - 2 * pad })
  text(money(d.grossEarnings), xs[1] + pad, y + pad, { width: cols[1] - 2 * pad, align: 'right' })
  text('Total Deductions', xs[2] + pad, y + pad, { width: cols[2] - 2 * pad })
  text(money(d.totalDeductions), xs[3] + pad, y + pad, { width: cols[3] - 2 * pad, align: 'right' })
  y += totH

  // ── Net salary ──
  y += 12 * PX
  const boxTop = y
  const barH = 11.5 * PX * 1.2 + 20 * PX
  fillRect(L, y, W, barH, DARK)
  set('Helvetica-Bold', 11.5, '#ffffff'); text('TOTAL TAKE-HOME PAY (NET SALARY)', L + 12 * PX, y + 10 * PX, { characterSpacing: 0.4, lineBreak: false })
  y += barH
  const netH = 12 * PX * 1.2 + 22 * PX
  set('Helvetica-Bold', 12, STRONG)
  text('Net Amount Transferred', L + 12 * PX, y + 11 * PX, { lineBreak: false })
  text(money(d.takeHomePay), L, y + 11 * PX, { width: W - 12 * PX, align: 'right', lineBreak: false })
  y += netH; hline(L, R, y)
  const words = terbilang(d.takeHomePay)
  const wordsX = L + 12 * PX + 90 * PX, wordsW = R - 12 * PX - wordsX
  set('Helvetica-Oblique', 11, STRONG); const wordsH = doc.heightOfString(words, { width: wordsW })
  const inWordsH = Math.max(wordsH, 12 * PX * 1.2) + 22 * PX
  set('Helvetica-Bold', 12, STRONG); text('In Words', L + 12 * PX, y + (inWordsH - 12 * PX * 1.2) / 2, { lineBreak: false })
  set('Helvetica-Oblique', 11, STRONG); text(words, wordsX, y + (inWordsH - wordsH) / 2, { width: wordsW, align: 'right' })
  y += inWordsH; hline(L, R, y)
  vline(L, boxTop, y, DARK); vline(R, boxTop, y, DARK)

  // ── Note + signature ──
  y += 18 * PX
  const noteW = W * 0.55, sigW = W * 0.33, sigX = R - sigW
  set('Helvetica-Bold', 10.5, STRONG)
  doc.text('Note: ', L, y, { width: noteW, continued: true, lineGap: 10.5 * PX * 0.6 })
  doc.font('Helvetica').fillColor(BODY).text('Please review your payslip carefully. Any discrepancies regarding attendance or allowances should be reported to the HR Department within 3 working days.', { lineGap: 10.5 * PX * 0.6 })
  set('Helvetica', 11, BODY); let sy = text('Prepared & Approved by,', sigX, y, { width: sigW, align: 'center' })
  const sigLineY = sy + 64 * PX
  try { doc.image(Buffer.from(HR_SIGNATURE_PNG_BASE64, 'base64'), sigX, sigLineY - 66 * PX, { fit: [sigW, 72 * PX], align: 'center' }) } catch { /* no signature */ }
  hline(sigX, R, sigLineY, MUTED)
  sy = sigLineY + 8 * PX
  if (d.preparedByName) { set('Helvetica-Bold', 11, STRONG); sy = text(d.preparedByName, sigX, sy, { width: sigW, align: 'center' }) }
  set('Helvetica', 11, MUTED); text('Human Resources Department', sigX, sy + 2 * PX, { width: sigW, align: 'center' })

  // ── Footer, pinned to the bottom ──
  const footer = `${co.name} • ${co.address}${co.phone ? ` • Tel: ${co.phone}` : ''}${co.email ? ` • ${co.email}` : ''}`
  set('Helvetica', 10.5, MUTED); const footH = doc.heightOfString(footer, { width: W, lineGap: 10.5 * PX * 0.6 })
  const confH = 9.5 * PX * 1.2 + 10 * PX
  let fy = BOTTOM - confH - (footH + 20 * PX)
  hline(L, R, fy)
  set('Helvetica', 10.5, MUTED); text(footer, L, fy + 10 * PX, { width: W, lineGap: 10.5 * PX * 0.6 })
  fy += footH + 20 * PX
  hline(L, R, fy)
  set('Helvetica', 9.5, MUTED)
  doc.text(`CONFIDENTIAL — ${co.name} Payroll Document`, L, fy + 10 * PX, { lineBreak: false })
  doc.text('Page 1 of 1', L, fy + 10 * PX, { width: W, align: 'right', lineBreak: false })
}
