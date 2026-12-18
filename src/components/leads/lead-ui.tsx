'use client'

// Small pieces shared by the Leads list and the Contact profile (src/components/contacts).
import { FileDown, MailCheck } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import { formatDate } from '@/lib/format'

// Select value for "no owner" (a Radix SelectItem can't use an empty string).
export const UNOWNED_OWNER = '__unowned__'

// GET /api/leads/sales-owners — reps a lead can be given to (resigned / inactive left out).
export type SalesOwnerOption = { id: string; name: string | null; email: string; status: 'away' | 'on leave' | null }

export const nameInitials = (name?: string | null) =>
  (name ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('') || '?'

// Underline-style tab (overrides the pill look of the shared TabsTrigger).
export const DETAIL_TAB = 'flex-none h-auto rounded-none border-0 border-b-2 border-transparent bg-transparent px-3 pt-1 pb-2.5 -mb-px text-muted-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none dark:data-[state=active]:border-primary dark:data-[state=active]:bg-transparent'

export function TabCount({ n }: { n: number }) {
  return <span className="ml-1 rounded-full bg-muted px-1.5 text-[11px] font-medium text-muted-foreground tabular-nums">{n}</span>
}

// "I understand the chats move too" — must be ticked before an owner change goes through.
export function OwnerChangeAck({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <label className="flex items-start gap-2.5 rounded-lg border bg-muted/30 px-3 py-2.5 text-sm cursor-pointer select-none">
      <Checkbox checked={checked} onCheckedChange={v => onChange(v === true)} disabled={disabled} className="mt-0.5" />
      <span>{label}</span>
    </label>
  )
}

// Was a subscriber (newsletter / lead-magnet sign-up) before becoming a lead
export function SubscriberPill({ subscriber }: { subscriber?: { source: string; subscribedAt: string } | null }) {
  if (!subscriber) return null
  const via = subscriber.source === 'LEAD_MAGNET' ? 'lead-magnet form' : subscriber.source === 'NEWSLETTER' ? 'newsletter form' : subscriber.source.toLowerCase()
  return (
    <span title={`Subscriber since ${formatDate(subscriber.subscribedAt)} (${via})`}
      className="inline-flex items-center gap-0.5 rounded-full bg-teal-100 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-teal-700 dark:bg-teal-950 dark:text-teal-300">
      <MailCheck className="size-2.5" /> Subscriber
    </span>
  )
}

// Asked for a lead-magnet PDF (the PDFs on hover)
export function LeadMagnetPill({ sends }: { sends?: { destinationName: string | null }[] }) {
  if (!sends?.length) return null
  const names = [...new Set(sends.map(s => s.destinationName).filter(Boolean))]
  return (
    <span title={`Lead magnet PDF${names.length ? `: ${names.join(', ')}` : ''}`}
      className="inline-flex items-center gap-0.5 rounded-full bg-violet-100 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-violet-700 dark:bg-violet-950 dark:text-violet-300">
      <FileDown className="size-2.5" /> Lead Magnet
    </span>
  )
}

// The Marketing › Lead Magnet request a LEAD_MAGNET inquiry was made from
export const leadMagnetSendIdOf = (inq: { source: string; rawPayload?: unknown }): string | null => {
  if (inq.source !== 'LEAD_MAGNET' || !inq.rawPayload || typeof inq.rawPayload !== 'object') return null
  const id = (inq.rawPayload as Record<string, unknown>).leadMagnetSendId
  return typeof id === 'string' ? id : null
}
