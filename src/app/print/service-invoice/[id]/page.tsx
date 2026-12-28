'use client'

// Additional Services invoice (SRV-…) — layout approved by Roy on 28 Dec 2026 (sample
// SRV-MC-PC-0039-01). Same visual language as the charter invoice in ../../invoice/[id].
import React, { useEffect, useRef, useState } from 'react'
import { useParams } from 'next/navigation'
import { SAMARA_LOGO } from '@/lib/brand'
import { formatMoney } from '@/lib/format'
import { packageLabel, type TripSnapshot } from '@/lib/service-invoice-shared'

const ACCENT = '#bdac7e'

type Company = { name: string; logoUrl: string; tagline: string; address: string; website: string }

type Invoice = {
  id: string
  invoiceNumber: string
  status: 'draft' | 'requested' | 'issued' | 'pending_confirmation' | 'paid' | 'cancelled'
  billToType: string
  currency: string
  vatPercent: number
  subtotal: number
  total: number
  paxCount: number | null
  dueDate: string | null
  notes: string | null
  issuedAt: string | null
  createdAt: string
  tripSnapshot: TripSnapshot | null
  paymentLink: string | null
  /** false → Sales opening an invoice Finance hasn't generated yet: no document. */
  documentReady?: boolean
  bank: { name: string; bankAddress: string | null; swiftCode: string | null; beneficiaryName: string | null; idrAccount: string | null; usdAccount: string | null; address: string | null } | null
  items: { id: string; name: string; description: string | null; guestLabel: string | null; quantity: number; unit: string | null; unitPrice: number }[]
  booking: {
    bookingCode: string; tripType: string; startDate: string; endDate: string; destination: string | null
    salesperson: string | null; guestCount: number
    customer: { name: string; email: string | null; phone: string | null; nationality: string | null; address: string | null; gender: string | null }
    agent: { name: string; email: string | null; address: string | null } | null
    agentContact: { name: string; email: string | null; whatsapp: string | null } | null
    yacht: { name: string } | null
    openTrip: { destination: string; yacht: { name: string } | null } | null
    guests: { isLead: boolean; customer: { name: string } | null }[]
  }
}

const fmtDay = (d: string | Date | null | undefined, long = false) =>
  d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: long ? 'long' : 'short', year: 'numeric', timeZone: 'UTC' }) : '—'

const plural = (n: number, unit: string | null) => {
  if (!unit) return `${n}`
  return `${n} ${unit}${n !== 1 && !/s$/i.test(unit) ? 's' : ''}`
}

export default function ServiceInvoicePrintPage() {
  const { id } = useParams<{ id: string }>()
  const [inv, setInv] = useState<Invoice | null>(null)
  const [company, setCompany] = useState<Company | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const printed = useRef(false)

  useEffect(() => {
    // Finance's Generate preview (?embed=1) shows the Bill To / bank / payment link they're
    // picking before it's saved: ?billToType, ?bankId=<id or empty>, ?paymentLink=<url or empty>.
    const sp = new URLSearchParams(window.location.search)
    const embed = sp.get('embed') === '1'
    const bankOverride = embed ? sp.get('bankId') : null
    const linkOverride = embed ? sp.get('paymentLink') : null
    const billToOverride = embed ? sp.get('billToType') : null
    Promise.all([
      fetch(`/api/service-invoices/${id}`).then(async r => r.ok ? r.json() : Promise.reject((await r.json().catch(() => null))?.error ?? 'Invoice not found')),
      fetch('/api/admin/settings/company').then(r => r.ok ? r.json() : null).catch(() => null),
      bankOverride ? fetch('/api/banks').then(r => r.ok ? r.json() : []).catch(() => []) : Promise.resolve([]),
    ])
      .then(([i, c, banks]: [Invoice, Company | null, (NonNullable<Invoice['bank']> & { id: string })[]]) => {
        if (bankOverride !== null) i.bank = bankOverride ? (banks.find(b => b.id === bankOverride) ?? null) : null
        if (linkOverride !== null) i.paymentLink = linkOverride.trim() || null
        if (billToOverride) i.billToType = billToOverride === 'AGENT' && i.booking.agent ? 'AGENT' : 'CUSTOMER'
        setInv(i); setCompany(c)
      })
      .catch(e => setError(typeof e === 'string' ? e : 'Failed to load invoice'))
      .finally(() => setLoading(false))
  }, [id])

  useEffect(() => {
    if (!loading && inv && inv.documentReady !== false && !printed.current) {
      printed.current = true
      document.title = inv.invoiceNumber
      // ?embed=1 — shown inside the ERP (Finance's Generate preview): no print dialog.
      if (new URLSearchParams(window.location.search).get('embed') === '1') return
      setTimeout(() => window.print(), 400)
    }
  }, [loading, inv])

  if (loading || error || !inv || inv.documentReady === false) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', color: '#9ca3af', fontSize: 14, textAlign: 'center', padding: 24 }}>
        {loading ? 'Loading invoice…' : error ?? `${inv!.invoiceNumber} hasn't been generated by Finance yet — the PDF is available once it's generated.`}
      </div>
    )
  }

  const co: Company = {
    name: company?.name || 'Samara Yachting',
    logoUrl: company?.logoUrl || SAMARA_LOGO,
    tagline: company?.tagline ?? 'PREMIUM YACHT EXPERIENCES',
    address: company?.address || 'Bali, Indonesia',
    website: company?.website || 'samaraliveaboard.com',
  }

  const b = inv.booking
  // Issued invoices print the trip as it was when issued; drafts follow the live booking.
  const trip: TripSnapshot = inv.tripSnapshot ?? {
    yachtName: (b.tripType === 'OPEN_TRIP' ? b.openTrip?.yacht?.name : null) ?? b.yacht?.name ?? null,
    packageLabel: packageLabel(b),
    destination: b.destination ?? b.openTrip?.destination ?? null,
    startDate: b.startDate,
    endDate: b.endDate,
    salesperson: b.salesperson,
  }
  const money = (n: number) => formatMoney(n, { currency: inv.currency })
  const leadGuest = b.guests.find(g => g.isLead)?.customer?.name ?? b.customer.name
  const billToAgent = inv.billToType === 'AGENT' && !!b.agent
  const pax = inv.paxCount ?? b.guestCount
  const showGuestCol = inv.items.some(i => i.guestLabel)
  const vatAmt = inv.vatPercent > 0 ? inv.subtotal * inv.vatPercent / 100 : 0
  const issuedOn = inv.issuedAt ?? inv.createdAt

  const chip = {
    draft: { label: 'Draft', color: '#6b7280' },
    // Not generated by Finance yet — still a draft as far as the guest is concerned.
    requested: { label: 'Draft', color: '#6b7280' },
    issued: { label: 'Unpaid', color: '#d97706' },
    pending_confirmation: { label: 'Unpaid', color: '#d97706' },
    paid: null,
    cancelled: { label: 'Cancelled', color: '#dc2626' },
  }[inv.status]

  const bankRows: [string, string | null][] = inv.bank ? [
    ['Bank Name', inv.bank.name],
    ['Bank Address', inv.bank.bankAddress],
    ['Swift Code', inv.bank.swiftCode],
    ['Beneficiary Name', inv.bank.beneficiaryName],
    ...(inv.currency === 'IDR' ? [['IDR Account', inv.bank.idrAccount]] as [string, string | null][]
      : inv.currency === 'USD' ? [['USD Account', inv.bank.usdAccount]] as [string, string | null][]
      : [['IDR Account', inv.bank.idrAccount], ['USD Account', inv.bank.usdAccount]] as [string, string | null][]),
    ['Address', inv.bank.address],
  ] : []

  const tripRows: [string, string][] = [
    ['Booking No.', b.bookingCode],
    ['Package', trip.packageLabel],
    ['Yacht', trip.yachtName ?? '—'],
    ['Destination', trip.destination ?? '—'],
    ['Sailing Dates', `${fmtDay(trip.startDate)} – ${fmtDay(trip.endDate)}`],
    ...(pax > 0 ? [['Pax', `${pax} ${pax === 1 ? 'Guest' : 'Guests'}`]] as [string, string][] : []),
    ...(inv.dueDate ? [['Payment Due', fmtDay(inv.dueDate)]] as [string, string][] : []),
    ...(trip.salesperson ? [['Sales', trip.salesperson]] as [string, string][] : []),
  ]

  return (
    <>
      <style>{`
        * { box-sizing: border-box; margin: 0; padding: 0; }
        @page { size: A4 portrait; margin: 0; }
        html, body { background: #f3f4f6; }
        @media print { html, body { background: #fff; } }
        .srv { font-family: 'Inter', 'Helvetica Neue', Arial, sans-serif; font-size: 11px; color: #1f2937; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        .srv .pg { width: 210mm; min-height: 297mm; margin: 0 auto; background: #fff; display: flex; flex-direction: column; }
        @media screen { .srv { padding: 24px 0 40px; } .srv .pg { box-shadow: 0 2px 18px rgba(0,0,0,.12); } }
        .srv .wrap { width: 660px; margin: 0 auto; flex: 1; display: flex; flex-direction: column; }
        .srv .bar { background: ${ACCENT}; height: 5px; }
        .srv .hdr { display: flex; align-items: stretch; border-bottom: 1px solid #e5e7eb; }
        .srv .logo { display: flex; flex-direction: column; justify-content: center; padding: 14px 22px; border-right: 1px solid #e5e7eb; min-width: 190px; }
        .srv .logo img { width: 120px; object-fit: contain; }
        .srv .tag { color: #9ca3af; font-size: 8px; letter-spacing: 1.5px; margin-top: 4px; }
        .srv .ttl { flex: 1; display: flex; justify-content: space-between; align-items: center; padding: 14px 22px; }
        .srv .kicker { font-size: 8px; font-weight: 700; letter-spacing: 2px; color: ${ACCENT}; text-transform: uppercase; margin-bottom: 2px; }
        .srv .h1 { font-size: 20px; font-weight: 700; color: #111827; letter-spacing: 1px; margin-bottom: 4px; }
        .srv .no { font-family: monospace; font-size: 12px; color: #374151; font-weight: 700; }
        .srv .muted { font-size: 10px; color: #9ca3af; margin-top: 2px; }
        .srv .chip { border: 1.5px solid; border-radius: 4px; font-size: 10px; font-weight: 800; letter-spacing: 2px; padding: 4px 10px; text-transform: uppercase; }
        .srv .paid { transform: rotate(-15deg); border: 3px solid #16a34a; border-radius: 6px; color: #16a34a; font-size: 28px; font-weight: 900; letter-spacing: 5px; padding: 4px 14px; opacity: .85; }
        .srv .grid { display: grid; grid-template-columns: 1fr 1fr; padding: 14px 22px; border-bottom: 1px solid #f3f4f6; }
        .srv .grid > div:first-child { padding-right: 20px; border-right: 1px solid #f3f4f6; }
        .srv .grid > div:last-child { padding-left: 20px; }
        .srv .sec { font-size: 8px; font-weight: 700; letter-spacing: 2px; color: ${ACCENT}; text-transform: uppercase; margin-bottom: 7px; }
        .srv .b-name { font-weight: 700; font-size: 12px; color: #111827; }
        .srv .b-sub { color: #6b7280; font-size: 10px; margin-top: 3px; text-transform: uppercase; }
        .srv .b-line { color: #6b7280; font-size: 11px; margin-top: 2px; }
        .srv .b-guest { margin-top: 8px; padding-top: 6px; border-top: 1px solid #f3f4f6; }
        .srv .lbl { font-size: 8px; color: #9ca3af; letter-spacing: 1px; text-transform: uppercase; margin-bottom: 3px; }
        .srv .kv { display: flex; gap: 6px; margin-bottom: 3px; }
        .srv .kv span:first-child { color: #9ca3af; font-size: 10px; width: 76px; flex-shrink: 0; }
        .srv .kv span:last-child { color: #111827; font-size: 10px; font-weight: 500; }
        .srv .kv.strong span:last-child { font-weight: 700; font-family: monospace; }
        .srv .items { padding: 0 22px; }
        .srv table { width: 100%; border-collapse: collapse; margin-top: 14px; }
        .srv thead th { background: #f9fafb; border-bottom: 2px solid ${ACCENT}; font-size: 8px; font-weight: 700; letter-spacing: 1.5px; color: #6b7280; text-transform: uppercase; padding: 6px 10px; text-align: left; }
        .srv thead th.r, .srv td.r { text-align: right; }
        .srv td { padding: 9px 10px; border-bottom: 1px solid #f3f4f6; vertical-align: top; font-size: 10px; color: #374151; }
        .srv td .n { font-weight: 600; color: #111827; font-size: 11px; }
        .srv td .s { font-size: 10px; color: #9ca3af; margin-top: 1px; }
        .srv td.amt { font-weight: 600; color: #111827; font-size: 11px; white-space: nowrap; }
        .srv .sum { background: #f9fafb; border-radius: 0 0 5px 5px; padding: 10px; margin-bottom: 14px; }
        .srv .row { display: flex; justify-content: space-between; font-size: 10px; padding: 2px 0; }
        .srv .row span:first-child { color: #6b7280; } .srv .row span:last-child { color: #111827; font-weight: 600; }
        .srv .due { display: flex; justify-content: space-between; align-items: center; background: #fff; border: 1.5px solid ${ACCENT}; border-radius: 5px; padding: 8px 10px; margin-top: 8px; }
        .srv .due .k { font-size: 9px; font-weight: 700; letter-spacing: 1px; color: ${ACCENT}; text-transform: uppercase; }
        .srv .due .k small { display: block; font-size: 8px; color: #9ca3af; letter-spacing: .5px; text-transform: none; font-weight: 500; margin-top: 2px; }
        .srv .due .v { font-size: 16px; font-weight: 800; color: #111827; }
        .srv .notes { margin: 0 22px 12px; font-size: 10px; color: #374151; line-height: 1.55; white-space: pre-line; }
        .srv .paylink { margin: 0 22px 12px; padding: 10px 14px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 5px; }
        .srv .paylink .h { font-size: 8px; font-weight: 700; letter-spacing: 1.5px; color: #1d4ed8; text-transform: uppercase; margin-bottom: 5px; }
        .srv .paylink .t { font-size: 10px; color: #1e40af; margin-bottom: 4px; }
        .srv .paylink .u { font-family: monospace; font-size: 10px; color: #1d4ed8; font-weight: 600; word-break: break-all; text-decoration: none; }
        .srv .bank { margin: 0 22px 12px; border: 1px solid #e5e7eb; border-radius: 5px; overflow: hidden; }
        .srv .bank .h { background: #f9fafb; padding: 5px 12px; border-bottom: 1px solid #e5e7eb; font-size: 8px; font-weight: 700; letter-spacing: 2px; color: #6b7280; text-transform: uppercase; }
        .srv .bank .b { padding: 8px 12px; display: grid; grid-template-columns: 130px 1fr; row-gap: 3px; column-gap: 8px; font-size: 10px; }
        .srv .bank .b span:nth-child(odd) { color: #6b7280; } .srv .bank .b span:nth-child(even) { color: #111827; font-weight: 500; }
        .srv .sp { flex: 1; }
        .srv .ftr { margin: 0 22px; padding: 10px 0 12px; border-top: 1px solid #e5e7eb; display: flex; justify-content: space-between; align-items: flex-end; }
        .srv .ftr .co { font-size: 9px; font-weight: 700; letter-spacing: 2px; text-transform: uppercase; color: #374151; margin-bottom: 3px; }
        .srv .ftr .w { font-size: 8px; color: #9ca3af; line-height: 1.6; }
        .srv .ty { font-family: 'Palatino Linotype', Palatino, 'Book Antiqua', Georgia, serif; font-size: 24px; color: ${ACCENT}; font-style: italic; line-height: 1; }
      `}</style>

      <div className="srv"><div className="pg"><div className="wrap">
        <div className="bar" />

        <div className="hdr">
          <div className="logo">
            <img src={co.logoUrl} alt={co.name} />
            {co.tagline && <div className="tag">{co.tagline}</div>}
          </div>
          <div className="ttl">
            <div>
              <div className="kicker">Additional Services</div>
              <div className="h1">INVOICE</div>
              <div className="no">{inv.invoiceNumber}</div>
              <div className="muted">Issued: {fmtDay(issuedOn, true)}</div>
              <div style={{ fontSize: 9, color: ACCENT, marginTop: 3, fontWeight: 600 }}>Currency: {inv.currency}</div>
            </div>
            {inv.status === 'paid'
              ? <div className="paid">PAID</div>
              : chip && <div className="chip" style={{ borderColor: chip.color, color: chip.color }}>{chip.label}</div>}
          </div>
        </div>

        <div className="grid">
          <div>
            <div className="sec">Bill To</div>
            {billToAgent ? (
              <>
                <div className="b-name">{b.agent!.name}</div>
                {b.agentContact?.name && <div className="b-sub">Attn: {b.agentContact.name}</div>}
                {(b.agentContact?.email ?? b.agent!.email) && <div className="b-line">{b.agentContact?.email ?? b.agent!.email}</div>}
                {b.agentContact?.whatsapp && <div className="b-line">{b.agentContact.whatsapp}</div>}
                {b.agent!.address && <div className="b-line">{b.agent!.address}</div>}
                <div className="b-guest">
                  <div className="lbl">Guest</div>
                  <div className="b-line">{leadGuest}</div>
                </div>
              </>
            ) : (
              <>
                <div className="b-name">{b.customer.name}</div>
                {b.customer.email && <div className="b-line">{b.customer.email}</div>}
                {b.customer.phone && <div className="b-line">{b.customer.phone}</div>}
                {b.customer.nationality && <div className="b-line">{b.customer.nationality}</div>}
                {b.customer.address && <div className="b-line">{b.customer.address}</div>}
                {b.agent && (
                  <div className="b-guest">
                    <div className="lbl">Booked via</div>
                    <div className="b-line">{b.agent.name}</div>
                  </div>
                )}
              </>
            )}
          </div>
          <div>
            <div className="sec">Trip Reference</div>
            {tripRows.map(([k, v]) => (
              <div key={k} className={`kv${k === 'Booking No.' ? ' strong' : ''}`}><span>{k}</span><span>{v}</span></div>
            ))}
          </div>
        </div>

        <div className="items">
          <table>
            <thead>
              <tr>
                <th>Description</th>
                {showGuestCol && <th>Guest</th>}
                <th className="r">Qty</th>
                <th className="r">Unit Price</th>
                <th className="r">Amount</th>
              </tr>
            </thead>
            <tbody>
              {inv.items.map(i => (
                <tr key={i.id}>
                  <td><div className="n">{i.name}</div>{i.description && <div className="s">{i.description}</div>}</td>
                  {showGuestCol && <td>{i.guestLabel ?? '—'}</td>}
                  <td className="r">{plural(i.quantity, i.unit)}</td>
                  <td className="r">{money(i.unitPrice)}</td>
                  <td className="r amt">{money(i.quantity * i.unitPrice)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="sum">
            <div className="row"><span>Subtotal</span><span>{money(inv.subtotal)}</span></div>
            {vatAmt > 0 && <div className="row"><span>VAT ({inv.vatPercent}%)</span><span>{money(vatAmt)}</span></div>}
            <div className="due">
              <div className="k">{inv.status === 'paid' ? 'Total Paid' : 'Total Due'}{inv.dueDate && inv.status !== 'paid' && <small>Payable before {fmtDay(inv.dueDate)}</small>}</div>
              <div className="v">{money(inv.total)}</div>
            </div>
          </div>
        </div>

        {inv.notes && <div className="notes">{inv.notes}</div>}

        {inv.paymentLink && (
          <div className="paylink">
            <div className="h">Pay Online</div>
            <div className="t">Click the link below to complete your payment securely:</div>
            <a className="u" href={inv.paymentLink} target="_blank" rel="noreferrer">{inv.paymentLink}</a>
          </div>
        )}

        {bankRows.length > 0 && (
          <div className="bank">
            <div className="h">Bank Details</div>
            <div className="b">
              {bankRows.filter(([, v]) => v).map(([k, v]) => (
                <React.Fragment key={k}><span>{k}</span><span>: {v}</span></React.Fragment>
              ))}
            </div>
          </div>
        )}

        <div className="sp" />
        <div className="ftr">
          <div>
            <div className="co">{co.name}</div>
            <div className="w">{co.website}</div>
            <div className="w">{co.address.split(',').pop()?.trim() || 'Bali, Indonesia'}</div>
          </div>
          <div className="ty">Thank you</div>
        </div>
        <div className="bar" />
      </div></div></div>
    </>
  )
}
