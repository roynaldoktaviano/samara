// Types + helpers of one Sales Pipeline deal, shared by the board (SalesPipeline.tsx) and the
// deal page (DealProfile.tsx).
import type { LeadStage, LeadLostReason, DealPaymentStatus } from '@/lib/lead-pipeline'
import type { WhatsappBrand } from '@/lib/whatsapp-brands'
import { leadDealName, type DealTripType } from '@/lib/deal-name'
import type { OpenTaskStub } from '@/components/leads/DealTasks'

export const TRIP_TYPE_LABEL: Record<DealTripType, string> = { PRIVATE_CHARTER: 'Private Charter', OPEN_TRIP: 'Open Trip' }

export const WA_GREEN = '#25D366'
export const IG_PINK = '#E1306C'
export const FB_BLUE = '#0866FF'
export const UNOWNED = '__unowned__'

export const ASSIGN_REASON_LABEL = { AUTO_DISTRIBUTION: 'Auto distribution', CLAIM: 'Self-claimed', MANUAL: 'Set by admin', STAGNANT: 'Reassigned (24h without follow-up)' }

export interface PipelineChat {
  id: string; brand: WhatsappBrand; lastMessageAt: string; lastMessagePreview: string | null; unreadCount: number
  lastInboundAt: string | null; lastOutboundAt: string | null
}
export interface DealNote { id: string; kind: string; body: string; createdAt: string; createdBy: { name: string | null } | null }
// One card = one DEAL (src/lib/deal-maker.ts); `id` is the deal id, `leadId` / `customerId` the person.
export interface PipelineLead {
  id: string; leadId: string | null; customerId: string | null; orderId: string | null; freshsalesDealId: string | null
  // Freshsales deal name of a history deal with no person (Freshsales deal without contact)
  fsDealName: string | null
  // Name sales typed over the automatic one (POST /api/deals/[id]/name); null = automatic
  customName: string | null
  brand: WhatsappBrand; channel: string | null; notes: DealNote[]
  // Open tasks (Add task) — the card's task icon
  openTasks: OpenTaskStub[]
  paymentStatus: DealPaymentStatus | null
  stageChanges: { id: string; fromStage: LeadStage | null; toStage: LeadStage; changedAt: string; source: string }[]
  name: string; phone: string | null; email: string | null; stage: LeadStage; stageUpdatedAt: string | null
  // Agent deal: the guest it's for (names the deal) and the agent it came through
  guestName: string | null; bookingType: string | null; agentName: string | null; agentId: string | null
  /** What the guest asked, from the deal's newest enquiry (cut to 240 chars) */
  request: string | null
  leadQuality: 'HOT' | 'WARM' | 'COLD' | null; guestCount: number | null; travelStartDate: string | null
  travelEndDate: string | null; travelSeason: string | null; productInterest: string | null
  budgetMin: number | null; budgetMax: number | null; budgetCurrency: string | null
  lastInboundAt: string | null; lastOutboundAt: string | null
  lostReason: LeadLostReason | null; createdAt: string
  source: string | null
  tripType: DealTripType | null; tripAmount: number | null; tripAmountCurrency: string | null
  booking: {
    id: string; bookingCode: string; status: string; totalPrice: number; depositPaid: number; startDate: string; endDate: string
    guestCount: number; source: string; tripType: DealTripType; currency: string; destination: string | null
    yacht: { name: string } | null; destinationRef: { name: string } | null; openTrip: { destination: string | null } | null
    customer: { id: string; name: string }
  } | null
  instagramConversations: { id: string; platform: 'INSTAGRAM' | 'MESSENGER'; brand: WhatsappBrand | null; lastMessageAt: string; lastMessagePreview: string | null }[]
  ownerAssignedAt: string | null
  assignmentLogs: { id: string; reason: 'AUTO_DISTRIBUTION' | 'CLAIM' | 'MANUAL' | 'STAGNANT'; createdAt: string; fromUser: { name: string | null; email: string } | null; toUser: { name: string | null; email: string } | null }[]
  owner: { id: string; name: string | null; email: string } | null
  destination: { name: string } | null
  _count: { inquiries: number; instagramConversations: number }
  whatsappConversations: PipelineChat[]
}
export interface SalesUser { id: string; name: string | null; email: string }

export function relTime(iso: string) {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

// Card value, like the $ on a Freshsales deal: the booking total once booked, else the trip
// amount sales quoted on the lead, else its budget (marked as an estimate).
export function dealValue(l: PipelineLead): { amount: number; currency: string; estimate: boolean } | null {
  if (l.booking) return { amount: l.booking.totalPrice, currency: l.booking.currency || 'USD', estimate: false }
  if (l.tripAmount) return { amount: l.tripAmount, currency: l.tripAmountCurrency || 'USD', estimate: false }
  const v = l.budgetMax ?? l.budgetMin
  return v ? { amount: v, currency: l.budgetCurrency || 'USD', estimate: true } : null
}

export function money(amount: number, currency: string) {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount)
  } catch {
    return `${currency} ${Math.round(amount).toLocaleString('en-US')}`
  }
}

export const SHORT_DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: '2-digit' })
export const STAMP = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' })

export const isClosedStage = (s: LeadStage) => s === 'CLOSED_WON' || s === 'CLOSED_LOST'
export const autoDealTitle = (l: PipelineLead) => l.fsDealName ?? leadDealName({ ...l, customName: null })
export const dealTitle = (l: PipelineLead) => l.customName?.trim() || autoDealTitle(l)
// Who the enquiry came through, when the deal is named after someone else (an agent's guest)
export const dealViaAgent = (l: PipelineLead) => (l.guestName && l.guestName.trim().toLowerCase() !== l.name.trim().toLowerCase() ? l.agentName ?? l.name : null)
