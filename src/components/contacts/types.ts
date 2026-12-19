import type { AttributionInquiry } from '@/components/shared/InquiryAttributionDialog'
import type { LeadStage } from '@/lib/lead-pipeline'
import type { LeadEntrySource } from '@/lib/lead-entry-source'
import type { ContactTag } from '@/lib/contact-tags'

/** GET /api/contacts/profile — who this person is across Leads / Guests / Marketing. */
export interface ContactPerson {
  leads: {
    id: string; name: string; stage: LeadStage; createdAt: string; entrySource: LeadEntrySource | null
    customerLinkSource: 'AUTO' | 'MANUAL' | null; email: string | null
    owner: { id: string; name: string | null } | null; hasOpenDeal: boolean
  }[]
  primaryLeadId: string | null
  hiddenLeadCount: number
  customer: { id: string; name: string; email: string | null; owner: { id: string; name: string | null } | null } | null
  customerHidden: boolean
  /** Duplicate guest profiles of the same person (same name + same email / phone). */
  otherGuests: { id: string; name: string; email: string | null }[]
  subscriber: { id: string; email: string; name: string | null } | null
  emails: string[]
  /** Same tags as the Contacts list (src/lib/contact-tags.ts). */
  tags: ContactTag[]
}

/** GET /api/leads/[id] (detail) — the fields the profile shows. */
export interface ContactLeadDetail {
  id: string
  name: string
  firstName?: string | null
  email?: string | null
  phone?: string | null
  instagram?: string | null
  nationality?: string | null
  notes?: string | null
  createdAt: string
  stage: LeadStage
  entrySource?: LeadEntrySource | null
  productInterest?: string | null
  destinationId?: string | null
  destination?: { name: string } | null
  travelStartDate?: string | null
  travelEndDate?: string | null
  travelSeason?: string | null
  guestCount?: number | null
  leadQuality?: string | null
  budgetMin?: number | null
  budgetMax?: number | null
  budgetCurrency?: string | null
  tripAmount?: number | null
  tripAmountCurrency?: string | null
  bookingId?: string | null
  dealName?: string
  dealId?: string | null
  deals?: ContactDeal[]
}

export interface ContactDeal {
  id: string
  name: string
  stage: LeadStage
  brand?: string | null
  tripType?: string | null
  amount?: number | null
  currency?: string | null
  createdAt: string
  lostReason?: string | null
  owner?: { id: string; name: string | null } | null
  booking?: { id: string; bookingCode: string } | null
  /** Agent deal: the guest it is for (when an agent enquires for a client) */
  guestName?: string | null
  /** The travel agent the deal came through */
  agent?: { id: string; name: string } | null
}

export interface ContactTrip {
  id: string
  bookingCode: string
  tripType: string
  startDate: string
  endDate: string
  destination: string
  status: string
  totalPrice: number
  yachtName: string
  tripTitle: string
  isLead: boolean
  cabin: string
  isWaitingList?: boolean
  wlStatus?: string
  dealName?: string | null
  currency?: string
  bookerName?: string
  pipelineLead?: { id: string; stage: LeadStage; ownerName: string | null } | null
}

/** GET /api/customers/[id] — guest profile + trip history. */
export interface ContactGuestDetail {
  id: string
  name: string
  gender?: string | null
  email?: string | null
  phone?: string | null
  passport?: string | null
  passportExpiry?: string | null
  dateOfBirth?: string | null
  address?: string | null
  nationality?: string | null
  emergencyContact?: string | null
  dietaryRequirements?: string | null
  allergies?: string | null
  equipmentSizes?: string | null
  operationalNotes?: string | null
  drinkPreferences?: string | null
  createdAt: string
  owner?: { id: string; name: string } | null
  tripHistory: ContactTrip[]
  /** The guest's deals (isDeal) + pre-Deal pipeline leads, newest first. */
  pipelineLeads?: { id: string; dealName: string; stage: LeadStage; ownerName: string | null; createdAt: string; isDeal?: boolean; guestName?: string | null; agent?: { id: string; name: string } | null }[]
}

export interface ContactInquiry extends AttributionInquiry {
  id: string
  source: string
  rawPayload?: unknown
  checkInDate?: string | null
  checkOutDate?: string | null
  guestCount?: number | null
  tripType?: string | null
  message?: string | null
  website?: string | null
  url?: string | null
  whatsappConversationId?: string | null
  /** The deal this enquiry opened or joined (src/lib/deal-maker.ts). */
  dealId?: string | null
  createdAt: string
}

export interface ContactPageView {
  id: string
  url: string
  referrer?: string | null
  title?: string | null
  occurredAt: string
}

/** GET /api/contacts/marketing */
export interface ContactMarketing {
  emails: string[]
  subscribers: { id: string; email: string; brand: string | null; source: string; status: string; subscribedAt: string; unsubscribedAt: string | null; website: string | null; pageUrl: string | null; isJunk: boolean }[]
  leadMagnets: {
    id: string; email: string; brand: string; destinationName: string | null; pageUrl: string | null; status: string; sentAt: string | null; createdAt: string
    openedAt: string | null; openCount: number; downloadedAt: string | null; downloadCount: number; clickedAt: string | null; clickCount: number; repliedAt: string | null
  }[]
  welcomes: { id: string; email: string; brand: string; status: string; sentAt: string | null; createdAt: string }[]
  unsubscribes: { email: string; reason: string | null; createdAt: string }[]
  campaigns: {
    id: string; email: string; status: string; sentAt: string | null; openedAt: string | null; openCount: number
    clickedAt: string | null; clickCount: number; lastClickUrl: string | null; unsubscribedAt: string | null
    campaignId: string; campaignName: string; subject: string
  }[]
  newsletters: {
    id: string; email: string; status: string; createdAt: string; openedAt: string | null; openCount: number
    clickedAt: string | null; clickCount: number; lastClickUrl: string | null; subject: string
  }[]
  /** Visits that ended in their newsletter / lead-magnet forms (not claimed onto a lead) */
  pageViews: ContactPageView[]
}

/** GET /api/contacts/related — trips with their party + everyone they travelled with. */
export interface ContactRelated {
  trips: {
    bookingId: string; bookingCode: string; status: string; startDate: string; endDate: string; name: string
    role: 'BOOKER' | 'GUEST'; source: string
    agent: { id: string; name: string } | null
    salesperson: string | null
    contact: { leadId: string; name: string; ownerName: string | null; canOpen: boolean } | null
    booker: { customerId: string; name: string; isMe: boolean; canOpen: boolean }
    party: { customerId: string; name: string; isLeadGuest: boolean; cabin: string | null; isBooker: boolean; isMe: boolean; canOpen: boolean }[]
    unnamedCount: number
  }[]
  people: {
    customerId: string; name: string; email: string | null; phone: string | null; nationality: string | null
    canOpen: boolean; tripsTogether: number; lastTrip: string; bookedForMe: number; bookedByMe: number
  }[]
}
