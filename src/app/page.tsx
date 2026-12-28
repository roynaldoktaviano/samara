'use client'

import React, { useState, useEffect, useCallback, useRef } from 'react'
import { useSession, signOut, signIn } from 'next-auth/react'
import { SalesOnlineToggle } from '@/components/leads/SalesOnlineToggle'
import { useRouter } from 'next/navigation'
import { ThemeToggle } from '@/components/ThemeToggle'
import { TenantTheme } from '@/components/TenantTheme'
import { usePageTransition } from '@/components/PageTransitionOverlay'
import { getTenantBranding } from '@/lib/tenant-branding'
import { formatRelative } from '@/lib/format'
import { motion, AnimatePresence } from 'framer-motion'
import { toast } from 'sonner'
import { parseChatLink, parseLeadLink, NEW_LEAD_NOTIFICATION_TYPES } from '@/lib/chat-link'
import { SidebarProvider, Sidebar, SidebarContent, SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarHeader, SidebarFooter, SidebarTrigger } from '@/components/ui/sidebar'
import { Anchor, Calendar, LogOut, ChevronDown, Ship, UserCog, CreditCard, Bell, CheckCheck, Clock, CheckCircle2, XCircle, Briefcase, Tag, Shield, TrendingUp, TrendingDown, Building2, UserPen, Eye, EyeOff, ShoppingCart, ClipboardList, Boxes, ArrowRightLeft, Package, MapPin, IdCard, Wallet, Banknote, Compass, Send, LayoutTemplate, UserPlus, Globe, Image, FileText, MessageCircle, Mail, Receipt, Percent, PackagePlus, CalendarCheck, CalendarOff, HandCoins } from 'lucide-react'
import { chatInboxRole, hrAccessRole, HR_ACCESS_ROLES, roleMatches } from '@/lib/role-utils'
import { type View, type NavItem, NAV_GROUPS, MARKETING_SUB_GROUPS, navigationItems } from '@/lib/nav-items'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import EmailSignatureDialog from '@/components/profile/EmailSignatureDialog'
import EmailSendingDialog from '@/components/profile/EmailSendingDialog'
import Dashboard from '@/components/dashboard/Dashboard'
import Yachts from '@/components/yachts/Yachts'
import Destinations from '@/components/destinations/Destinations'
import Bookings from '@/components/bookings/Bookings'
import Customers from '@/components/customers/Customers'
import Leads from '@/components/leads/Leads'
import CalendarView from '@/components/calendar/CalendarViewFixed'
import WorkCalendar from '@/components/calendar/WorkCalendar'
import Expenses from '@/components/expenses/Expenses'
import Maintenance from '@/components/maintenance/Maintenance'
import OpenTrips from '@/components/open-trips/OpenTrips'
import UsersPage from '@/components/users/Users'
import RolesPermissionsPage from '@/components/roles/RolesPermissions'
import Payments from '@/components/payments/Payments'
import TripSheet from '@/components/payments/TripSheet'
import SalesInvoicesPage from '@/components/service-invoices/SalesInvoicesPage'
import MyServiceRequests from '@/components/service-invoices/MyServiceRequests'
import PurchaseOrderPayments from '@/components/finance/PurchaseOrderPayments'
import POReimbursements from '@/components/finance/POReimbursements'
import BusinessTripReimbursements from '@/components/finance/BusinessTripReimbursements'
import AgentClawbacks from '@/components/finance/AgentClawbacks'
import FlywireLinks from '@/components/finance/flywire/FlywireLinks'
import DeliveryFeePayments from '@/components/finance/DeliveryFeePayments'
import DeliveryFeeReimbursements from '@/components/finance/DeliveryFeeReimbursements'
import AgentLeadsPage from '@/components/agents/AgentLeadsPage'
import Agents from '@/components/agents/Agents'
import Vouchers from '@/components/vouchers/Vouchers'
import ActivityLog from '@/components/activity/ActivityLog'
import DocumentVersionControlProto from '@/components/documents/DocumentVersionControlProto'
import Statistics from '@/components/statistics/Statistics'
import SalesStats from '@/components/statistics/SalesStats'
import LeadsStats from '@/components/leads/LeadsStats'
import WonAttribution from '@/components/statistics/WonAttribution'
import PurchasingOverview from '@/components/purchasing/PurchasingOverview'
import PurchasingItemsPage from '@/components/purchasing/items/ItemsPage'
import PurchasingItemTypesPage from '@/components/purchasing/item-types/ItemTypesPage'
import PurchasingLocationsPage from '@/components/purchasing/locations/LocationsPage'
import PurchasingRequestsPage from '@/components/purchasing/requests/RequestsPage'
import MyApprovalsPage from '@/components/approvals/MyApprovalsPage'
import PurchasingOrdersPage from '@/components/purchasing/OrdersAndDeliveryFees'
import PurchasingServicesPage from '@/components/purchasing/services/ServicesPage'
import PurchasingStockPage from '@/components/purchasing/stock/StockPage'
import PurchasingTransfersPage from '@/components/purchasing/transfers/TransfersPage'
import PurchasingExceptionsPage from '@/components/purchasing/exceptions/ExceptionsPage'
import PurchasingReportsPage from '@/components/purchasing/reports/ReportsPage'
import PurchasingWithdrawalsPage from '@/components/purchasing/reports/WithdrawalsPage'
import PurchasingUsageStatsPage from '@/components/purchasing/reports/UsageStatsPage'
import PurchasingTripUsagePage from '@/components/purchasing/reports/TripUsagePage'
import PurchasingStockCountsPage from '@/components/purchasing/stock-counts/StockCountsPage'
import PurchasingInitialStockOpnamePage from '@/components/purchasing/initial-stock-opname/InitialStockOpnamePage'
import PurchasingSuppliersPage from '@/components/purchasing/suppliers/SuppliersPage'
import InventoryItemsPage from '@/components/inventory/items/ItemsPage'
import InventoryRoomsPage from '@/components/inventory/rooms/RoomsPage'
import InventoryOpnamePage from '@/components/inventory/opname/OpnamePage'
import PosCategoriesPage from '@/components/pos/categories/PosCategoriesPage'
import PosMenuPage from '@/components/pos/menu/PosMenuPage'
import PosRecipesPage from '@/components/pos/recipes/PosRecipesPage'
import PosPackagesPage from '@/components/pos/packages/PosPackagesPage'
import PosDiscountsPage from '@/components/pos/discounts/PosDiscountsPage'
import PosBillingHistoryPage from '@/components/pos/billing/PosBillingHistoryPage'
import EmployeesPage from '@/components/hr/EmployeesPage'
import HROverview from '@/components/hr/HROverview'
import LeaveRequestsPage from '@/components/hr/LeaveRequestsPage'
import MyLeaveRequestsPage from '@/components/hr/MyLeaveRequestsPage'
import MyWorksPage from '@/components/my-works/MyWorksPage'
import BusinessTripsPage from '@/components/hr/BusinessTripsPage'
import MyBusinessTripsPage from '@/components/hr/MyBusinessTripsPage'
import MyPurchaseRequestsPage from '@/components/purchasing/MyPurchaseRequestsPage'
import RecruitmentRequestsPage from '@/components/hr/RecruitmentRequestsPage'
import MyRecruitmentRequestsPage from '@/components/hr/MyRecruitmentRequestsPage'
import OvertimeRequestsPage from '@/components/hr/OvertimeRequestsPage'
import MyOvertimePage from '@/components/hr/MyOvertimePage'
import MyLoansPage from '@/components/hr/MyLoansPage'
import CandidatesPage from '@/components/hr/CandidatesPage'
import OnboardingPage from '@/components/hr/OnboardingPage'
import EntitiesAssignmentsPage from '@/components/hr/EntitiesAssignmentsPage'
import CompensationPage from '@/components/hr/CompensationPage'
import PerformanceReviewsPage from '@/components/hr/PerformanceReviewsPage'
import PayrollPage from '@/components/hr/PayrollPage'
import AttendanceRecapPage from '@/components/hr/AttendanceRecapPage'
import NationalHolidaysPage from '@/components/hr/NationalHolidaysPage'
import EmployeeLoansPage from '@/components/hr/EmployeeLoansPage'
import BoatDocumentsPage from '@/components/hr/BoatDocumentsPage'
import HrDrivePage from '@/components/hr/drive/HrDrivePage'
import { parseDriveLink } from '@/lib/hr-drive'
import SeparationPage from '@/components/hr/SeparationPage'
import EmailInboxPage from '@/components/email-inbox/EmailInboxPage'
import UnifiedInbox from '@/components/chat/UnifiedInbox'
import ResponsiveTables from '@/components/ResponsiveTables'
import WhatsappDistributionSettings from '@/components/whatsapp/WhatsappDistributionSettings'
import WhatsappTemplateSettings from '@/components/whatsapp/WhatsappTemplateSettings'
import WhatsappProfileSettings from '@/components/whatsapp/WhatsappProfileSettings'
import ChatResponseTime from '@/components/chat/ChatResponseTime'
import NotificationHealth from '@/components/chat/NotificationHealth'
import { PushNotificationSettings } from '@/components/PushNotificationSettings'
import { PushHealthBanner } from '@/components/PushHealthBanner'
import SalesPipeline from '@/components/leads/SalesPipeline'
import FreshsalesArchive from '@/components/freshsales/FreshsalesArchive'
import Banks from '@/components/banks/Banks'
import MarketingBrands from '@/components/marketing/brands/Brands'
import TncPdfSettings from '@/components/settings/TncPdfSettings'
import ResetBookingCounter from '@/components/settings/ResetBookingCounter'
import CompanySettings from '@/components/settings/CompanySettings'
import FinanceStats from '@/components/statistics/FinanceStats'
import FinanceRevenueTable from '@/components/statistics/FinanceRevenueTable'
import SalesPerformanceTable from '@/components/statistics/SalesPerformanceTable'
import TripStatsTable from '@/components/statistics/TripStatsTable'
import CampaignsPage from '@/components/marketing/campaigns/CampaignsPage'
import TemplatesPage from '@/components/marketing/templates/TemplatesPage'
import EmailFontsPage from '@/components/marketing/fonts/EmailFontsPage'
import AudiencesPage from '@/components/marketing/audiences/AudiencesPage'
import SubscribersPage from '@/components/marketing/subscribers/SubscribersPage'
import LeadMagnetPage from '@/components/marketing/lead-magnet/LeadMagnetPage'
import CommentsPage from '@/components/marketing/comments/CommentsPage'
import ContactsShell, { CONTACTS_VIEWS, isContactsView, type ContactsView } from '@/components/contacts/ContactsShell'
import AllContacts from '@/components/contacts/AllContacts'
import LeadMagnetTemplatePage from '@/components/marketing/lead-magnet/LeadMagnetTemplatePage'
import SubscriberTemplatePage from '@/components/marketing/subscribers/SubscriberTemplatePage'
import AutomationsHub from '@/components/marketing/automations/AutomationsHub'
import CommandCenterPage from '@/components/marketing/dashboard/CommandCenterPage'
import PerformancePage from '@/components/marketing/performance/PerformancePage'
import CollaborationBooksReport from '@/components/marketing/reports/CollaborationBooksReport'
import SheetSyncLog from '@/components/marketing/reports/SheetSyncLog'
import MetaCapiLog from '@/components/marketing/reports/MetaCapiLog'
import MetaAdsPage from '@/components/marketing/meta-ads/MetaAdsPage'
import GoogleAdsPage from '@/components/marketing/google-ads/GoogleAdsPage'
import MediaKit from '@/components/marketing/MediaKit'
import ContentStudioPage from '@/components/marketing/content/ContentStudioPage'
import CampaignHubPage from '@/components/marketing/campaign/CampaignHubPage'

const FINANCE_TABS = [
  { key: 'summary',           label: 'Revenue Summary'   },
  { key: 'overview',          label: 'Finance Overview'  },
  { key: 'sales-performance', label: 'Sales Performance' },
  { key: 'trip-stats',        label: 'Trip Stats'        },
] as const
type FinanceTab = typeof FINANCE_TABS[number]['key']

function FinanceTabView() {
  const [tab, setTab] = useState<FinanceTab>('summary')
  return (
    <div className="space-y-4">
      <div className="flex gap-1 border-b overflow-x-auto">
        {FINANCE_TABS.map(t => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={`shrink-0 whitespace-nowrap px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${tab === t.key ? 'border-brand text-brand' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'summary'           && <FinanceRevenueTable />}
      {tab === 'overview'          && <FinanceStats />}
      {tab === 'sales-performance' && <SalesPerformanceTable />}
      {tab === 'trip-stats'        && <TripStatsTable />}
    </div>
  )
}

const roleBadgeColor: Record<string, string> = {
  SUPER_ADMIN: 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300',
  ADMIN:      'bg-purple-100 text-purple-700 dark:bg-purple-500/15 dark:text-purple-300',
  OWNER:      'bg-violet-100 text-violet-800 dark:bg-violet-500/20 dark:text-violet-200',
  SALES:      'bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300',
  FINANCE:    'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
  MARKETING:  'bg-orange-100 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300',
  PURCHASING: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
  WAREHOUSE:  'bg-teal-100 text-teal-700 dark:bg-teal-500/15 dark:text-teal-300',
  HR:         'bg-pink-100 text-pink-700 dark:bg-pink-500/15 dark:text-pink-300',
}

const roleLabel: Record<string, string> = {
  SUPER_ADMIN: 'Super Admin',
  ADMIN:      'Admin',
  OWNER:      'Owner',
  SALES:      'Sales',
  FINANCE:    'Finance',
  MARKETING:  'Marketing',
  PURCHASING: 'Purchasing',
  WAREHOUSE:  'Warehouse',
  HR:         'HR',
}

interface Notification {
  id: string
  type: string
  title: string
  body: string
  isRead: boolean
  paymentId: string | null
  bookingId: string | null
  orderId: string | null
  requestId: string | null
  legalDocumentId: string | null
  link: string | null
  createdAt: string
}

const NOTIF_ICON: Record<string, React.ElementType> = {
  PAYMENT_SUBMITTED:      Clock,
  PAYMENT_CONFIRMED:      CheckCircle2,
  PAYMENT_REJECTED:       XCircle,
  INVOICE_READY:          CreditCard,
  DEPOSIT_DUE_H2:         Bell,
  DEPOSIT_DUE_H1:         Bell,
  DEPOSIT_DUE_H0:         Bell,
  DEPOSIT_OVERDUE:        Bell,
  PO_ORDERED:             ShoppingCart,
  PO_IN_TRANSIT:          ArrowRightLeft,
  PO_RECEIVED:            CheckCircle2,
  PO_PARTIALLY_RECEIVED:  CheckCircle2,
  REQUEST_ORDER_SUBMITTED: ClipboardList,
  PR_VERIFY_REMINDER:     Clock,
  LEGAL_DOC_EXPIRING:     Building2,
  PO_PAYMENT_REQUESTED:   Wallet,
  PO_PAYMENT_PAID:        CheckCircle2,
  PO_PAID_BY_PURCHASING: CheckCircle2,
  PO_REIMBURSEMENT_REQUESTED: Banknote,
  PO_REIMBURSEMENT_PAID:      CheckCircle2,
  PO_FULLY_PAID:              CheckCircle2,
}
const NOTIF_COLOR: Record<string, string> = {
  PAYMENT_SUBMITTED: 'text-warning',
  PAYMENT_CONFIRMED: 'text-success',
  PAYMENT_REJECTED:  'text-destructive',
  INVOICE_READY:     'text-violet-600 dark:text-violet-400',
  DEPOSIT_DUE_H2:    'text-warning',
  DEPOSIT_DUE_H1:    'text-warning',
  DEPOSIT_DUE_H0:    'text-destructive',
  DEPOSIT_OVERDUE:   'text-destructive',
  REQUEST_ORDER_SUBMITTED: 'text-info',
  LEGAL_DOC_EXPIRING: 'text-destructive',
  PR_VERIFY_REMINDER: 'text-destructive',
  PO_PAYMENT_REQUESTED: 'text-warning',
  PO_PAYMENT_PAID: 'text-success',
  PO_PAID_BY_PURCHASING: 'text-success',
  PO_REIMBURSEMENT_REQUESTED: 'text-warning',
  PO_REIMBURSEMENT_PAID: 'text-success',
  PO_FULLY_PAID: 'text-success',
}

// One AudioContext for the whole page. A context made outside a user gesture starts 'suspended'
// (always on iOS / Safari, and on Chrome before the first interaction), and the chime always plays
// from a fetch callback — so the context is unlocked on the first tap / key press (see
// unlockChime, wired up in Home) and resumed before each chime. A new context per chime also
// leaked an audio thread every time.
let chimeCtx: AudioContext | null = null
function getChimeCtx(): AudioContext | null {
  if (chimeCtx) return chimeCtx
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    chimeCtx = new AudioCtx()
  } catch { /* AudioContext not supported */ }
  return chimeCtx
}
function unlockChime() {
  const ctx = getChimeCtx()
  if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {})
}

function playChime() {
  try {
    const ctx = getChimeCtx()
    if (!ctx) return
    // 'suspended', or 'interrupted' (WebKit, after the app was in the background)
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    ([
      [880, 0,    0.5],
      [659, 0.18, 0.5],
    ] as [number, number, number][]).forEach(([freq, delay, dur]) => {
      const osc  = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.type = 'sine'
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0, ctx.currentTime + delay)
      gain.gain.linearRampToValueAtTime(0.15, ctx.currentTime + delay + 0.04)
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + delay + dur)
      osc.start(ctx.currentTime + delay)
      osc.stop(ctx.currentTime + delay + dur + 0.05)
    })
  } catch { /* AudioContext not supported */ }
}

function PurchasingComingSoon({ title, desc }: { title: string; desc: string }) {
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-2xl font-bold tracking-tight">{title}</h2>
        <p className="text-muted-foreground text-sm mt-1">{desc}</p>
      </div>
      <div className="rounded-lg border border-dashed p-12 text-center text-muted-foreground">
        <ShoppingCart className="h-8 w-8 mx-auto mb-3 opacity-30" />
        <p className="text-sm font-medium">Coming soon</p>
        <p className="text-xs mt-1">This feature is currently in development</p>
      </div>
    </div>
  )
}

function MarketingComingSoon({ title, desc, icon: Icon }: { title: string; desc: string; icon: React.ElementType }) {
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-2xl font-bold tracking-tight">{title}</h2>
        <p className="text-muted-foreground text-sm mt-1">{desc}</p>
      </div>
      <div className="rounded-lg border border-dashed p-12 text-center text-muted-foreground">
        <Icon className="h-8 w-8 mx-auto mb-3 opacity-30" />
        <p className="text-sm font-medium">Coming soon</p>
        <p className="text-xs mt-1">This feature is currently in development</p>
      </div>
    </div>
  )
}

const dropdownVariants = {
  hidden:  { opacity: 0, scale: 0.95, y: -6 },
  visible: { opacity: 1, scale: 1,    y: 0  },
}

// Opacity-only — no x/y/scale here. Any of those makes Framer Motion apply a persistent
// `transform` style to the wrapping motion.div (even at rest, e.g. `translateY(0px)`),
// which breaks `position: sticky` for every descendant on every page (a transformed
// ancestor changes containing-block computations the same way it does for `fixed`). That
// silently broke the Create PR cart sidebar's sticky behavior — this keeps the fade
// transition without reintroducing the transform.
const pageVariants = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit:    { opacity: 0 },
}

export default function Home() {
  const { data: session, status } = useSession()
  const router = useRouter()
  const { trigger: triggerTransition } = usePageTransition()
  // Tapping a chat push on a phone/desktop lands on /?open=<link> (public/sw.js) — read once
  // here so the first render already shows that conversation.
  const [openParam] = useState(() => typeof window === 'undefined' ? null : parseChatLink(new URLSearchParams(window.location.search).get('open')))
  // Same for a "New lead" push (`?open=lead:<id>`) → Leads page with that lead open.
  const [openLeadParam] = useState(() => typeof window === 'undefined' ? null : parseLeadLink(new URLSearchParams(window.location.search).get('open')))
  // A Drive share notice / copied link (`?open=drive:<id>`) → Drive, opening that item after unlock.
  const [openDriveParam] = useState(() => typeof window === 'undefined' ? null : parseDriveLink(new URLSearchParams(window.location.search).get('open')))
  // A push with nowhere specific to go (approvals, HR, POs…) lands on `?open=bell` → open the bell.
  const [openBellParam] = useState(() => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('open') === 'bell')
  const [currentView, setCurrentView] = useState<View>(() => {
    if (typeof window === 'undefined') return 'calendar'
    if (openParam) return openParam.channel === 'email' ? 'chat-email' : 'chat-inbox'
    if (openLeadParam) return 'leads'
    if (openDriveParam) return 'my-drive'
    const last = localStorage.getItem('lastView')
    // 'hr-drive' was the HR-only menu that became everyone's "Drive" (my-drive), 23 Dec 2026.
    return (last === 'hr-drive' ? 'my-drive' : last as View | null) ?? 'calendar'
  })
  // Remembers the last section visited so a browser refresh lands back where the
  // user was instead of resetting to the default view. Role/visibility is still
  // re-checked below (isCurrentViewAllowed) so a stored view the user no longer
  // has access to falls back safely.
  useEffect(() => {
    localStorage.setItem('lastView', currentView)
  }, [currentView])
  // Browser / phone Back button: views aren't URL routes, so without this every switch
  // stayed on one history entry and Back left the ERP entirely. Each view change pushes an
  // entry tagged with the view (same URL — Next's patched pushState keeps its own internals
  // in the state), and popstate restores that view. After a popstate the entry already
  // matches the view, so the effect below doesn't push it again.
  const historyInitRef = useRef(false)
  useEffect(() => {
    if (!historyInitRef.current) {
      historyInitRef.current = true
      window.history.replaceState({ ...window.history.state, erpView: currentView }, '')
      return
    }
    if (window.history.state?.erpView === currentView) return
    window.history.pushState({ erpView: currentView }, '')
  }, [currentView])
  useEffect(() => {
    const onPopState = (e: PopStateEvent) => {
      const view = e.state?.erpView as View | undefined
      if (view) setCurrentView(view)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])
  // Set when an email row is clicked in the "All Chats" unified inbox — WhatsApp/Instagram
  // open inline in that same screen, but Email is still its own separate page (deliberately
  // not chat-bubble UI), so this tells it which conversation to auto-open once it mounts.
  const [emailDeepLinkId, setEmailDeepLinkId] = useState<string | null>(openParam?.channel === 'email' ? openParam.id : null)
  const [whatsappDeepLinkId, setWhatsappDeepLinkId] = useState<string | null>(openParam?.channel === 'whatsapp' ? openParam.id : null)
  const [instagramDeepLinkId, setInstagramDeepLinkId] = useState<string | null>(openParam?.channel === 'instagram' ? openParam.id : null)
  // Bumped on every notification-driven chat open: the inbox screens only read their deep-link
  // prop on mount, so re-keying them makes a click work even while that screen is already open.
  const [chatNavKey, setChatNavKey] = useState(0)
  // Generic version of the same idea, for every other notification-click deep link:
  // holds which view the id belongs to (so a page only consumes it when it's actually
  // the one being navigated to) and the record id itself.
  const [deepLink, setDeepLink] = useState<{ view: View; id: string } | null>(() =>
    openLeadParam ? { view: 'leads', id: openLeadParam } : openDriveParam ? { view: 'my-drive', id: openDriveParam } : null)
  // Opens the conversation (or lead) a notice points at (Notification.link / `?open=` from an OS push).
  const openChatLink = useCallback((link: string | null | undefined) => {
    const driveItemId = parseDriveLink(link)
    if (driveItemId) {
      setDeepLink({ view: 'my-drive', id: driveItemId })
      setCurrentView('my-drive')
      return true
    }
    const leadId = parseLeadLink(link)
    if (leadId) {
      setDeepLink({ view: 'leads', id: leadId })
      setCurrentView('leads')
      return true
    }
    const target = parseChatLink(link)
    if (!target) return false
    if (target.channel === 'email') {
      setEmailDeepLinkId(target.id)
      setCurrentView('chat-email')
    } else {
      setWhatsappDeepLinkId(target.channel === 'whatsapp' ? target.id : null)
      setInstagramDeepLinkId(target.channel === 'instagram' ? target.id : null)
      setCurrentView('chat-inbox')
    }
    setChatNavKey(k => k + 1)
    return true
  }, [])
  // `?open=` was consumed by the initial state above — drop it so a refresh doesn't reopen it.
  useEffect(() => {
    const url = new URL(window.location.href)
    if (!url.searchParams.has('open')) return
    url.searchParams.delete('open')
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
  }, [])
  // Lets Item by Location's "click PO number" deep-link into a specific PO's
  // detail view on the Purchase Orders page — there's no URL routing between
  // top-level views in this app, so this is the plain state-lifting equivalent.
  const [pendingPoId, setPendingPoId] = useState<string | null>(null)
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set())
  const [showUserMenu, setShowUserMenu] = useState(false)
  const [profileOpen, setProfileOpen]   = useState(false)
  const [signatureOpen, setSignatureOpen] = useState(false)
  const [emailSendingOpen, setEmailSendingOpen] = useState(false)
  const [profileName, setProfileName]   = useState('')
  const [profileCurPw, setProfileCurPw] = useState('')
  const [profileNewPw, setProfileNewPw] = useState('')
  const [profileConfPw, setProfileConfPw] = useState('')
  const [profileSaving, setProfileSaving] = useState(false)
  const [showCurPw, setShowCurPw]       = useState(false)
  const [showNewPw, setShowNewPw]       = useState(false)
  const [sidebarDefaultOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1280 : true
  )

  // ── Notifications ──────────────────────────────────────────────────
  const [notifications, setNotifications] = useState<Notification[]>([])
  const [notifOpen, setNotifOpen] = useState(false)
  const [pendingPayments, setPendingPayments] = useState(0)
  const [bellShake, setBellShake] = useState(false)
  const notifRef    = useRef<HTMLDivElement>(null)
  const userMenuRef = useRef<HTMLDivElement>(null)
  const seenNotifIds = useRef<Set<string> | null>(null) // null = not yet initialised
  const notifFetchSeq = useRef(0)

  // Unlock the chime's AudioContext on any tap / key press (kept registered: iOS can suspend it
  // again after the app was in the background).
  // pointerup / touchend / click: for touch, only those count as a user gesture (iOS ignores a resume
  // from pointerdown).
  useEffect(() => {
    const events = ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'] as const
    for (const ev of events) document.addEventListener(ev, unlockChime, { passive: true })
    return () => { for (const ev of events) document.removeEventListener(ev, unlockChime) }
  }, [])
  // When the service worker last reported a push for this browser (see the 'push-received' handler).
  const lastPushAt = useRef(0)

  const fetchNotifications = useCallback(async () => {
    // One message fires several refetches (SSE 'chat', SSE 'leads', the service worker's
    // 'push-received'); only the newest response may land, or an older one overwrites the bell.
    const seq = ++notifFetchSeq.current
    try {
      const res = await fetch('/api/notifications', { cache: 'no-store' })
      if (!res.ok) return
      // Server time from the same response — notice ages must not depend on this device's clock.
      const serverNow = Date.parse(res.headers.get('date') ?? '') || Date.now()
      const data: Notification[] = await res.json()
      if (seq !== notifFetchSeq.current) return
      setNotifications(data)

      // "New" = an unread id we haven't seen before — NOT a rise in the unread count: the API
      // returns only the newest 50, so anyone sitting on 50+ unread (most Sales reps) would
      // never see the count rise and so never get the toast/chime. Nothing fires on first load.
      // The seen set only grows, so a notice is never toasted twice.
      const seen = seenNotifIds.current
      const newOnes = seen ? data.filter(n => !n.isRead && !seen.has(n.id)) : []
      if (!seen) seenNotifIds.current = new Set()
      for (const n of data) seenNotifIds.current!.add(n.id)
      if (newOnes.length) {
        // Tab in the background AND this browser's service worker just got a push → the OS
        // notification already alerted; a second sound from the hidden tab is noise. Bell-only
        // notices (no push) and browsers without a live subscription still chime.
        const osCovers = document.visibilityState !== 'visible' && Date.now() - lastPushAt.current < 15_000
        if (!osCovers) playChime()
        setBellShake(true)
        setTimeout(() => setBellShake(false), 700)

        // A toast for each new unread notification — only fresh ones: after the app comes back from
        // the background, a burst of old notices (already seen as OS notifications) would just pile up.
        const fresh = newOnes.filter(n => serverNow - new Date(n.createdAt).getTime() < 3 * 60_000)
        fresh.slice(0, 3).forEach(n => {
          if (n.type === 'PAYMENT_CONFIRMED')          toast.success(n.title, { description: n.body })
          else if (n.type === 'PAYMENT_REJECTED')      toast.error(n.title,   { description: n.body })
          else if (n.type === 'DEPOSIT_DUE_H0')        toast.error(n.title,   { description: n.body })
          else if (n.type === 'DEPOSIT_DUE_H1')        toast.warning(n.title, { description: n.body })
          else if (n.type === 'PR_VERIFY_REMINDER')    toast.warning(n.title, { description: n.body })
          else if (parseChatLink(n.link) || parseLeadLink(n.link) || parseDriveLink(n.link)) toast.info(n.title, { description: n.body, action: { label: 'Open', onClick: () => { fetch(`/api/notifications/${n.id}`, { method: 'PATCH' }).catch(() => {}); setNotifications(prev => prev.map(x => x.id === n.id ? { ...x, isRead: true } : x)); openChatLink(n.link) } } })
          else                                          toast.info(n.title,    { description: n.body })
        })
      }
    } catch { /* silent */ }
  }, [openChatLink])

  // Once: the session object is replaced on every refetch (focus, 5-min poll), which would pop the
  // bell open again and again for the life of the page.
  const bellParamUsed = useRef(false)
  useEffect(() => {
    if (openBellParam && session && !bellParamUsed.current) {
      bellParamUsed.current = true
      setNotifOpen(true)
    }
  }, [openBellParam, session])

  // Messages from public/sw.js. 'push-received': a push just arrived — refresh the bell now
  // (the worker skips the OS notification while this window is in front, so the toast + chime
  // here is the alert; the short delay lets the server finish writing the Notification row).
  // 'open-url': the user tapped a notification while this window was already open — open
  // what it points at in place instead of reloading the page.
  useEffect(() => {
    if (!session || !('serviceWorker' in navigator)) return
    const onMessage = (e: MessageEvent) => {
      const msg = e.data as { type?: string; url?: string } | null
      if (msg?.type === 'push-received') {
        lastPushAt.current = Date.now()
        setTimeout(fetchNotifications, 1500)
      } else if (msg?.type === 'open-url' && typeof msg.url === 'string') {
        const target = new URL(msg.url, window.location.origin)
        const open = target.searchParams.get('open')
        if (open === 'bell' || (!open && target.pathname === '/')) {
          fetchNotifications()
          setNotifOpen(true)
        } else if (!openChatLink(open) && target.pathname !== '/') {
          window.location.href = target.href
        }
      }
    }
    navigator.serviceWorker.addEventListener('message', onMessage)
    return () => navigator.serviceWorker.removeEventListener('message', onMessage)
  }, [session, fetchNotifications, openChatLink])

  const generateReminders = useCallback(async () => {
    try {
      await fetch('/api/notifications/reminders', { method: 'POST' })
    } catch { /* silent */ }
  }, [])

  const [pendingRefunds, setPendingRefunds] = useState(0)
  const [pendingRequestOrders, setPendingRequestOrders] = useState(0)
  const [pendingTransfers, setPendingTransfers] = useState(0)
  const [pendingDraftPOs, setPendingDraftPOs] = useState(0)
  const [pendingMyApprovals, setPendingMyApprovals] = useState(0)
  // Open (not Done) tasks other people assigned to me — My Works sidebar badge.
  const [openAssignedWorks, setOpenAssignedWorks] = useState(0)
  const [pendingHrLeaveRequests, setPendingHrLeaveRequests] = useState(0)
  const [pendingHrBusinessTrips, setPendingHrBusinessTrips] = useState(0)
  const [pendingHrOvertime, setPendingHrOvertime] = useState(0)
  const [pendingHrRecruitment, setPendingHrRecruitment] = useState(0)
  // Recruitment Request menu is identity-gated (employees with direct reports, or anyone
  // who already raised one) — hidden until /mine?summary=1 says otherwise.
  const [showMyRecruitment, setShowMyRecruitment] = useState(false)
  const [pendingMyUserInterviews, setPendingMyUserInterviews] = useState(0)
  const [pendingPOPayments, setPendingPOPayments] = useState(0)
  const [pendingPOReimbursements, setPendingPOReimbursements] = useState(0)
  const [pendingDeliveryFeePayments, setPendingDeliveryFeePayments] = useState(0)
  const [pendingDeliveryFeeReimbursements, setPendingDeliveryFeeReimbursements] = useState(0)
  const [pendingBusinessTripReimbursements, setPendingBusinessTripReimbursements] = useState(0)
  const [unreadWhatsapp, setUnreadWhatsapp] = useState(0)
  const [unreadInstagram, setUnreadInstagram] = useState(0)
  const [unreadEmailInbox, setUnreadEmailInbox] = useState(0)
  // null while unfetched — nav filtering below falls back to the hardcoded per-item
  // `roles` defaults until this resolves, so there's no flash of an empty sidebar.
  const [allowedModules, setAllowedModules] = useState<string[] | null>(null)

  const fetchPendingPayments = useCallback(async () => {
    try {
      const res = await fetch('/api/payments?count=pending')
      if (res.ok) {
        const data = await res.json()
        setPendingPayments(typeof data.count === 'number' ? data.count : 0)
      }
    } catch { /* silent */ }
  }, [])

  const fetchPendingRequestOrders = useCallback(async () => {
    try {
      const role = (session?.user as { role?: string })?.role ?? ''
      if (!roleMatches(role, ['PURCHASING', 'ADMIN', 'SUPER_ADMIN'])) return
      const res = await fetch('/api/purchasing/requests')
      if (res.ok) {
        const data = await res.json()
        setPendingRequestOrders(Array.isArray(data)
          ? data.filter((r: { status: string }) => r.status === 'DRAFT').length
          : 0)
      }
    } catch { /* silent */ }
  }, [session])

  const fetchPendingTransfers = useCallback(async () => {
    try {
      const role = (session?.user as { role?: string })?.role ?? ''
      if (!['WAREHOUSE', 'ADMIN', 'SUPER_ADMIN'].includes(role)) return
      const res = await fetch('/api/purchasing/transfers')
      if (res.ok) {
        const data = await res.json()
        setPendingTransfers(Array.isArray(data)
          ? data.filter((t: { status: string }) => t.status === 'PENDING').length
          : 0)
      }
    } catch { /* silent */ }
  }, [session])

  const fetchPendingDraftPOs = useCallback(async () => {
    try {
      const role = (session?.user as { role?: string })?.role ?? ''
      if (!roleMatches(role, ['PURCHASING', 'ADMIN', 'SUPER_ADMIN'])) return
      const res = await fetch('/api/purchasing/orders')
      if (res.ok) {
        const data = await res.json()
        setPendingDraftPOs(Array.isArray(data)
          ? data.filter((o: { status: string }) => o.status === 'DRAFT').length
          : 0)
      }
    } catch { /* silent */ }
  }, [session])

  const fetchPendingMyApprovals = useCallback(async () => {
    try {
      const res = await fetch('/api/purchasing/my-approvals')
      if (res.ok) {
        // Response is { prApprovals, quotationApprovals }, not a flat array — counting
        // data.length here always read 0, so the sidebar badge never showed even with
        // items waiting (e.g. a pending supplier-selection approval).
        const data = await res.json()
        const prCount = Array.isArray(data?.prApprovals) ? data.prApprovals.length : 0
        const quotationCount = Array.isArray(data?.quotationApprovals) ? data.quotationApprovals.length : 0
        const crewLeaveCount = Array.isArray(data?.crewLeaveApprovals) ? data.crewLeaveApprovals.length : 0
        const businessTripCount = Array.isArray(data?.businessTripApprovals) ? data.businessTripApprovals.length : 0
        const recruitmentCount = Array.isArray(data?.recruitmentApprovals) ? data.recruitmentApprovals.length : 0
        // Rejected PRs whose requester replied last — the manager's turn to answer.
        const replyCount = Array.isArray(data?.prRejectedReplies) ? data.prRejectedReplies.filter((r: { awaitingYou?: boolean }) => r.awaitingYou).length : 0
        setPendingMyApprovals(prCount + quotationCount + crewLeaveCount + businessTripCount + recruitmentCount + replyCount)
      }
    } catch { /* silent */ }
  }, [])

  const fetchPendingHrLeaveRequests = useCallback(async () => {
    try {
      if (!roleMatches(hrAccessRole(session?.user), HR_ACCESS_ROLES)) return
      const res = await fetch('/api/hr/leave-requests')
      if (res.ok) {
        const data = await res.json()
        setPendingHrLeaveRequests(Array.isArray(data)
          ? data.filter((r: { status: string }) => r.status === 'PENDING').length
          : 0)
      }
    } catch { /* silent */ }
  }, [session])

  const fetchPendingHrBusinessTrips = useCallback(async () => {
    try {
      if (!roleMatches(hrAccessRole(session?.user), HR_ACCESS_ROLES)) return
      const res = await fetch('/api/hr/business-trips')
      if (res.ok) {
        const data = await res.json()
        setPendingHrBusinessTrips(Array.isArray(data)
          ? data.filter((t: { status: string; requiresManagerApproval: boolean }) => t.status === 'PENDING_HR_APPROVAL' || (t.status === 'PENDING' && !t.requiresManagerApproval)).length
          : 0)
      }
    } catch { /* silent */ }
  }, [session])

  const fetchPendingHrRecruitment = useCallback(async () => {
    try {
      if (!roleMatches(hrAccessRole(session?.user), HR_ACCESS_ROLES)) return
      const res = await fetch('/api/hr/recruitment-requests')
      if (res.ok) {
        const data = await res.json()
        setPendingHrRecruitment(Array.isArray(data) ? data.filter((r: { status: string }) => r.status === 'PENDING').length : 0)
      }
    } catch { /* silent */ }
  }, [session])

  const fetchMyRecruitmentSummary = useCallback(async () => {
    try {
      const res = await fetch('/api/hr/recruitment-requests/mine?summary=1')
      if (res.ok) {
        const data = await res.json()
        setShowMyRecruitment(!!data.canRequest || !!data.hasRequests)
        setPendingMyUserInterviews(Number(data.pendingUserInterviews) || 0)
      }
    } catch { /* silent */ }
  }, [])

  const fetchPendingHrOvertime = useCallback(async () => {
    try {
      if (!roleMatches(hrAccessRole(session?.user), HR_ACCESS_ROLES)) return
      const res = await fetch('/api/hr/overtime')
      if (res.ok) {
        const data = await res.json()
        setPendingHrOvertime(Array.isArray(data)
          ? data.filter((r: { status: string }) => r.status === 'PENDING').length
          : 0)
      }
    } catch { /* silent */ }
  }, [session])

  const fetchPendingRefunds = useCallback(async () => {
    try {
      const role = (session?.user as { role?: string })?.role ?? ''
      const financeRoles = ['FINANCE', 'ADMIN', 'SUPER_ADMIN']
      const view = financeRoles.includes(role) ? 'finance' : 'sales'
      const res = await fetch(`/api/bookings/pending-refund?view=${view}`)
      if (res.ok) {
        const data = await res.json()
        setPendingRefunds(Array.isArray(data) ? data.length : 0)
      }
    } catch { /* silent */ }
  }, [session])

  const fetchPendingPurchasingFinance = useCallback(async () => {
    try {
      const role = (session?.user as { role?: string })?.role ?? ''
      if (!['FINANCE', 'ADMIN', 'SUPER_ADMIN'].includes(role)) return
      const countPending = (data: unknown) => Array.isArray(data) ? data.filter((r: { status: string }) => r.status === 'PENDING').length : 0
      const [poPayRes, poReimbRes, dfPayRes, dfReimbRes, tripReimbRes] = await Promise.all([
        fetch('/api/finance/purchase-order-payments'),
        fetch('/api/finance/po-reimbursements'),
        fetch('/api/finance/delivery-fee-payments'),
        fetch('/api/finance/delivery-fee-reimbursements'),
        fetch('/api/finance/business-trip-reimbursements'),
      ])
      if (poPayRes.ok) setPendingPOPayments(countPending(await poPayRes.json()))
      if (poReimbRes.ok) setPendingPOReimbursements(countPending(await poReimbRes.json()))
      if (dfPayRes.ok) setPendingDeliveryFeePayments(countPending(await dfPayRes.json()))
      if (dfReimbRes.ok) setPendingDeliveryFeeReimbursements(countPending(await dfReimbRes.json()))
      if (tripReimbRes.ok) setPendingBusinessTripReimbursements(countPending(await tripReimbRes.json()))
    } catch { /* silent */ }
  }, [session])

  const fetchUnreadWhatsapp = useCallback(async () => {
    try {
      const role = chatInboxRole((session?.user as { role?: string })?.role)
      if (!['ADMIN', 'SALES'].includes(role)) return
      const res = await fetch('/api/whatsapp/conversations?unread=1')
      if (res.ok) {
        const data = await res.json()
        setUnreadWhatsapp(Array.isArray(data) ? data.reduce((s: number, c: { unreadCount: number }) => s + c.unreadCount, 0) : 0)
      }
    } catch { /* silent */ }
  }, [session])

  const fetchUnreadInstagram = useCallback(async () => {
    try {
      const role = chatInboxRole((session?.user as { role?: string })?.role)
      if (!['ADMIN', 'SALES'].includes(role)) return
      const res = await fetch('/api/instagram/conversations?unread=1')
      if (res.ok) {
        const data = await res.json()
        setUnreadInstagram(Array.isArray(data) ? data.reduce((s: number, c: { unreadCount: number }) => s + c.unreadCount, 0) : 0)
      }
    } catch { /* silent */ }
  }, [session])

  const fetchAssignedWorks = useCallback(async () => {
    try {
      const res = await fetch('/api/my-works?scope=assigned')
      if (res.ok) {
        const data = await res.json()
        setOpenAssignedWorks(Array.isArray(data?.todos) ? data.todos.filter((t: { status: string }) => t.status !== 'DONE').length : 0)
      }
    } catch { /* silent */ }
  }, [])

  const fetchUnreadEmailInbox = useCallback(async () => {
    try {
      const role = chatInboxRole((session?.user as { role?: string })?.role)
      if (!['ADMIN', 'SALES'].includes(role)) return
      const res = await fetch('/api/email-inbox/conversations?unread=1')
      if (res.ok) {
        const data = await res.json()
        setUnreadEmailInbox(Array.isArray(data) ? data.reduce((s: number, c: { unreadCount: number }) => s + c.unreadCount, 0) : 0)
      }
    } catch { /* silent */ }
  }, [session])

  // Which sidebar modules the current role can open — admin-editable via Roles &
  // Permissions (src/components/roles/RolesPermissions.tsx). Fetched once per session
  // rather than embedded in the JWT so a permission change is visible on next reload,
  // not after the token's next refresh.
  useEffect(() => {
    if (!session) return
    fetch('/api/roles/my-modules')
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (Array.isArray(data?.modules)) setAllowedModules(data.modules) })
      .catch(() => {})
  }, [session])

  useEffect(() => {
    if (!session) return
    const refresh = () => { fetchNotifications(); fetchPendingPayments(); fetchPendingRefunds(); fetchPendingRequestOrders(); fetchPendingTransfers(); fetchPendingDraftPOs(); fetchPendingMyApprovals(); fetchPendingPurchasingFinance(); fetchPendingHrLeaveRequests(); fetchPendingHrBusinessTrips(); fetchPendingHrOvertime(); fetchPendingHrRecruitment(); fetchMyRecruitmentSummary(); fetchUnreadWhatsapp(); fetchUnreadInstagram(); fetchUnreadEmailInbox(); fetchAssignedWorks() }
    // SSE (below) delivers near-instant updates on data changes; this poll is just a
    // slow fallback net for a missed event (reconnect gap, a proxy blocking SSE, etc).
    const interval = setInterval(refresh, 120000)
    refresh()
    return () => clearInterval(interval)
  }, [session, fetchNotifications, fetchPendingPayments, fetchPendingRefunds, fetchPendingRequestOrders, fetchPendingTransfers, fetchPendingDraftPOs, fetchPendingMyApprovals, fetchPendingPurchasingFinance, fetchPendingHrLeaveRequests, fetchPendingHrBusinessTrips, fetchPendingHrOvertime, fetchPendingHrRecruitment, fetchMyRecruitmentSummary, fetchUnreadWhatsapp, fetchUnreadInstagram, fetchUnreadEmailInbox, fetchAssignedWorks])

  // Realtime push: server emits a topic name whenever another user's action changes one
  // of these counts (see src/lib/realtime-bus.ts + src/app/api/realtime/events/route.ts),
  // so badges update within ~1-2s instead of waiting for the next poll above.
  useEffect(() => {
    if (!session) return
    const topicHandlers: Record<string, () => void> = {
      'purchasing-requests': fetchPendingRequestOrders,
      'purchasing-transfers': fetchPendingTransfers,
      'purchasing-orders': fetchPendingDraftPOs,
      'my-approvals': fetchPendingMyApprovals,
      'payments': () => { fetchPendingPayments(); fetchPendingRefunds() },
      'purchasing-finance': fetchPendingPurchasingFinance,
      'hr-leave-requests': fetchPendingHrLeaveRequests,
      'hr-business-trips': fetchPendingHrBusinessTrips,
      'hr-overtime': fetchPendingHrOvertime,
      'finance-business-trip-reimbursements': fetchPendingPurchasingFinance,
      // Also refetch the notification bell so a new WhatsApp chat shows up as a toast+chime
      // within ~1-2s, instead of waiting for its own 120s poll.
      // Shared My Works task changed — refresh the badge, any open board, and the bell (new assignment).
      // 'hr-recruitment-changed' lets an open Recruitment / Candidates screen refresh too.
      'hr-recruitment': () => { fetchPendingHrRecruitment(); fetchMyRecruitmentSummary(); fetchNotifications(); window.dispatchEvent(new Event('hr-recruitment-changed')) },
      'my-works': () => { fetchAssignedWorks(); fetchNotifications(); window.dispatchEvent(new Event('my-works-changed')) },
      // 'chat-changed' lets an open inbox/thread refresh instantly too (see UnifiedInbox / WhatsAppThread).
      // New lead created (src/lib/lead-notify.ts) → bell toast + Leads badge.
      'leads': fetchNotifications,
      'chat': () => { fetchUnreadWhatsapp(); fetchUnreadInstagram(); fetchUnreadEmailInbox(); fetchNotifications(); window.dispatchEvent(new Event('chat-changed')) },
    }
    // The browser retries a dropped stream by itself, but NOT one that failed with an HTTP error
    // (e.g. Caddy's 502 while pm2 restarts on a deploy) — that EventSource is dead for good, and
    // the page would get no live updates until a reload. So reconnect by hand with backoff, and
    // catch up on everything once back (events sent while disconnected are gone).
    let es: EventSource | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let attempt = 0
    let dropped = false
    let stopped = false
    const catchUp = () => { for (const h of Object.values(topicHandlers)) h() }
    const connect = () => {
      if (stopped) return
      es = new EventSource('/api/realtime/events')
      // Any reconnect — the browser's own after a network blip, or ours after an HTTP error —
      // catches up on what was missed while the stream was down.
      es.onopen = () => { if (dropped || attempt > 0) catchUp(); dropped = false; attempt = 0 }
      es.onmessage = (e) => { topicHandlers[e.data]?.() }
      es.onerror = () => {
        dropped = true
        if (!es || es.readyState !== EventSource.CLOSED || stopped) return // CONNECTING: the browser is retrying
        es.close()
        clearTimeout(timer)
        timer = setTimeout(connect, Math.min(30_000, 2_000 * 2 ** attempt++))
      }
    }
    // Back on screen with a dead stream (phone woke up, laptop lid opened) → reconnect now.
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || stopped) return
      if (!es || es.readyState === EventSource.CLOSED) { clearTimeout(timer); attempt = Math.max(attempt, 1); connect() }
    }
    document.addEventListener('visibilitychange', onVisible)
    connect()
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
      es?.close()
    }
  }, [session, fetchPendingRequestOrders, fetchPendingTransfers, fetchPendingDraftPOs, fetchPendingMyApprovals, fetchPendingPayments, fetchPendingRefunds, fetchPendingPurchasingFinance, fetchPendingHrLeaveRequests, fetchPendingHrBusinessTrips, fetchPendingHrOvertime, fetchPendingHrRecruitment, fetchMyRecruitmentSummary, fetchUnreadWhatsapp, fetchUnreadInstagram, fetchUnreadEmailInbox, fetchNotifications, fetchAssignedWorks])

  // Generate deposit-due reminders on mount, then every 5 minutes
  // fetchNotifications is called inside the async fn (not synchronously in effect body)
  useEffect(() => {
    if (!session) return
    async function run() {
      await generateReminders()
      fetchNotifications()
    }
    run()
    const interval = setInterval(run, 300_000)
    return () => clearInterval(interval)
  }, [session, generateReminders, fetchNotifications])

  // Immediate refresh when a payment action fires
  useEffect(() => {
    const handler = () => { fetchNotifications(); fetchPendingPayments() }
    window.addEventListener('payment-updated', handler)
    return () => window.removeEventListener('payment-updated', handler)
  }, [fetchNotifications, fetchPendingPayments])

  // Close dropdowns when clicking outside
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) setNotifOpen(false)
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) setShowUserMenu(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  const unreadCount = notifications.filter(n => !n.isRead).length

  const markAllRead = async () => {
    await fetch('/api/notifications', { method: 'PATCH' })
    setNotifications(prev => prev.map(n => ({ ...n, isRead: true })))
  }

  const markOneRead = async (id: string) => {
    await fetch(`/api/notifications/${id}`, { method: 'PATCH' })
    setNotifications(prev => prev.map(n => n.id === id ? { ...n, isRead: true } : n))
  }

  // Only for a super admin who came in via Super Admin → "Open ERP" (src/lib/super-admin-enter.ts).
  const backToSuperAdmin = async () => {
    setShowUserMenu(false)
    try {
      const res = await fetch('/api/super-admin/return', { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.ticket) { toast.error(data.error || 'Could not return to Super Admin — sign in again'); return }
      const result = await signIn('super-admin-ticket', { ticket: data.ticket, redirect: false })
      if (!result?.ok) { toast.error('Could not return to Super Admin — sign in again'); return }
      window.location.href = '/super-admin'
    } catch {
      toast.error('Could not return to Super Admin — network error')
    }
  }

  const openProfileDialog = () => {
    setProfileName(session?.user?.name ?? '')
    setProfileCurPw('')
    setProfileNewPw('')
    setProfileConfPw('')
    setShowCurPw(false)
    setShowNewPw(false)
    setShowUserMenu(false)
    setProfileOpen(true)
  }

  const handleProfileSave = async () => {
    const trimName = profileName.trim()
    if (!trimName) { toast.error('Name cannot be empty'); return }
    if (profileNewPw && profileNewPw !== profileConfPw) { toast.error('New passwords do not match'); return }
    if (profileNewPw && profileNewPw.length < 6) { toast.error('Password must be at least 6 characters'); return }
    if (profileNewPw && !profileCurPw) { toast.error('Enter your current password to change it'); return }
    setProfileSaving(true)
    try {
      const body: Record<string, string> = { name: trimName }
      if (profileNewPw) { body.currentPassword = profileCurPw; body.newPassword = profileNewPw }
      const res = await fetch('/api/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json()
      if (!res.ok) { toast.error(data.error || 'Failed to update profile'); return }
      toast.success('Profile updated')
      setProfileOpen(false)
    } catch {
      toast.error('Failed to update profile')
    } finally {
      setProfileSaving(false)
    }
  }

  const handleNotifClick = async (n: Notification) => {
    markOneRead(n.id)
    setNotifOpen(false)
    if (openChatLink(n.link)) {
      // Chat notice (WhatsApp / Instagram / Messenger / Email) → straight into that conversation;
      // "New lead" notice → Leads page with that lead open.
    } else if (n.type.startsWith('SERVICE_REQUEST_') && visibleNavItems.some(i => i.id === 'my-service-requests')) {
      // Sales took / rejected a Cruise Director's service request → back to their requests.
      setCurrentView('my-service-requests')
    } else if ((n.type === 'SERVICE_INVOICE_REQUESTED' || n.type === 'SERVICE_PROOF_SUBMITTED') && n.bookingId && visibleNavItems.some(i => i.id === 'payments')) {
      // Finance's side of an Additional Services invoice lives in Payments › Additional Services.
      setCurrentView('payments')
      setDeepLink({ view: 'payments', id: `svc:${n.bookingId}` })
    } else if (n.type.startsWith('SERVICE_') && visibleNavItems.some(i => i.id === 'service-invoices')) {
      // Additional Services invoice / yacht request — must come before the generic bookingId branch.
      setCurrentView('service-invoices')
    } else if (NEW_LEAD_NOTIFICATION_TYPES.includes(n.type)) {
      setCurrentView('leads')
    } else if (n.type.startsWith('TASK_')) {
      setCurrentView('my-works')
    } else if (n.type === 'RECRUITMENT_REQUESTED' || n.type === 'RECRUITMENT_USER_INTERVIEW_RESULT') {
      setCurrentView('hr-recruitment')
    } else if (n.type === 'RECRUITMENT_REQUEST_DECIDED' || n.type === 'RECRUITMENT_USER_INTERVIEW') {
      setCurrentView('my-recruitment')
    } else if ((n.type === 'PO_PAYMENT_REQUESTED' || n.type === 'PO_PAID_BY_PURCHASING') && isFinance) {
      setCurrentView('finance-po-payments')
      if (n.orderId) setDeepLink({ view: 'finance-po-payments', id: n.orderId })
    } else if (n.type === 'PO_REIMBURSEMENT_REQUESTED' && isFinance) {
      setCurrentView('finance-po-reimbursements')
      if (n.orderId) setDeepLink({ view: 'finance-po-reimbursements', id: n.orderId })
    } else if ((n.type === 'DF_PAYMENT_REQUESTED' || n.type === 'DF_PAID_BY_PURCHASING') && isFinance) {
      setCurrentView('finance-delivery-fee-payments')
      if (n.orderId) setDeepLink({ view: 'finance-delivery-fee-payments', id: n.orderId })
    } else if (n.type === 'DF_REIMBURSEMENT_REQUESTED' && isFinance) {
      setCurrentView('finance-delivery-fee-reimbursements')
      if (n.orderId) setDeepLink({ view: 'finance-delivery-fee-reimbursements', id: n.orderId })
    } else if (n.type === 'LEGAL_DOC_EXPIRING') {
      const docId = n.legalDocumentId
      const doc = docId ? await fetch(`/api/hr/legal-documents/${docId}`).then(r => r.ok ? r.json() : null).catch(() => null) : null
      if (doc?.yachtId) {
        // 'hr-boat-documents', not 'yachts' — HR (who also gets this notification) has no
        // access to the Yachts fleet-management menu, only its own Boat Documents entry point.
        setCurrentView('hr-boat-documents')
        setDeepLink({ view: 'hr-boat-documents', id: docId! })
      } else {
        setCurrentView('hr-entities-assignments')
        if (docId) setDeepLink({ view: 'hr-entities-assignments', id: docId })
      }
    } else if ((n.requestId || n.type === 'REQUEST_ORDER_SUBMITTED') && !visibleNavItems.some(i => i.id === 'purchasing-requests')) {
      // No Purchasing › Requests access (any employee using the self-service Purchase Request
      // menu, or their manager): approval asks open My Approvals, the rest their own requests.
      setCurrentView(n.type.startsWith('PR_APPROVAL') ? 'my-approvals' : 'my-purchase-requests')
    } else if (n.requestId || n.type === 'REQUEST_ORDER_SUBMITTED') {
      setCurrentView('purchasing-requests')
      if (n.requestId) setDeepLink({ view: 'purchasing-requests', id: n.requestId })
    } else if (n.orderId || n.type.startsWith('PO_') || n.type.startsWith('DF_')) {
      if (n.orderId) setPendingPoId(n.orderId)
      setCurrentView('purchasing-orders')
    } else if (n.paymentId && isFinance) {
      setCurrentView('payments')
      setDeepLink({ view: 'payments', id: n.paymentId })
    } else if (n.bookingId || n.paymentId || n.type.startsWith('DEPOSIT_DUE')) {
      setCurrentView('bookings')
      // Bookings only knows how to open itself by its own id — a paymentId with no
      // bookingId attached (e.g. a payment notification a non-Finance role still sees)
      // just lands on the list, same as before this feature existed.
      if (n.bookingId) setDeepLink({ view: 'bookings', id: n.bookingId })
    }
  }

  // ── Auth guard ─────────────────────────────────────────────────────
  if (status === 'loading') {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <motion.div
          initial={{ opacity: 0, scale: 0.85 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.3 }}
          className="flex flex-col items-center gap-4"
        >
          <motion.div
            initial={{ rotate: 0 }}
            animate={{ rotate: 360 }}
            transition={{ repeat: Infinity, duration: 1, ease: 'linear' }}
            className="w-9 h-9 border-[3px] border-primary border-t-transparent rounded-full"
          />
          <p className="text-sm text-muted-foreground tracking-wide">Loading…</p>
        </motion.div>
      </div>
    )
  }

  if (!session) {
    router.push('/login')
    return null
  }

  const branding = getTenantBranding(session.user.tenantSlug)

  const userRole = session.user.role
  // What the badge shows: a super admin acts as ADMIN (session.user.role) but is labelled as such.
  const badgeRole = session.user.accountRole ?? userRole
  const isAdmin   = userRole === 'ADMIN' || userRole === 'SUPER_ADMIN'
  const isFinance = userRole === 'FINANCE' || userRole === 'ADMIN'
  const tenantFeatures = (session.user as { tenantFeatures?: Record<string, boolean> }).tenantFeatures ?? {}
  const visibleNavItems = navigationItems.filter((item) =>
    ((allowedModules ? allowedModules.includes(item.id) : roleMatches(hrAccessRole(session.user), item.roles)) &&
    (!item.feature || tenantFeatures[item.feature] === true) &&
    (item.id !== 'my-recruitment' || showMyRecruitment)) ||
    // Approvers can be any login (e.g. Recruitment Request approvers) — surface My Approvals
    // whenever something is actually waiting on them, even if their role doesn't list it.
    (item.id === 'my-approvals' && pendingMyApprovals > 0)
  )

  const invoiceReadyCount = !isFinance
    ? notifications.filter(n => !n.isRead && n.type === 'INVOICE_READY').length
    : 0

  const markInvoiceReadyAsRead = () => {
    const unreadInvoiceReady = notifications.filter(n => !n.isRead && n.type === 'INVOICE_READY')
    if (!unreadInvoiceReady.length) return
    unreadInvoiceReady.forEach(n => fetch(`/api/notifications/${n.id}`, { method: 'PATCH' }).catch(() => {}))
    setNotifications(prev => prev.map(n => n.type === 'INVOICE_READY' ? { ...n, isRead: true } : n))
  }

  // Red badge on Leads: unread "New lead" / "New enquiry" notices; opening Leads clears it.
  const newLeadsCount = notifications.filter(n => !n.isRead && NEW_LEAD_NOTIFICATION_TYPES.includes(n.type)).length
  const markNewLeadsAsRead = () => {
    const unread = notifications.filter(n => !n.isRead && NEW_LEAD_NOTIFICATION_TYPES.includes(n.type))
    if (!unread.length) return
    unread.forEach(n => fetch(`/api/notifications/${n.id}`, { method: 'PATCH' }).catch(() => {}))
    setNotifications(prev => prev.map(n => NEW_LEAD_NOTIFICATION_TYPES.includes(n.type) ? { ...n, isRead: true } : n))
  }

  // Contacts (Roy, 18 Dec 2026) replaced the Leads / Guests / Subscribers / Lead Magnet menus; those
  // screens are now tabs of it (ContactsShell). Leads + Guests come with Contacts; Subscribers and
  // Lead Magnet stay marketing-only (ADMIN / MARKETING on a tenant with the marketing feature).
  const contactsVisible = visibleNavItems.some(item => item.id === 'contacts')
  const marketingContactsVisible = contactsVisible && tenantFeatures.marketing === true &&
    roleMatches(hrAccessRole(session.user), ['ADMIN', 'MARKETING'])
  const canOpen = (view: View) => {
    if (view === 'leads' || view === 'customers') return contactsVisible
    if (view === 'marketing-subscribers' || view === 'marketing-lead-magnet' || view === 'marketing-comments') return marketingContactsVisible
    return visibleNavItems.some(item => item.id === view)
  }
  const contactsViews = CONTACTS_VIEWS.filter(v => canOpen(v))
  const isCurrentViewAllowed = canOpen(currentView)
  const activeView = isCurrentViewAllowed ? currentView : visibleNavItems[0]?.id ?? 'calendar'
  // The sidebar item that owns the current screen (a Contacts tab lights up Contacts)
  const navView: View = isContactsView(activeView) ? 'contacts' : activeView
  const inContacts = (child: React.ReactNode) => (
    <ContactsShell view={activeView as ContactsView} views={contactsViews} onView={setCurrentView}>{child}</ContactsShell>
  )


  const renderView = () => {
    switch (activeView) {
      case 'dashboard':    return <Dashboard />
      case 'yachts':       return <Yachts />
      case 'destinations': return <Destinations />
      case 'bookings':     return <Bookings deepLinkId={deepLink?.view === 'bookings' ? deepLink.id : null} onDeepLinkHandled={() => setDeepLink(null)} />
      case 'contacts':     return inContacts(<AllContacts onOpenDeal={canOpen('sales-pipeline') ? id => { setDeepLink({ view: 'sales-pipeline', id }); setCurrentView('sales-pipeline') } : undefined} onOpenBooking={canOpen('bookings') ? id => { setDeepLink({ view: 'bookings', id }); setCurrentView('bookings') } : undefined} onOpenWhatsapp={canOpen('chat-inbox') ? id => { setWhatsappDeepLinkId(id); setCurrentView('chat-inbox') } : undefined} onOpenMetaChat={canOpen('chat-inbox') ? id => { setInstagramDeepLinkId(id); setCurrentView('chat-inbox') } : undefined} onOpenEmail={canOpen('chat-email') ? id => { setEmailDeepLinkId(id); setCurrentView('chat-email') } : undefined} onOpenLeadMagnet={canOpen('marketing-lead-magnet') ? id => { setDeepLink({ view: 'marketing-lead-magnet', id }); setCurrentView('marketing-lead-magnet') } : undefined} onOpenComments={canOpen('marketing-comments') ? name => { setDeepLink({ view: 'marketing-comments', id: name }); setCurrentView('marketing-comments') } : undefined} />)
      case 'customers':    return inContacts(<Customers onOpenDeal={canOpen('sales-pipeline') ? id => { setDeepLink({ view: 'sales-pipeline', id }); setCurrentView('sales-pipeline') } : undefined} deepLinkId={deepLink?.view === 'customers' ? deepLink.id : null} onDeepLinkHandled={() => setDeepLink(null)} onOpenBooking={id => { setDeepLink({ view: 'bookings', id }); setCurrentView('bookings') }} onOpenWhatsapp={id => { setWhatsappDeepLinkId(id); setCurrentView('chat-inbox') }} onOpenMetaChat={id => { setInstagramDeepLinkId(id); setCurrentView('chat-inbox') }} onOpenEmail={id => { setEmailDeepLinkId(id); setCurrentView('chat-email') }} onOpenLeadMagnet={canOpen('marketing-lead-magnet') ? id => { setDeepLink({ view: 'marketing-lead-magnet', id }); setCurrentView('marketing-lead-magnet') } : undefined} />)
      case 'leads':        return inContacts(<Leads onOpenDeal={canOpen('sales-pipeline') ? id => { setDeepLink({ view: 'sales-pipeline', id }); setCurrentView('sales-pipeline') } : undefined} deepLinkId={deepLink?.view === 'leads' ? deepLink.id : null} onDeepLinkHandled={() => setDeepLink(null)} onOpenWhatsapp={id => { setWhatsappDeepLinkId(id); setCurrentView('chat-inbox') }} onOpenMetaChat={id => { setInstagramDeepLinkId(id); setCurrentView('chat-inbox') }} onOpenEmail={id => { setEmailDeepLinkId(id); setCurrentView('chat-email') }} onOpenLeadMagnet={canOpen('marketing-lead-magnet') ? id => { setDeepLink({ view: 'marketing-lead-magnet', id }); setCurrentView('marketing-lead-magnet') } : undefined} onOpenBooking={id => { setDeepLink({ view: 'bookings', id }); setCurrentView('bookings') }} onOpenGuest={id => { setDeepLink({ view: 'customers', id }); setCurrentView('customers') }} />)
      case 'calendar':     return <CalendarView />
      case 'work-calendar': return <WorkCalendar />
      case 'chat-inbox':   return <UnifiedInbox key={chatNavKey} onOpenBooking={id => { setDeepLink({ view: 'bookings', id }); setCurrentView('bookings') }} initialWhatsappId={whatsappDeepLinkId} initialInstagramId={instagramDeepLinkId} onDeepLinkHandled={() => { setWhatsappDeepLinkId(null); setInstagramDeepLinkId(null) }} onOpenEmail={id => { setEmailDeepLinkId(id); setCurrentView('chat-email') }} />
      case 'sales-pipeline': return <SalesPipeline deepLinkId={deepLink?.view === 'sales-pipeline' ? deepLink.id : null} onDeepLinkHandled={() => setDeepLink(null)} onOpenChat={id => { setWhatsappDeepLinkId(id); setCurrentView('chat-inbox') }} onOpenMetaChat={id => { setInstagramDeepLinkId(id); setCurrentView('chat-inbox') }} onOpenEmail={id => { setEmailDeepLinkId(id); setCurrentView('chat-email') }} onOpenBooking={id => { setDeepLink({ view: 'bookings', id }); setCurrentView('bookings') }} onOpenGuest={id => { setDeepLink({ view: 'customers', id }); setCurrentView('customers') }} onOpenLead={canOpen('leads') ? id => { setDeepLink({ view: 'leads', id }); setCurrentView('leads') } : undefined} />
      case 'chat-email':   return <EmailInboxPage key={chatNavKey} initialConversationId={emailDeepLinkId ?? undefined} />
      case 'chat-whatsapp-distribution': return <WhatsappDistributionSettings />
      case 'chat-whatsapp-templates': return <WhatsappTemplateSettings />
      case 'chat-whatsapp-profile': return <WhatsappProfileSettings />
      case 'chat-notification-health': return <NotificationHealth />
      case 'chat-response-time': return <ChatResponseTime onOpenLead={id => { setDeepLink({ view: 'leads', id }); setCurrentView('leads') }} />
      case 'open-trips':   return <OpenTrips />
      case 'expenses':     return <Expenses />
      case 'maintenance':  return <Maintenance />
      case 'users':        return <UsersPage />
      case 'roles':        return <RolesPermissionsPage />
      case 'payments':     return <Payments deepLinkId={deepLink?.view === 'payments' ? deepLink.id : null} onDeepLinkHandled={() => setDeepLink(null)} />
      case 'trip-sheet':   return <TripSheet />
      case 'agents':       return <Agents />
      case 'agent-leads':  return <AgentLeadsPage />
      case 'freshsales-archive': return <FreshsalesArchive />
      case 'banks':         return <Banks />
      case 'finance-po-payments': return <PurchaseOrderPayments deepLinkId={deepLink?.view === 'finance-po-payments' ? deepLink.id : null} onDeepLinkHandled={() => setDeepLink(null)} />
      case 'finance-po-reimbursements': return <POReimbursements deepLinkId={deepLink?.view === 'finance-po-reimbursements' ? deepLink.id : null} onDeepLinkHandled={() => setDeepLink(null)} />
      case 'finance-business-trip-reimbursements': return <BusinessTripReimbursements deepLinkId={deepLink?.view === 'finance-business-trip-reimbursements' ? deepLink.id : null} onDeepLinkHandled={() => setDeepLink(null)} />
      case 'finance-delivery-fee-payments': return <DeliveryFeePayments deepLinkId={deepLink?.view === 'finance-delivery-fee-payments' ? deepLink.id : null} onDeepLinkHandled={() => setDeepLink(null)} />
      case 'finance-delivery-fee-reimbursements': return <DeliveryFeeReimbursements deepLinkId={deepLink?.view === 'finance-delivery-fee-reimbursements' ? deepLink.id : null} onDeepLinkHandled={() => setDeepLink(null)} />
      case 'finance-agent-clawback': return <AgentClawbacks />
      case 'finance-flywire': return <FlywireLinks />
      case 'vouchers':      return <Vouchers />
      case 'marketing-dashboard': return <CommandCenterPage onNavigate={setCurrentView} />
      case 'marketing-campaign-hub': return <CampaignHubPage />
      case 'marketing-campaigns': return <CampaignsPage />
      case 'marketing-calendar': return <MarketingComingSoon title="Content Calendar" desc="See every campaign, email send, and scheduled post in one calendar." icon={Calendar} />
      case 'marketing-automations': return <AutomationsHub />
      case 'marketing-workflows': return <AutomationsHub initialTab="workflows" />
      case 'marketing-audiences': return <AudiencesPage />
      case 'marketing-subscribers': return inContacts(<SubscribersPage onOpenDeal={canOpen('sales-pipeline') ? id => { setDeepLink({ view: 'sales-pipeline', id }); setCurrentView('sales-pipeline') } : undefined} onOpenBooking={canOpen('bookings') ? id => { setDeepLink({ view: 'bookings', id }); setCurrentView('bookings') } : undefined} onOpenWhatsapp={canOpen('chat-inbox') ? id => { setWhatsappDeepLinkId(id); setCurrentView('chat-inbox') } : undefined} onOpenMetaChat={canOpen('chat-inbox') ? id => { setInstagramDeepLinkId(id); setCurrentView('chat-inbox') } : undefined} onOpenEmail={canOpen('chat-email') ? id => { setEmailDeepLinkId(id); setCurrentView('chat-email') } : undefined} onOpenLeadMagnet={canOpen('marketing-lead-magnet') ? id => { setDeepLink({ view: 'marketing-lead-magnet', id }); setCurrentView('marketing-lead-magnet') } : undefined} />)
      case 'marketing-lead-magnet': return inContacts(<LeadMagnetPage deepLinkId={deepLink?.view === 'marketing-lead-magnet' ? deepLink.id : null} onDeepLinkHandled={() => setDeepLink(null)} onOpenLead={canOpen('leads') ? id => { setDeepLink({ view: 'leads', id }); setCurrentView('leads') } : undefined} onOpenEmail={canOpen('chat-email') ? id => { setEmailDeepLinkId(id); setCurrentView('chat-email') } : undefined} />)
      // Facebook post / ad comments (Roy, 23 Dec 2026). deepLink.id = a commenter's name, from All contacts
      case 'marketing-comments': return inContacts(<CommentsPage author={deepLink?.view === 'marketing-comments' ? deepLink.id : null} onClearAuthor={() => setDeepLink(null)} onOpenLead={canOpen('leads') ? id => { setDeepLink({ view: 'leads', id }); setCurrentView('leads') } : undefined} />)
      case 'marketing-lead-magnet-template': return <LeadMagnetTemplatePage />
      case 'marketing-subscriber-template': return <SubscriberTemplatePage />
      case 'marketing-content-studio': return <ContentStudioPage />
      case 'marketing-templates': return <TemplatesPage />
      case 'marketing-fonts': return <EmailFontsPage />
      case 'marketing-publishing': return <MarketingComingSoon title="Publishing Center" desc="A weekly publishing queue and schedule across every channel." icon={Send} />
      case 'marketing-landing-pages': return <MarketingComingSoon title="Landing Pages" desc="Build and publish campaign pages straight to the brand website." icon={Globe} />
      case 'marketing-assets': return <MediaKit />
      case 'marketing-performance': return <PerformancePage />
      case 'marketing-reports': return <CollaborationBooksReport />
      case 'marketing-sheet-sync-log': return <SheetSyncLog />
      case 'marketing-meta-capi-log': return <MetaCapiLog />
      case 'marketing-google-ads': return <GoogleAdsPage />
      case 'marketing-meta-ads': return <MetaAdsPage links={{
        // Email-only or chat-only access doesn't exist: both menus go to the same roles
        onOpenConversation: canOpen('chat-inbox') && canOpen('chat-email') ? t => {
          if (t.type === 'email') { setEmailDeepLinkId(t.id); setCurrentView('chat-email') }
          else { (t.type === 'whatsapp' ? setWhatsappDeepLinkId : setInstagramDeepLinkId)(t.id); setCurrentView('chat-inbox') }
        } : undefined,
        onOpenLead: canOpen('leads') ? id => { setDeepLink({ view: 'leads', id }); setCurrentView('leads') } : undefined,
        onOpenLeadMagnet: canOpen('marketing-lead-magnet') ? id => { setDeepLink({ view: 'marketing-lead-magnet', id }); setCurrentView('marketing-lead-magnet') } : undefined,
      }} />
      case 'marketing-settings': return <MarketingBrands />
      case 'my-works':       return <MyWorksPage onOpenDeal={canOpen('sales-pipeline') ? id => { setDeepLink({ view: 'sales-pipeline', id }); setCurrentView('sales-pipeline') } : undefined} />
      case 'my-approvals':   return <MyApprovalsPage />
      case 'my-leave-requests': return <MyLeaveRequestsPage />
      case 'my-business-trips': return <MyBusinessTripsPage />
      case 'my-purchase-requests': return <MyPurchaseRequestsPage />
      case 'my-service-requests': return <MyServiceRequests />
      case 'service-invoices': return <SalesInvoicesPage onOpenBooking={id => { setDeepLink({ view: 'bookings', id }); setCurrentView('bookings') }} />
      case 'my-recruitment': return <MyRecruitmentRequestsPage />
      case 'my-overtime':    return <MyOvertimePage />
      case 'my-loans':       return <MyLoansPage />
      case 'activity-log':   return <ActivityLog />
      case 'document-version-control': return <DocumentVersionControlProto />
      case 'statistics':     return <Statistics />
      case 'finance-stats':  return <FinanceTabView />
      case 'sales-stats':    return <SalesStats />
      case 'leads-stats':    return <LeadsStats />
      case 'won-attribution': return <WonAttribution />
      case 'purchasing-overview':   return <PurchasingOverview />
      case 'purchasing-requests':  return <PurchasingRequestsPage onOpenPo={(id: string) => { setPendingPoId(id); setCurrentView('purchasing-orders') }} onOpenTransfer={(id: string) => { setDeepLink({ view: 'purchasing-transfers', id }); setCurrentView('purchasing-transfers') }} deepLinkId={deepLink?.view === 'purchasing-requests' ? deepLink.id : null} onDeepLinkHandled={() => setDeepLink(null)} />
      case 'purchasing-orders':    return <PurchasingOrdersPage openPoId={pendingPoId} onOpenPoHandled={() => setPendingPoId(null)} onOpenRequest={(id: string) => { setDeepLink({ view: 'purchasing-requests', id }); setCurrentView('purchasing-requests') }} onOpenTransfer={(id: string) => { setDeepLink({ view: 'purchasing-transfers', id }); setCurrentView('purchasing-transfers') }} />
      case 'purchasing-services':  return <PurchasingServicesPage />
      case 'purchasing-items':     return <PurchasingItemsPage />
      case 'purchasing-item-types': return <PurchasingItemTypesPage />
      case 'purchasing-locations': return <PurchasingLocationsPage />
      case 'purchasing-stock':     return <PurchasingStockPage onOpenPo={(id: string) => { setPendingPoId(id); setCurrentView('purchasing-orders') }} onOpenRequest={(id: string) => { setDeepLink({ view: 'purchasing-requests', id }); setCurrentView('purchasing-requests') }} onOpenTransfer={(id: string) => { setDeepLink({ view: 'purchasing-transfers', id }); setCurrentView('purchasing-transfers') }} />
      case 'purchasing-transfers':    return <PurchasingTransfersPage deepLinkId={deepLink?.view === 'purchasing-transfers' ? deepLink.id : null} onDeepLinkHandled={() => setDeepLink(null)} onOpenRequest={(id: string) => { setDeepLink({ view: 'purchasing-requests', id }); setCurrentView('purchasing-requests') }} onOpenPo={(id: string) => { setPendingPoId(id); setCurrentView('purchasing-orders') }} />
      case 'purchasing-stock-counts': return <PurchasingStockCountsPage />
      case 'purchasing-initial-stock-opname': return <PurchasingInitialStockOpnamePage />
      case 'purchasing-suppliers':    return <PurchasingSuppliersPage />
      case 'purchasing-exceptions':   return <PurchasingExceptionsPage />
      case 'purchasing-withdrawals':  return <PurchasingWithdrawalsPage />
      case 'purchasing-usage-stats':  return <PurchasingUsageStatsPage />
      case 'purchasing-trip-usage':   return <PurchasingTripUsagePage />
      case 'purchasing-reports':      return <PurchasingReportsPage />
      case 'inventory-items':         return <InventoryItemsPage />
      case 'inventory-rooms':         return <InventoryRoomsPage />
      case 'inventory-opname':        return <InventoryOpnamePage />
      case 'pos-categories': return <PosCategoriesPage />
      case 'pos-recipes':    return <PosRecipesPage />
      case 'pos-menu':       return <PosMenuPage />
      case 'pos-packages':   return <PosPackagesPage />
      case 'pos-discounts':  return <PosDiscountsPage />
      case 'pos-billing':    return <PosBillingHistoryPage />
      case 'hr-overview':   return <HROverview onNavigate={setCurrentView} />
      case 'hr-employees':  return <EmployeesPage />
      case 'hr-leave-requests': return <LeaveRequestsPage />
      case 'hr-business-trips': return <BusinessTripsPage />
      case 'hr-overtime':    return <OvertimeRequestsPage />
      case 'hr-candidates': return <CandidatesPage />
      case 'hr-onboarding': return <OnboardingPage />
      case 'hr-recruitment': return <RecruitmentRequestsPage />
      case 'hr-entities-assignments': return <EntitiesAssignmentsPage deepLinkId={deepLink?.view === 'hr-entities-assignments' ? deepLink.id : null} onDeepLinkHandled={() => setDeepLink(null)} />
      case 'hr-compensation': return <CompensationPage />
      case 'hr-performance-reviews':  return <PerformanceReviewsPage />
      case 'hr-payroll':    return <PayrollPage />
      case 'hr-attendance': return <AttendanceRecapPage />
      case 'hr-national-holidays': return <NationalHolidaysPage />
      case 'hr-loans': return <EmployeeLoansPage />
      case 'my-drive': return <HrDrivePage deepLinkId={deepLink?.view === 'my-drive' ? deepLink.id : null} onDeepLinkHandled={() => setDeepLink(null)} />
      case 'hr-boat-documents': return <BoatDocumentsPage deepLinkId={deepLink?.view === 'hr-boat-documents' ? deepLink.id : null} onDeepLinkHandled={() => setDeepLink(null)} />
      case 'hr-separation': return <SeparationPage />
      case 'settings':      return (
        <div className="space-y-6">
          <div>
            <h3 className="text-2xl font-bold tracking-tight">Settings</h3>
            <p className="text-muted-foreground text-sm">System configuration</p>
          </div>
          <CompanySettings />
          <TncPdfSettings />
          <ResetBookingCounter />
        </div>
      )
      default:              return <CalendarView />
    }
  }

  return (
    <>
    <TenantTheme slug={session.user.tenantSlug ?? 'samara'} branding={branding} />
    <SidebarProvider defaultOpen={sidebarDefaultOpen}>
      <div className="flex min-h-screen bg-background w-full" data-tenant={session.user.tenantSlug ?? 'samara'}>
        <Sidebar>
          <SidebarHeader className="px-5 py-5 border-b border-sidebar-border">
            <div className="flex items-center gap-3">
              <img
                src={branding.logoUrl}
                alt={branding.name}
                className={`h-11 w-auto object-contain${branding.logoOnDark ? ' dark:hidden' : ''}`}
              />
              {branding.logoOnDark && (
                <img
                  src={branding.logoOnDark}
                  alt={branding.name}
                  className="h-11 w-auto object-contain hidden dark:block"
                />
              )}
            </div>
          </SidebarHeader>

          <SidebarContent className="gap-0">
            {(() => {
              const renderItems = (items: NavItem[], asChild = false) => items.map((item) => {
                const Icon = item.icon
                const showDot =
                  (item.id === 'payments' && isFinance && (pendingPayments + pendingRefunds) > 0) ||
                  (item.id === 'bookings' && !isFinance && (invoiceReadyCount + pendingRefunds) > 0) ||
                  (item.id === 'purchasing-requests' && pendingRequestOrders > 0) ||
                  (item.id === 'purchasing-transfers' && pendingTransfers > 0) ||
                  (item.id === 'purchasing-orders' && pendingDraftPOs > 0) ||
                  (item.id === 'my-approvals' && pendingMyApprovals > 0) ||
                  (item.id === 'my-works' && openAssignedWorks > 0) ||
                  (item.id === 'hr-leave-requests' && pendingHrLeaveRequests > 0) ||
                  (item.id === 'hr-business-trips' && pendingHrBusinessTrips > 0) ||
                  (item.id === 'hr-overtime' && pendingHrOvertime > 0) ||
                  (item.id === 'hr-recruitment' && pendingHrRecruitment > 0) ||
                  (item.id === 'my-recruitment' && pendingMyUserInterviews > 0) ||
                  (item.id === 'finance-po-payments' && pendingPOPayments > 0) ||
                  (item.id === 'finance-po-reimbursements' && pendingPOReimbursements > 0) ||
                  (item.id === 'finance-delivery-fee-payments' && pendingDeliveryFeePayments > 0) ||
                  (item.id === 'finance-delivery-fee-reimbursements' && pendingDeliveryFeeReimbursements > 0) ||
                  (item.id === 'finance-business-trip-reimbursements' && pendingBusinessTripReimbursements > 0) ||
                  (item.id === 'chat-email' && unreadEmailInbox > 0) ||
                  (item.id === 'chat-inbox' && (unreadWhatsapp + unreadInstagram) > 0) ||
                  (item.id === 'contacts' && newLeadsCount > 0)
                const dotCount =
                  item.id === 'payments' && isFinance ? pendingPayments + pendingRefunds :
                  item.id === 'bookings' && !isFinance ? invoiceReadyCount + pendingRefunds :
                  item.id === 'purchasing-requests' ? pendingRequestOrders :
                  item.id === 'purchasing-transfers' ? pendingTransfers :
                  item.id === 'purchasing-orders' ? pendingDraftPOs :
                  item.id === 'my-approvals' ? pendingMyApprovals :
                  item.id === 'my-works' ? openAssignedWorks :
                  item.id === 'hr-leave-requests' ? pendingHrLeaveRequests :
                  item.id === 'hr-business-trips' ? pendingHrBusinessTrips :
                  item.id === 'hr-overtime' ? pendingHrOvertime :
                  item.id === 'hr-recruitment' ? pendingHrRecruitment :
                  item.id === 'my-recruitment' ? pendingMyUserInterviews :
                  item.id === 'finance-po-payments' ? pendingPOPayments :
                  item.id === 'finance-po-reimbursements' ? pendingPOReimbursements :
                  item.id === 'finance-delivery-fee-payments' ? pendingDeliveryFeePayments :
                  item.id === 'finance-delivery-fee-reimbursements' ? pendingDeliveryFeeReimbursements :
                  item.id === 'finance-business-trip-reimbursements' ? pendingBusinessTripReimbursements :
                  item.id === 'chat-email' ? unreadEmailInbox :
                  item.id === 'chat-inbox' ? unreadWhatsapp + unreadInstagram :
                  item.id === 'contacts' ? newLeadsCount :
                  0
                const isItemActive = navView === item.id
                return (
                  <SidebarMenuItem key={item.id}>
                    <SidebarMenuButton
                      onClick={() => {
                        setCurrentView(item.id)
                        if (item.id === 'bookings') markInvoiceReadyAsRead()
                        if (item.id === 'contacts') markNewLeadsAsRead()
                      }}
                      isActive={isItemActive}
                      className={`relative !py-3.5 !px-3 rounded-lg transition-colors ${asChild ? 'pl-8 text-xs' : 'text-[13px]'} ${
                        isItemActive
                          ? 'bg-sidebar-active text-sidebar-active-foreground font-semibold hover:bg-sidebar-active hover:text-sidebar-active-foreground'
                          : asChild
                            ? 'text-sidebar-muted-foreground font-normal hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'
                            : 'text-sidebar-foreground font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'
                      }`}
                    >
                      <div className="relative shrink-0">
                        <Icon className={`${asChild ? 'h-3.5 w-3.5' : 'h-[17px] w-[17px]'} ${isItemActive ? 'text-sidebar-active-foreground' : 'text-sidebar-muted-foreground'}`} />
                        <AnimatePresence>
                          {showDot && (
                            <motion.span
                              key={dotCount}
                              initial={{ scale: 0, opacity: 0 }}
                              animate={{ scale: 1, opacity: 1 }}
                              exit={{ scale: 0, opacity: 0 }}
                              transition={{ type: 'spring', stiffness: 500, damping: 25 }}
                              className="absolute -top-2 -right-2 min-w-4 h-4 px-1 bg-destructive text-destructive-foreground text-[9px] font-bold tabular-nums rounded-full ring-2 ring-sidebar flex items-center justify-center leading-none"
                            >
                              {dotCount > 9 ? '9+' : dotCount}
                            </motion.span>
                          )}
                        </AnimatePresence>
                      </div>
                      <span className="truncate">{item.label}</span>
                      {isItemActive && <span className="absolute right-2 top-1/2 -translate-y-1/2 w-1 h-4 rounded-full bg-sidebar-primary" />}
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )
              })

              // Shared collapsible-section chrome used by both the Admin (domain groups)
              // and Sales & Marketing (division groups) sidebars below.
              const renderExpandableSection = (key: string, label: string, SectionIcon: React.ElementType, sectionItems: NavItem[], isSectionActive: boolean) => {
                const isExpanded = isSectionActive || expandedGroups.has(key)

                return (
                  <div key={key} className={`rounded-lg transition-colors ${isExpanded ? 'bg-sidebar-accent/50 pb-2' : ''}`}>
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        onClick={() => setExpandedGroups(prev => {
                          const next = new Set(prev)
                          if (next.has(key)) next.delete(key)
                          else next.add(key)
                          return next
                        })}
                        className={`!py-3.5 !px-3 rounded-lg text-[14px] transition-colors ${
                          isSectionActive
                            ? 'text-sidebar-active-foreground font-semibold hover:bg-sidebar-accent'
                            : 'text-sidebar-foreground font-semibold hover:bg-sidebar-accent'
                        }`}
                      >
                        <SectionIcon className={`h-[17px] w-[17px] shrink-0 ${isSectionActive ? 'text-sidebar-active-foreground' : 'text-sidebar-muted-foreground'}`} />
                        <span className="flex-1 truncate">{label}</span>
                        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-sidebar-muted-foreground transition-transform duration-200 ${isExpanded ? '' : '-rotate-90'}`} />
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                    <AnimatePresence initial={false}>
                      {isExpanded && (
                        <motion.div
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: 'auto', opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={{ duration: 0.18, ease: 'easeInOut' }}
                          className="overflow-hidden"
                        >
                          {key === 'marketing' ? (
                            <>
                              <SidebarMenu className="pt-4 px-1 gap-4">
                                {renderItems(sectionItems.filter(i => !i.subGroup), true)}
                              </SidebarMenu>
                              {MARKETING_SUB_GROUPS.map(sub => (
                                (() => {
                                  const subItems = sectionItems.filter(i => i.subGroup === sub.key)
                                  if (!subItems.length) return null
                                  return (
                                    <div key={sub.key} className="mt-4">
                                      <div className="pl-3 pb-2 flex items-center text-[10px] font-semibold uppercase tracking-wider text-primary-strong">
                                        {sub.label}
                                      </div>
                                      <SidebarMenu className="px-1 gap-4">{renderItems(subItems, true)}</SidebarMenu>
                                    </div>
                                  )
                                })()
                              ))}
                            </>
                          ) : (
                            <SidebarMenu className="pt-4 px-1 gap-4">{renderItems(sectionItems, true)}</SidebarMenu>
                          )}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                )
              }

              if (isAdmin) {
                const activeGroupKey = navigationItems.find(i => i.id === navView)?.group

                return (
                  <SidebarGroup className="!p-3 pt-4">
                    <SidebarGroupLabel className="!h-auto px-2 pb-2.5 text-[11px] font-semibold uppercase tracking-wider text-sidebar-muted-foreground">
                      Menu
                    </SidebarGroupLabel>
                    <SidebarMenu className="gap-5">
                      {NAV_GROUPS.map(group => {
                        const groupItems = visibleNavItems.filter(i => i.group === group.key)
                        if (!groupItems.length) return null

                        // "Main" is just the single Dashboard entry-point — a plain link, not
                        // an expandable module like the ones below.
                        if (group.key === 'main') return <React.Fragment key={group.key}>{renderItems(groupItems)}</React.Fragment>

                        const GroupIcon = group.icon ?? Boxes
                        const isGroupActive = group.key === activeGroupKey
                        return renderExpandableSection(group.key, group.label, GroupIcon, groupItems, isGroupActive)
                      })}
                    </SidebarMenu>
                  </SidebarGroup>
                )
              }

              // Combined Sales & Marketing accounts see both divisions' items merged into
              // one nav list (roleMatches expands SALES_MARKETING into SALES + MARKETING),
              // so bucket them back into two labeled, collapsible sections — same chrome as
              // Admin's domain groups — instead of one flat, unlabeled list.
              if (userRole === 'SALES_MARKETING') {
                const divisionOf = (item: NavItem): 'sales' | 'marketing' | null => {
                  if (item.group === 'main') return null
                  if (item.roles.includes('SALES')) return 'sales'
                  if (item.roles.includes('MARKETING')) return 'marketing'
                  return null
                }
                const DIVISIONS: { key: 'sales' | 'marketing'; label: string; icon: React.ElementType }[] = [
                  { key: 'sales',     label: 'Sales',     icon: Briefcase },
                  { key: 'marketing', label: 'Marketing', icon: Send },
                ]
                const mainItems = visibleNavItems.filter(i => i.group === 'main')
                const activeNavItem = navigationItems.find(i => i.id === navView)
                const activeDivision = activeNavItem ? divisionOf(activeNavItem) : null

                return (
                  <SidebarGroup className="!p-3 pt-4">
                    <SidebarGroupLabel className="!h-auto px-2 pb-2.5 text-[11px] font-semibold uppercase tracking-wider text-sidebar-muted-foreground">
                      Menu
                    </SidebarGroupLabel>
                    <SidebarMenu className="gap-5">
                      {renderItems(mainItems)}
                      {DIVISIONS.map(division => {
                        const divisionItems = visibleNavItems.filter(i => divisionOf(i) === division.key)
                        if (!divisionItems.length) return null
                        return renderExpandableSection(division.key, division.label, division.icon, divisionItems, division.key === activeDivision)
                      })}
                    </SidebarMenu>
                  </SidebarGroup>
                )
              }

              // Finance Director accounts see Purchasing + Finance + HR items merged into
              // one nav list (roleMatches expands FINANCE_DIRECTOR into those three roles),
              // so bucket them back into three labeled, collapsible sections — same treatment
              // as Sales & Marketing above — instead of one flat, unlabeled list.
              if (userRole === 'FINANCE_DIRECTOR') {
                const divisionOf = (item: NavItem): 'purchasing' | 'finance' | 'hr' | null => {
                  // Keyed off the item's own declared `group` rather than its `roles` array —
                  // some Finance-Director-only items (e.g. "Stock Opname Awal") deliberately
                  // exclude PURCHASING/WAREHOUSE from `roles` (no approval step for those
                  // roles), which made the old roles-based inference silently drop them from
                  // every division here even though they passed the outer visibility check.
                  if (item.group === 'purchasing' || item.group === 'inventory') return 'purchasing'
                  if (item.group === 'finance') return 'finance'
                  if (item.group === 'hr') return 'hr'
                  return null
                }
                const DIVISIONS = NAV_GROUPS.filter((g): g is typeof g & { key: 'purchasing' | 'finance' | 'hr'; icon: React.ElementType } =>
                  g.key === 'purchasing' || g.key === 'finance' || g.key === 'hr'
                )
                const mainItems = visibleNavItems.filter(i => i.group === 'main')
                const activeNavItem = navigationItems.find(i => i.id === navView)
                const activeDivision = activeNavItem ? divisionOf(activeNavItem) : null

                return (
                  <SidebarGroup className="!p-3 pt-4">
                    <SidebarGroupLabel className="!h-auto px-2 pb-2.5 text-[11px] font-semibold uppercase tracking-wider text-sidebar-muted-foreground">
                      Menu
                    </SidebarGroupLabel>
                    <SidebarMenu className="gap-5">
                      {renderItems(mainItems)}
                      {DIVISIONS.map(division => {
                        const divisionItems = visibleNavItems.filter(i => divisionOf(i) === division.key)
                        if (!divisionItems.length) return null
                        return renderExpandableSection(division.key, division.label, division.icon, divisionItems, division.key === activeDivision)
                      })}
                    </SidebarMenu>
                  </SidebarGroup>
                )
              }

              // Every other role (incl. custom roles via allowedModules): when its items span
              // two or more modules — or one module on top of the personal "main" items (e.g.
              // HR's own "Business Trip" vs. the HR-wide "Business Trips") — title each
              // module's block (NAV_GROUPS order) so a long mixed list isn't ambiguous.
              // Only a list that's all one kind stays flat.
              const moduleGroups = NAV_GROUPS
                .filter(g => g.key !== 'main')
                .map(g => ({ ...g, items: visibleNavItems.filter(i => i.group === g.key) }))
                .filter(g => g.items.length > 0)
              const mainItems = visibleNavItems.filter(i => i.group === 'main')

              if (moduleGroups.length >= 2 || (moduleGroups.length === 1 && mainItems.length > 0)) {
                return (
                  <SidebarGroup className="!p-3 pt-4">
                    <SidebarGroupLabel className="!h-auto px-2 pb-2.5 text-[11px] font-semibold uppercase tracking-wider text-sidebar-muted-foreground">
                      Menu
                    </SidebarGroupLabel>
                    {mainItems.length > 0 && <SidebarMenu className="gap-5">{renderItems(mainItems)}</SidebarMenu>}
                    {moduleGroups.map(group => (
                      <div key={group.key} className="mt-6">
                        <div className="px-2 pb-2.5 text-[11px] font-semibold uppercase tracking-wider text-primary-strong">
                          {group.label}
                        </div>
                        <SidebarMenu className="gap-5">{renderItems(group.items)}</SidebarMenu>
                      </div>
                    ))}
                  </SidebarGroup>
                )
              }

              return (
                <SidebarGroup className="!p-3 pt-4">
                  <SidebarGroupLabel className="!h-auto px-2 pb-2.5 text-[11px] font-semibold uppercase tracking-wider text-sidebar-muted-foreground">
                    Menu
                  </SidebarGroupLabel>
                  <SidebarMenu className="gap-5">{renderItems(visibleNavItems)}</SidebarMenu>
                </SidebarGroup>
              )
            })()}
          </SidebarContent>

          <SidebarFooter className="px-5 py-4 border-t border-sidebar-border">
            <p className="text-[10.5px] text-center text-sidebar-muted-foreground">
              © 2026 {branding.name}.
            </p>
          </SidebarFooter>
        </Sidebar>

        <main className="flex-1 overflow-auto">
          <header className="sticky top-0 z-10 flex h-12 items-center border-b bg-background/95 backdrop-blur-sm px-3 xl:px-4">
            <SidebarTrigger className="h-8 w-8 shrink-0" />
            <div className="flex-1" />

            <div className="flex items-center gap-3">

              <ThemeToggle />

              {/* ── Notification Bell ── */}
              <div className="relative" ref={notifRef}>
              <button
                onClick={() => setNotifOpen(v => !v)}
                aria-label="Notifications"
                aria-haspopup="true"
                aria-expanded={notifOpen}
                className="relative p-2.5 rounded-full hover:bg-muted transition-colors"
              >
                <motion.div
                  initial={{ rotate: 0 }}
                  animate={bellShake ? { rotate: [0, -22, 22, -14, 14, -6, 6, 0] } : { rotate: 0 }}
                  transition={{ duration: 0.65, ease: 'easeInOut' }}
                >
                  <Bell className="h-5 w-5 text-muted-foreground" />
                </motion.div>

                <AnimatePresence>
                  {unreadCount > 0 && (
                    <motion.span
                      key={unreadCount}
                      initial={{ scale: 0, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      exit={{ scale: 0, opacity: 0 }}
                      transition={{ type: 'spring', stiffness: 500, damping: 22 }}
                      className="absolute top-0.5 right-0.5 min-w-4 h-4 px-1 bg-destructive text-destructive-foreground text-[9px] font-bold tabular-nums rounded-full ring-2 ring-background flex items-center justify-center leading-none pointer-events-none"
                    >
                      {unreadCount > 9 ? '9+' : unreadCount}
                    </motion.span>
                  )}
                </AnimatePresence>
              </button>

              <AnimatePresence>
                {notifOpen && (
                  <motion.div
                    variants={dropdownVariants}
                    initial="hidden"
                    animate="visible"
                    exit="hidden"
                    transition={{ duration: 0.15, ease: 'easeOut' }}
                    style={{ transformOrigin: 'top right' }}
                    className="fixed left-2 right-2 top-14 sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-2 sm:w-80 rounded-xl border bg-background shadow-xl z-50 overflow-hidden"
                  >
                    {/* Dropdown header */}
                    <div className="flex items-center justify-between px-4 py-3 border-b bg-muted/30">
                      <span className="font-semibold text-sm">Notifications</span>
                      {unreadCount > 0 && (
                        <button
                          onClick={markAllRead}
                          className="flex items-center gap-1 text-xs text-brand hover:underline"
                        >
                          <CheckCheck className="h-3 w-3" />
                          Mark all as read
                        </button>
                      )}
                    </div>

                    {/* Notification list */}
                    <div className="max-h-80 overflow-y-auto divide-y">
                      {notifications.length === 0 ? (
                        <div className="px-4 py-8 text-center text-sm text-muted-foreground">
                          No notifications
                        </div>
                      ) : notifications.slice(0, 20).map((n, i) => {
                        const Icon  = NOTIF_ICON[n.type]  ?? Bell
                        const color = NOTIF_COLOR[n.type] ?? 'text-muted-foreground'
                        return (
                          <motion.button
                            key={n.id}
                            initial={{ opacity: 0, x: 10 }}
                            animate={{ opacity: 1, x: 0 }}
                            transition={{ delay: i * 0.03, duration: 0.18 }}
                            onClick={() => handleNotifClick(n)}
                            className={[
                              'w-full text-left px-4 py-3 hover:bg-muted/50 transition-colors flex items-start gap-3',
                              !n.isRead ? 'bg-info/5' : '',
                            ].join(' ')}
                          >
                            <div className={`mt-0.5 shrink-0 ${color}`}>
                              <Icon className="h-4 w-4" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className={`text-xs font-semibold ${!n.isRead ? 'text-foreground' : 'text-muted-foreground'}`}>
                                {n.title}
                              </p>
                              {/* FORM_LEAK lists every missed enquiry, one per line (src/lib/form-leak-report.ts) */}
                              <p className={`text-xs text-muted-foreground mt-0.5 ${n.type === 'FORM_LEAK' ? 'whitespace-pre-line' : 'line-clamp-2'}`}>{n.body}</p>
                              <p className="text-[10px] text-muted-foreground/70 mt-1" suppressHydrationWarning>{formatRelative(n.createdAt)}</p>
                            </div>
                            {!n.isRead && (
                              <span className="shrink-0 mt-1.5 w-2 h-2 rounded-full bg-info" />
                            )}
                          </motion.button>
                        )
                      })}
                    </div>

                    {/* Footer */}
                    <div className="border-t px-4 py-2 bg-muted/20 flex gap-3 justify-center">
                      {notifications.some(n => n.type.startsWith('DEPOSIT_DUE')) && (
                        <button
                          onClick={() => { setCurrentView('bookings'); setNotifOpen(false) }}
                          className="text-xs text-primary hover:underline"
                        >
                          View bookings →
                        </button>
                      )}
                      {isFinance && (
                        <button
                          onClick={() => { setCurrentView('payments'); setNotifOpen(false) }}
                          className="text-xs text-brand hover:underline"
                        >
                          View payments →
                        </button>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
              </div>

              {/* ── Separator ── */}
              <div className="h-6 w-px bg-border" />

              {/* ── Sales Online / Offline (round-robin) ── */}
              {userRole === 'SALES' && <SalesOnlineToggle />}

              {/* ── User Menu ── */}
              <div className="relative" ref={userMenuRef}>
                <button
                  onClick={() => setShowUserMenu(v => !v)}
                  aria-haspopup="menu"
                  aria-expanded={showUserMenu}
                  className="flex items-center gap-3 rounded-xl px-3 py-2 hover:bg-muted transition-colors"
                >
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand text-brand-foreground text-sm font-semibold uppercase">
                    {session.user.name?.charAt(0) ?? session.user.email?.charAt(0) ?? 'U'}
                  </div>
                  <div className="text-left hidden sm:block min-w-18">
                    <span className={`inline-block rounded-md px-2 py-0.5 text-[10px] font-semibold leading-none mb-1 ${roleBadgeColor[badgeRole] ?? 'bg-muted text-muted-foreground'}`}>
                      {roleLabel[badgeRole] ?? badgeRole}
                    </span>
                    <p className="text-sm font-medium text-foreground leading-none">
                      {session.user.name ?? session.user.email}
                    </p>
                  </div>
                  <motion.div animate={{ rotate: showUserMenu ? 180 : 0 }} transition={{ duration: 0.2 }}>
                    <ChevronDown className="h-4 w-4 text-muted-foreground" />
                  </motion.div>
                </button>

                <AnimatePresence>
                  {showUserMenu && (
                    <motion.div
                      variants={dropdownVariants}
                      initial="hidden"
                      animate="visible"
                      exit="hidden"
                      transition={{ duration: 0.15, ease: 'easeOut' }}
                      style={{ transformOrigin: 'top right' }}
                      className="absolute right-0 top-full mt-1 w-48 rounded-md border bg-background shadow-md z-50 overflow-hidden"
                    >
                      <button
                        onClick={openProfileDialog}
                        className="flex w-full items-center gap-2 px-3 py-2.5 text-sm text-foreground hover:bg-muted transition-colors"
                      >
                        <UserPen className="h-4 w-4 text-muted-foreground" />
                        Edit Profile
                      </button>
                      <button
                        onClick={() => { setShowUserMenu(false); setSignatureOpen(true) }}
                        className="flex w-full items-center gap-2 px-3 py-2.5 text-sm text-foreground hover:bg-muted transition-colors"
                      >
                        <Mail className="h-4 w-4 text-muted-foreground" />
                        Email Signature
                      </button>
                      <button
                        onClick={() => { setShowUserMenu(false); setEmailSendingOpen(true) }}
                        className="flex w-full items-center gap-2 px-3 py-2.5 text-sm text-foreground hover:bg-muted transition-colors"
                      >
                        <Send className="h-4 w-4 text-muted-foreground" />
                        Send via Zoho
                      </button>
                      <div className="border-t mx-2" />
                      {session.user.enteredBySuperAdminId && (
                        <button
                          onClick={backToSuperAdmin}
                          className="flex w-full items-center gap-2 px-3 py-2.5 text-sm text-foreground hover:bg-muted transition-colors"
                        >
                          <Shield className="h-4 w-4 text-muted-foreground" />
                          Back to Super Admin
                        </button>
                      )}
                      <button
                        onClick={() => triggerTransition(() => signOut({ callbackUrl: '/login' }), 900, branding)}
                        className="flex w-full items-center gap-2 px-3 py-2.5 text-sm text-destructive hover:bg-destructive/10 transition-colors"
                      >
                        <LogOut className="h-4 w-4" />
                        Sign Out
                      </button>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

            </div>
          </header>

          {/* overflow-x-clip, NOT overflow-x-hidden — `hidden` on one axis forces the other
              to `auto`, turning this div into its own (non-scrolling) scroll container, which
              silently kills `position: sticky` on anything inside (e.g. the Create PR request
              sidebar). `clip` cuts horizontal overflow without creating a scroll container, so
              sticky resolves against `main.overflow-auto` above. */}
          <div data-erp-main className="p-3 sm:p-4 xl:p-6 overflow-x-clip">
            {/* Sales whose phone isn't getting pushes — can't be dismissed (src/components/PushHealthBanner.tsx) */}
            <PushHealthBanner role={userRole} />
            {/* Phones: every data table in here turns into a card list (globals.css) */}
            <ResponsiveTables />
            <AnimatePresence mode="wait">
              <motion.div
                key={activeView}
                variants={pageVariants}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={{ duration: 0.2, ease: [0.25, 0.1, 0.25, 1] }}
              >
                {renderView()}
              </motion.div>
            </AnimatePresence>
          </div>
        </main>
      </div>
    </SidebarProvider>

    {session?.user?.id && (
      <>
        <EmailSignatureDialog open={signatureOpen} onOpenChange={setSignatureOpen} userId={session.user.id} />
        <EmailSendingDialog open={emailSendingOpen} onOpenChange={setEmailSendingOpen} />
      </>
    )}

    {/* ── Edit Profile Dialog ── */}
    <Dialog open={profileOpen} onOpenChange={v => { if (!v) setProfileOpen(false) }}>
      <DialogContent className="sm:max-w-sm max-h-[90vh] overflow-y-auto" onInteractOutside={e => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>Edit Profile</DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-1">
          {/* Name */}
          <div className="space-y-1.5">
            <Label htmlFor="profile-name">Name</Label>
            <Input
              id="profile-name"
              value={profileName}
              onChange={e => setProfileName(e.target.value)}
              disabled={profileSaving}
              placeholder="Your name"
            />
          </div>

          <PushNotificationSettings />

          <div className="border-t pt-4 space-y-3">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Change Password <span className="font-normal normal-case">(optional)</span></p>

            {/* Current password */}
            <div className="space-y-1.5">
              <Label htmlFor="profile-cur-pw">Current Password</Label>
              <div className="relative">
                <Input
                  id="profile-cur-pw"
                  type={showCurPw ? 'text' : 'password'}
                  value={profileCurPw}
                  onChange={e => setProfileCurPw(e.target.value)}
                  disabled={profileSaving}
                  placeholder="••••••••"
                  className="pr-9"
                />
                <button
                  type="button"
                  className="absolute right-2.5 top-2.5 text-muted-foreground hover:text-foreground"
                  onClick={() => setShowCurPw(v => !v)}
                  tabIndex={-1}
                  aria-label={showCurPw ? 'Hide password' : 'Show password'}
                >
                  {showCurPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {/* New password */}
            <div className="space-y-1.5">
              <Label htmlFor="profile-new-pw">New Password</Label>
              <div className="relative">
                <Input
                  id="profile-new-pw"
                  type={showNewPw ? 'text' : 'password'}
                  value={profileNewPw}
                  onChange={e => setProfileNewPw(e.target.value)}
                  disabled={profileSaving}
                  placeholder="Min. 6 characters"
                  className="pr-9"
                />
                <button
                  type="button"
                  className="absolute right-2.5 top-2.5 text-muted-foreground hover:text-foreground"
                  onClick={() => setShowNewPw(v => !v)}
                  tabIndex={-1}
                  aria-label={showNewPw ? 'Hide password' : 'Show password'}
                >
                  {showNewPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {/* Confirm new password */}
            <div className="space-y-1.5">
              <Label htmlFor="profile-conf-pw">Confirm New Password</Label>
              <Input
                id="profile-conf-pw"
                type="password"
                value={profileConfPw}
                onChange={e => setProfileConfPw(e.target.value)}
                disabled={profileSaving}
                placeholder="Repeat new password"
              />
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setProfileOpen(false)} disabled={profileSaving}>
            Cancel
          </Button>
          <Button onClick={handleProfileSave} loading={profileSaving}>
            {profileSaving ? 'Saving…' : 'Save Changes'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  )
}
