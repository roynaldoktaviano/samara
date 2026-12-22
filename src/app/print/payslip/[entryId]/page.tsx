'use client'

import React, { useEffect, useState, useRef } from 'react'
import { useParams } from 'next/navigation'
import { terbilang } from '@/lib/terbilang'
import { SAMARA_LOGO } from '@/lib/brand'

interface CompanyInfo {
  name:    string
  logoUrl: string
  tagline: string
  address: string
  phone:   string
  website: string
  email:   string
}

interface EntryDetail {
  id: string
  employeeNumberSnap: string
  fullNameSnap: string
  positionSnap: string | null
  companyNameSnap: string | null
  npwpSnap: string | null
  nikSnap: string | null
  bankNameSnap: string | null
  bankAccountNumberSnap: string | null
  bankAccountNameSnap: string | null
  leaveBalanceSnap: number | null
  joinDateSnap: string | null
  workLocationSnap: string | null
  basicSalary: number
  functionAllowance: number
  mealAllowance: number
  uangLayar: number
  uangLayarTripDays: number | null
  commission: number
  thr: number
  otherIncomeSnap: { id: string; name: string; description: string; amount: number }[]
  bpjsJhtEmployee: number
  bpjsJpEmployee: number
  bpjsKesehatanEmployee: number
  pph21: number
  loanDeduction: number
  otherDeductionSnap: { id: string; name: string; description: string; amount: number }[]
  grossEarnings: number
  totalDeductions: number
  takeHomePay: number
  payrollPeriod: { year: number; month: number; payDate: string | null }
  attendanceSummary: { workingDays: number; wfo: number; wfh: number; annualLeave: number; sickLeave: number }
  mealRate: number
  preparedByName: string | null
}

const GOLD = '#a08a56'
const DARK = '#252d3b'
const LINE = '#d9dee5'
const SOFT = '#f4f6f9'
const MUTED = '#5f6b7d'
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const num = (n: number) => new Intl.NumberFormat('id-ID').format(Math.round(n))
const money = (n: number) => 'Rp ' + num(n)

const fmtDate = (d: string | Date) =>
  new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' })

const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`

interface Line { label: string; sub?: string; value: number }

export default function PayslipPrintPage() {
  const { entryId } = useParams<{ entryId: string }>()
  const [entry, setEntry] = useState<EntryDetail | null>(null)
  const [company, setCompany] = useState<CompanyInfo | null>(null)
  // Object URL of the HR signature, fetched with the data so it's already in the page
  // when the print dialog auto-opens (an <img src> could still be loading by then).
  const [signatureUrl, setSignatureUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const printed = useRef(false)

  useEffect(() => {
    async function load() {
      const [entryData, companyData, signatureBlob] = await Promise.all([
        fetch(`/api/hr/payroll/entries/${entryId}`).then(r => r.ok ? r.json() : null),
        fetch('/api/admin/settings/company').then(r => r.ok ? r.json() : null).catch(() => null),
        fetch('/api/hr/payroll/signature').then(r => r.ok ? r.blob() : null).catch(() => null),
      ])
      setEntry(entryData)
      setCompany(companyData)
      if (signatureBlob) setSignatureUrl(URL.createObjectURL(signatureBlob))
      setLoading(false)
    }
    load().catch(() => setLoading(false))
  }, [entryId])

  useEffect(() => {
    if (!loading && entry && !printed.current) {
      printed.current = true
      setTimeout(() => window.print(), 400)
    }
  }, [loading, entry])

  if (loading) return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', color: '#9ca3af', fontSize: 14 }}>
      Loading payslip…
    </div>
  )
  if (!entry) return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', color: '#9ca3af', fontSize: 14 }}>
      Payslip not found.
    </div>
  )

  const co = company ?? {
    name:    'Samara Yachting',
    logoUrl: SAMARA_LOGO,
    tagline: 'PREMIUM YACHT EXPERIENCES',
    address: 'Jalan Tukad Badung IXB No.9, Renon, Denpasar Selatan, Kota Denpasar, Bali 80234',
    phone:   '+62 859-5495-1085',
    website: 'samaraliveaboard.com',
    email:   'info@samaraliveaboard.com',
  }

  const { year, month, payDate } = entry.payrollPeriod
  const periodLabel = `${MONTH_NAMES[month - 1]} ${year}`
  // Pay day is the 25th by company rule — used when HR hasn't set one on the period yet.
  const payDateLabel = fmtDate(payDate ?? new Date(year, month - 1, 25))
  const att = entry.attendanceSummary

  // Meal Allowance sub-line: days are derived from the stored amount ÷ the employee's
  // per-day rate, so the line always reconciles with the figure actually paid (it can be
  // overridden by hand on the entry).
  const mealDays = entry.mealRate > 0 ? Math.round(entry.mealAllowance / entry.mealRate) : null
  const mealSub = mealDays != null && entry.mealAllowance > 0 ? `(${mealDays} days WFO × ${money(entry.mealRate)})` : undefined

  const earnings: Line[] = [
    { label: 'Basic Salary', value: entry.basicSalary },
    { label: 'Function Allowance', value: entry.functionAllowance },
    { label: 'Meal Allowance', sub: mealSub, value: entry.mealAllowance },
    { label: 'Uang Layar', sub: entry.uangLayarTripDays != null ? `(${days(entry.uangLayarTripDays)} trip)` : undefined, value: entry.uangLayar },
    { label: 'Commission', value: entry.commission },
    { label: 'THR', value: entry.thr },
    ...(entry.otherIncomeSnap ?? []).map(i => ({ label: i.name, sub: i.description || undefined, value: i.amount })),
  ].filter((e, i) => i === 0 || e.value !== 0)

  const deductions: Line[] = [
    { label: 'BPJS Kesehatan', value: entry.bpjsKesehatanEmployee },
    { label: 'BPJS Ketenagakerjaan', value: entry.bpjsJhtEmployee + entry.bpjsJpEmployee },
    { label: 'Tax (PPh21)', value: entry.pph21 },
    { label: 'Loan', value: entry.loanDeduction },
    ...(entry.otherDeductionSnap ?? []).map(i => ({ label: i.name, sub: i.description || undefined, value: i.amount })),
  ].filter(d => d.value !== 0)

  const rowCount = Math.max(earnings.length, deductions.length || 1)

  const sectionTitle: React.CSSProperties = {
    fontSize: 13, fontWeight: 700, letterSpacing: 1, color: '#1f2937',
    paddingBottom: 7, borderBottom: `1px solid ${LINE}`, marginBottom: 10,
  }
  const cell: React.CSSProperties = { padding: '10px 10px', borderBottom: `1px solid ${LINE}`, verticalAlign: 'middle' }
  const infoLabel: React.CSSProperties = { ...cell, color: MUTED, width: '18%' }
  const infoValue: React.CSSProperties = { ...cell, fontWeight: 700, color: '#111827', width: '32%' }
  const attTh: React.CSSProperties = { border: `1px solid ${LINE}`, background: SOFT, padding: '8px 6px', fontWeight: 700, fontSize: 10.5, color: '#1f2937', textAlign: 'center', width: '25%' }
  const attTd: React.CSSProperties = { border: `1px solid ${LINE}`, padding: '10px 6px', fontWeight: 700, fontSize: 12, color: '#111827', textAlign: 'center' }
  const compTh: React.CSSProperties = { background: DARK, color: 'white', fontWeight: 700, fontSize: 11, padding: '9px 10px', verticalAlign: 'middle' }
  const amt: React.CSSProperties = { textAlign: 'right', whiteSpace: 'nowrap' }
  const divider: React.CSSProperties = { borderRight: `1px solid ${LINE}` }

  const employeeInfo: [string, string, string, string][] = [
    ['Employee Name', entry.fullNameSnap, 'Position', entry.positionSnap ?? '—'],
    ['Employee ID', entry.employeeNumberSnap, 'Work Location', entry.workLocationSnap ?? entry.companyNameSnap ?? '—'],
    ['Join Date', entry.joinDateSnap ? fmtDate(entry.joinDateSnap) : '—', '', ''],
  ]

  return (
    <>
      <style>{`
        * { box-sizing: border-box; margin: 0; padding: 0; }
        html, body { background: #f3f4f6; }
        table { border-collapse: collapse; }
        .page { width: 210mm; min-height: 297mm; margin: 0 auto; background: white; padding: 13mm 18mm 10mm;
                display: flex; flex-direction: column;
                font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; font-size: 11px; color: #1f2937;
                -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        .nc { break-inside: avoid; page-break-inside: avoid; }
        @media print {
          @page { margin: 0; size: A4 portrait; }
          html, body { background: white; }
          .page { margin: 0; }
        }
        @media screen {
          body { padding: 24px 0 40px; }
          .page { box-shadow: 0 1px 4px rgba(0,0,0,0.12); }
        }
      `}</style>

      <div className="page">

        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', paddingBottom: 12, borderBottom: `2px solid ${GOLD}` }}>
          <div>
            <img src={SAMARA_LOGO} alt="Samara Yachting" style={{ height: 40, objectFit: 'contain', display: 'block' }} />
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: 22, fontWeight: 700, color: GOLD, letterSpacing: 1.5 }}>PAYSLIP</div>
            <div style={{ fontSize: 11, color: '#374151', marginTop: 6 }}>
              Period: <b style={{ color: '#111827' }}>{periodLabel}</b>&nbsp;&nbsp;|&nbsp;&nbsp;Pay Date: <b style={{ color: '#111827' }}>{payDateLabel}</b>
            </div>
          </div>
        </div>

        {/* Employee information */}
        <div className="nc" style={{ marginTop: 20 }}>
          <div style={sectionTitle}>EMPLOYEE INFORMATION</div>
          <table style={{ width: '100%', fontSize: 11 }}>
            <tbody>
              {employeeInfo.map(([l1, v1, l2, v2]) => (
                <tr key={l1}>
                  <td style={infoLabel}>{l1}</td>
                  <td style={infoValue}>{v1}</td>
                  <td style={infoLabel}>{l2}</td>
                  <td style={infoValue}>{v2}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Attendance & leave summary */}
        <div className="nc" style={{ marginTop: 20 }}>
          <div style={sectionTitle}>ATTENDANCE &amp; LEAVE SUMMARY</div>
          <table style={{ width: '100%', tableLayout: 'fixed' }}>
            <thead>
              <tr>
                <th style={attTh}>WFO</th>
                <th style={attTh}>WFH</th>
                <th style={attTh}>Annual Leave (Cuti)</th>
                <th style={attTh}>Sick Leave (Sakit)</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td style={attTd}>{days(att.wfo)}</td>
                <td style={attTd}>{days(att.wfh)}</td>
                <td style={attTd}>{days(att.annualLeave)}</td>
                <td style={attTd}>{days(att.sickLeave)}</td>
              </tr>
            </tbody>
          </table>
          <div style={{ fontSize: 9.5, fontStyle: 'italic', color: MUTED, marginTop: 6 }}>
            *Meal allowance is calculated based on WFO attendance only (excludes WFH &amp; leave).
          </div>
        </div>

        {/* Compensation breakdown */}
        <div className="nc" style={{ marginTop: 20 }}>
          <div style={sectionTitle}>COMPENSATION BREAKDOWN</div>
          <table style={{ width: '100%', tableLayout: 'fixed', fontSize: 11 }}>
            <colgroup>
              <col style={{ width: '30%' }} />
              <col style={{ width: '20%' }} />
              <col style={{ width: '30%' }} />
              <col style={{ width: '20%' }} />
            </colgroup>
            <thead>
              <tr>
                <th style={{ ...compTh, textAlign: 'left' }}>Earnings</th>
                <th style={{ ...compTh, ...amt, borderRight: `1px solid #3b4558` }}>Amount<br />(IDR)</th>
                <th style={{ ...compTh, textAlign: 'left' }}>Deductions</th>
                <th style={{ ...compTh, ...amt }}>Amount<br />(IDR)</th>
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: rowCount }).map((_, i) => {
                const e = earnings[i]
                const d = deductions[i]
                const noDeductions = deductions.length === 0 && i === 0
                return (
                  <tr key={i}>
                    <td style={cell}>
                      {e && <>
                        <div>{e.label}</div>
                        {e.sub && <div style={{ fontSize: 9.5, color: MUTED, marginTop: 2 }}>{e.sub}</div>}
                      </>}
                    </td>
                    <td style={{ ...cell, ...amt, ...divider }}>{e ? money(e.value) : ''}</td>
                    <td style={{ ...cell, color: noDeductions ? MUTED : undefined }}>
                      {noDeductions ? 'No deductions this period' : d && <>
                        <div>{d.label}</div>
                        {d.sub && <div style={{ fontSize: 9.5, color: MUTED, marginTop: 2 }}>{d.sub}</div>}
                      </>}
                    </td>
                    <td style={{ ...cell, ...amt, color: noDeductions ? MUTED : undefined }}>
                      {noDeductions ? money(0) : d ? money(d.value) : ''}
                    </td>
                  </tr>
                )
              })}
              <tr style={{ background: SOFT }}>
                <td style={{ ...cell, fontWeight: 700 }}>Total Earnings</td>
                <td style={{ ...cell, ...amt, ...divider, fontWeight: 700 }}>{money(entry.grossEarnings)}</td>
                <td style={{ ...cell, fontWeight: 700 }}>Total Deductions</td>
                <td style={{ ...cell, ...amt, fontWeight: 700 }}>{money(entry.totalDeductions)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Net salary */}
        <div className="nc" style={{ marginTop: 12, borderLeft: `1px solid ${DARK}`, borderRight: `1px solid ${DARK}` }}>
          <div style={{ background: DARK, color: 'white', fontWeight: 700, fontSize: 11.5, letterSpacing: 0.5, padding: '10px 12px' }}>
            TOTAL TAKE-HOME PAY (NET SALARY)
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '11px 12px', borderBottom: `1px solid ${LINE}` }}>
            <span style={{ fontWeight: 700, fontSize: 12 }}>Net Amount Transferred</span>
            <span style={{ fontWeight: 700, fontSize: 12 }}>{money(entry.takeHomePay)}</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 20, padding: '11px 12px', borderBottom: `1px solid ${LINE}` }}>
            <span style={{ fontWeight: 700, fontSize: 12, flexShrink: 0 }}>In Words</span>
            <span style={{ fontSize: 11, fontStyle: 'italic', textAlign: 'right' }}>{terbilang(entry.takeHomePay)}</span>
          </div>
        </div>

        {/* Note + signature */}
        <div className="nc" style={{ display: 'flex', justifyContent: 'space-between', gap: 40, marginTop: 18 }}>
          <div style={{ flex: 1, fontSize: 10.5, lineHeight: 1.6, color: '#374151', maxWidth: '55%' }}>
            <b style={{ color: '#111827' }}>Note:</b> Please review your payslip carefully. Any discrepancies regarding attendance or allowances should be reported to the HR Department within 3 working days.
          </div>
          <div style={{ width: '33%', textAlign: 'center', fontSize: 11 }}>
            <div style={{ color: '#374151' }}>Prepared &amp; Approved by,</div>
            {/* HR signature (transparent PNG), sitting on the line like a wet signature. */}
            <div style={{ height: 64, borderBottom: `1px solid ${MUTED}`, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
              {signatureUrl && <img src={signatureUrl} alt="Signature" style={{ height: 72, marginBottom: -10, objectFit: 'contain' }} />}
            </div>
            <div style={{ fontWeight: 700, marginTop: 8 }}>{entry.preparedByName ?? ' '}</div>
            <div style={{ color: MUTED, marginTop: 2 }}>Human Resources Department</div>
          </div>
        </div>

        {/* Spacer pushes the footer to the bottom of the page */}
        <div style={{ flex: 1, minHeight: 20 }} />

        {/* Footer */}
        <div className="nc">
          <div style={{ borderTop: `1px solid ${LINE}`, padding: '10px 0', fontSize: 10.5, color: MUTED, lineHeight: 1.6 }}>
            <b style={{ color: '#374151' }}>{co.name}</b> • {co.address}{co.phone && <> • Tel: {co.phone}</>}{co.email && <> • {co.email}</>}
          </div>
          <div style={{ borderTop: `1px solid ${LINE}`, padding: '10px 0 0', display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: MUTED }}>
            <span>CONFIDENTIAL — {co.name} Payroll Document</span>
            <span>Page 1 of 1</span>
          </div>
        </div>

      </div>
    </>
  )
}
