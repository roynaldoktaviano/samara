import type { EnquiryChannels } from '@/lib/enquiry-channels'

// Under an Enquiries number: how many came through a lead form, a lead magnet (PDF) and a direct
// contact (WhatsApp / Instagram / Facebook).

const int = (v: number) => v.toLocaleString('en-US')

/** stacked: one per line, zeros left out (table cells); otherwise one line with all three. */
export function EnquiryBreakdown({ channels: c, stacked }: { channels: EnquiryChannels; stacked?: boolean }) {
  const contact = c.wa + c.ig + c.fb
  const which = ([['WA', c.wa], ['IG', c.ig], ['FB', c.fb]] as const).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${int(n)}`).join(', ')
  const parts = ([
    ['Lead form', c.form, ''], ['Lead magnet', c.leadMagnet, ''], ['Contact', contact, which && ` (${which})`],
  ] as const).filter(([, n]) => !stacked || n > 0)
  if (stacked) return <>{parts.map(([k, n, more]) => <span key={k} className="block text-[10px] font-normal text-muted-foreground whitespace-nowrap">{k} {int(n)}{more}</span>)}</>
  return <>{parts.map(([k, n, more], i) => <span key={k}>{i > 0 && ' · '}<span className="whitespace-nowrap">{k} <strong className="font-semibold text-foreground">{int(n)}</strong>{more}</span></span>)}</>
}
