// Shared sidebar/module catalog — used by src/app/page.tsx to render the sidebar and by
// the Roles & Permissions admin screen (src/components/roles/RolesPermissions.tsx) to
// build its per-role checklist. `roles` on each item is only the DEFAULT access list —
// the effective, admin-editable list lives in RoleModuleAccess (see src/lib/role-permissions.ts).
import {
  Calendar, Users, Ship, UserCog, CreditCard, Bell, CheckCircle2, TrendingUp, TrendingDown,
  Briefcase, Tag, Shield, Building2, Settings, ShoppingCart, ClipboardList, Boxes,
  ArrowRightLeft, Package, MapPin, IdCard, Wallet, Banknote, Compass, Send, LayoutTemplate,
  UserPlus, LayoutDashboard, Zap, PenSquare, Globe, Image, LineChart, Layers, FileText,
  MessageCircle, Mail, Receipt, Martini, Percent, PackagePlus, CalendarCheck, CalendarOff, HandCoins,
  Anchor, KeyRound, CalendarDays, Plane, Star, Clock, UserX, Target, Archive, DoorOpen, Shuffle, History, Kanban, CaseSensitive, ListTodo, Trophy,
  BriefcaseBusiness, UserSearch, ClipboardCheck, Store, Timer, BellRing, FileCog, MailPlus, Film, Link2, HardDrive, ConciergeBell,
} from 'lucide-react'

export type View = 'service-invoices' | 'my-service-requests' | 'contacts' | 'dashboard' | 'my-works' | 'my-approvals' | 'my-leave-requests' | 'my-business-trips' | 'my-purchase-requests' | 'my-recruitment' | 'my-overtime' | 'my-loans' | 'statistics' | 'sales-stats' | 'finance-stats' | 'leads-stats' | 'won-attribution' | 'yachts' | 'destinations' | 'bookings' | 'customers' | 'leads' | 'calendar' | 'work-calendar' | 'expenses' | 'maintenance' | 'open-trips' | 'users' | 'roles' | 'payments' | 'agents' | 'vouchers' | 'activity-log' | 'banks' | 'settings' | 'document-version-control' | 'chat-inbox' | 'chat-email' | 'chat-whatsapp-distribution' | 'chat-whatsapp-templates' | 'chat-whatsapp-profile' | 'chat-response-time' | 'chat-notification-health' | 'sales-pipeline' | 'freshsales-archive' | 'purchasing-overview' | 'purchasing-requests' | 'purchasing-orders' | 'purchasing-services' | 'purchasing-stock' | 'purchasing-transfers' | 'purchasing-items' | 'purchasing-item-types' | 'purchasing-locations' | 'purchasing-stock-counts' | 'purchasing-initial-stock-opname' | 'purchasing-exceptions' | 'purchasing-reports' | 'purchasing-suppliers' | 'purchasing-withdrawals' | 'purchasing-usage-stats' | 'purchasing-trip-usage' | 'hr-overview' | 'hr-employees' | 'hr-leave-requests' | 'hr-business-trips' | 'hr-candidates' | 'hr-onboarding' | 'hr-recruitment' | 'hr-entities-assignments' | 'hr-compensation' | 'hr-performance-reviews' | 'hr-payroll' | 'hr-attendance' | 'hr-national-holidays' | 'hr-overtime' | 'hr-loans' | 'hr-boat-documents' | 'my-drive' | 'hr-separation' | 'finance-po-payments' | 'finance-po-reimbursements' | 'finance-delivery-fee-payments' | 'finance-delivery-fee-reimbursements' | 'finance-business-trip-reimbursements' | 'finance-agent-clawback' | 'finance-flywire' | 'agent-leads' | 'trip-sheet' | 'marketing-campaign-hub' | 'marketing-campaigns' | 'marketing-templates' | 'marketing-fonts' | 'marketing-dashboard' | 'marketing-calendar' | 'marketing-automations' | 'marketing-workflows' | 'marketing-audiences' | 'marketing-subscribers' | 'marketing-lead-magnet' | 'marketing-comments' | 'marketing-lead-magnet-template' | 'marketing-subscriber-template' | 'marketing-content-studio' | 'marketing-publishing' | 'marketing-landing-pages' | 'marketing-assets' | 'marketing-performance' | 'marketing-reports' | 'marketing-sheet-sync-log' | 'marketing-meta-capi-log' | 'marketing-meta-ads' | 'marketing-google-ads' | 'marketing-settings' | 'pos-categories' | 'pos-menu' | 'pos-recipes' | 'pos-packages' | 'pos-discounts' | 'pos-billing' | 'inventory-items' | 'inventory-rooms' | 'inventory-opname'

export type NavItem = {
  id: View
  label: string
  icon: React.ElementType
  roles: string[]
  group: string
  feature?: string  // tenant feature flag required to show this item
  subGroup?: string // optional sub-heading within a group's sidebar section (e.g. Marketing → "Create & Publish")
}

export const NAV_GROUPS = [
  { key: 'main',       label: 'Main' },
  { key: 'chat',       label: 'Conversation', icon: MessageCircle },
  { key: 'operations', label: 'Operations', icon: Ship },
  { key: 'finance',    label: 'Finance', icon: Wallet },
  { key: 'statistics', label: 'Statistics', icon: TrendingUp },
  { key: 'marketing',  label: 'Marketing', icon: Send },
  { key: 'management', label: 'Management', icon: Shield },
  { key: 'purchasing', label: 'Purchasing', icon: ShoppingCart },
  { key: 'inventory',  label: 'Inventory', icon: Archive },
  { key: 'pos',        label: 'Point of Sale', icon: Receipt },
  { key: 'hr',         label: 'People & HR', icon: IdCard },
]

export const MARKETING_SUB_GROUPS = [
  { key: 'create-publish', label: 'Create & Publish' },
  { key: 'measure',        label: 'Measure' },
]

export const navigationItems: NavItem[] = [
  { id: 'calendar',      label: 'Trip Calendar',  icon: Calendar,   roles: ['ADMIN', 'SALES', 'FINANCE', 'MARKETING', 'HR', 'PURCHASING', 'CREW', 'BOAT_CAPTAIN', 'CRUISE_DIRECTOR'], group: 'main' },
  // Office working days + HR's National Holidays + team birthdays. Company-wide info, so it's
  // always on for every role (ALWAYS_ON_EVERY_ROLE in role-permissions.ts).
  { id: 'work-calendar', label: 'Work Calendar',  icon: CalendarCheck, roles: ['SUPER_ADMIN', 'ADMIN', 'SALES', 'FINANCE', 'MARKETING', 'PURCHASING', 'WAREHOUSE', 'HR', 'SALES_MARKETING', 'MARKETING_DIRECTOR', 'FINANCE_DIRECTOR', 'CREW', 'BOAT_CAPTAIN', 'CRUISE_DIRECTOR'], group: 'main' },
  { id: 'my-works',      label: 'My Works',      icon: ListTodo,     roles: ['SUPER_ADMIN', 'ADMIN', 'SALES', 'FINANCE', 'MARKETING', 'PURCHASING', 'WAREHOUSE', 'HR', 'SALES_MARKETING', 'MARKETING_DIRECTOR', 'FINANCE_DIRECTOR', 'CREW', 'BOAT_CAPTAIN', 'CRUISE_DIRECTOR'], group: 'main' },
  // Google-Drive-style file store: every account has its own drive behind its own drive password
  // and can share with other users (src/lib/hr-drive-server.ts). Was "HR Drive" (HR only) until
  // 23 Dec 2026. Always on for every role (ALWAYS_ON_EVERY_ROLE in role-permissions.ts).
  { id: 'my-drive',      label: 'Drive',         icon: HardDrive,    roles: ['SUPER_ADMIN', 'ADMIN', 'SALES', 'FINANCE', 'MARKETING', 'PURCHASING', 'WAREHOUSE', 'HR', 'SALES_MARKETING', 'MARKETING_DIRECTOR', 'FINANCE_DIRECTOR', 'CREW', 'BOAT_CAPTAIN', 'CRUISE_DIRECTOR'], group: 'main' },
  { id: 'my-approvals',  label: 'My Approvals',  icon: CheckCircle2, roles: ['SUPER_ADMIN', 'ADMIN', 'SALES', 'FINANCE', 'MARKETING', 'HR', 'PURCHASING', 'WAREHOUSE', 'BOAT_CAPTAIN', 'CRUISE_DIRECTOR'], group: 'main' },
  { id: 'my-leave-requests', label: 'Leave Request', icon: CalendarDays, roles: ['SUPER_ADMIN', 'ADMIN', 'SALES', 'FINANCE', 'MARKETING', 'PURCHASING', 'WAREHOUSE', 'HR', 'SALES_MARKETING', 'FINANCE_DIRECTOR', 'CREW', 'BOAT_CAPTAIN', 'CRUISE_DIRECTOR'], group: 'main' },
  { id: 'my-business-trips', label: 'Business Trip', icon: Plane, roles: ['SUPER_ADMIN', 'ADMIN', 'SALES', 'FINANCE', 'MARKETING', 'PURCHASING', 'WAREHOUSE', 'HR', 'SALES_MARKETING', 'FINANCE_DIRECTOR', 'CREW', 'BOAT_CAPTAIN', 'CRUISE_DIRECTOR'], group: 'main' },
  // Cruise Director asks Sales to bill an extra for a trip on their yacht (src/components/service-invoices/MyServiceRequests.tsx).
  { id: 'my-service-requests', label: 'Service Request', icon: ConciergeBell, roles: ['CRUISE_DIRECTOR'], group: 'main' },
  // Self-service: any employee asks Purchasing to buy something; their manager approves first
  // (My Approvals). Always on for every role (ALWAYS_ON_EVERY_ROLE in role-permissions.ts).
  { id: 'my-purchase-requests', label: 'Purchase Request', icon: ShoppingCart, roles: ['SUPER_ADMIN', 'ADMIN', 'SALES', 'FINANCE', 'MARKETING', 'PURCHASING', 'WAREHOUSE', 'HR', 'SALES_MARKETING', 'MARKETING_DIRECTOR', 'FINANCE_DIRECTOR', 'CREW', 'BOAT_CAPTAIN', 'CRUISE_DIRECTOR'], group: 'main', feature: 'purchasing' },
  // Identity-gated rather than role-gated: always on for every role (see ALWAYS_ON_EVERY_ROLE
  // in role-permissions.ts), and the sidebar only shows it to employees with direct reports.
  { id: 'my-recruitment', label: 'Recruitment Request', icon: UserSearch, roles: ['SUPER_ADMIN', 'ADMIN', 'SALES', 'FINANCE', 'MARKETING', 'PURCHASING', 'WAREHOUSE', 'HR', 'SALES_MARKETING', 'MARKETING_DIRECTOR', 'FINANCE_DIRECTOR', 'CREW', 'BOAT_CAPTAIN', 'CRUISE_DIRECTOR'], group: 'main' },
  // Self-service loan / cash bon request for the logged-in user's own Employee record —
  // always on for every role (ALWAYS_ON_EVERY_ROLE in role-permissions.ts). HR/Finance
  // review it in 'hr-loans' below.
  { id: 'my-loans', label: 'Loan Request', icon: HandCoins, roles: ['SUPER_ADMIN', 'ADMIN', 'SALES', 'FINANCE', 'MARKETING', 'PURCHASING', 'WAREHOUSE', 'HR', 'SALES_MARKETING', 'MARKETING_DIRECTOR', 'FINANCE_DIRECTOR', 'CREW', 'BOAT_CAPTAIN', 'CRUISE_DIRECTOR'], group: 'main' },
  { id: 'chat-inbox',    label: 'Chat',           icon: MessageCircle, roles: ['ADMIN', 'SALES'],                      group: 'chat' },
  { id: 'chat-email',    label: 'Email',          icon: Mail,          roles: ['ADMIN', 'SALES'],                      group: 'chat' },
  { id: 'chat-whatsapp-distribution', label: 'Leads Distribution', icon: Shuffle, roles: ['ADMIN'], group: 'chat' },
  { id: 'chat-whatsapp-templates', label: 'WhatsApp Templates', icon: FileText, roles: ['ADMIN'], group: 'chat' },
  { id: 'chat-whatsapp-profile', label: 'WhatsApp Profile', icon: Store, roles: ['ADMIN'], group: 'chat' },
  // Per-rep reply speed report — admins/owners only (sales don't see the "waiting Xm" badges either).
  { id: 'chat-response-time', label: 'Response Time', icon: Timer, roles: ['ADMIN'], group: 'chat' },
  // Whose phone actually receives push notifications (delivery receipts) — admins/owners only.
  { id: 'chat-notification-health', label: 'Notification Health', icon: BellRing, roles: ['ADMIN'], group: 'chat' },
  { id: 'bookings',      label: 'Bookings',        icon: Calendar,   roles: ['ADMIN', 'SALES'],                         group: 'operations' },
  // Additional Services invoices (SRV-…), billed separately from the charter invoice. Sales create, Finance confirms.
  { id: 'service-invoices', label: 'Invoices',         icon: Receipt, roles: ['ADMIN', 'SALES'],                       group: 'operations' },
  // Keep roles in sync with OPEN_TRIP_EDITOR_ROLES (src/lib/open-trip-access.ts) — the API gate.
  { id: 'open-trips',    label: 'Open Trips',      icon: Ship,       roles: ['ADMIN', 'SALES', 'MARKETING'],            group: 'operations' },
  // Leads + Guests + Subscribers + Lead Magnet in one menu (Roy, 18 Dec 2026) — the old views ('leads',
  // 'customers', 'marketing-subscribers', 'marketing-lead-magnet', 'marketing-comments') still exist as views inside Contacts
  // (src/components/contacts/ContactsPage.tsx); src/app/page.tsx routes them here. Not sidebar items.
  { id: 'contacts',      label: 'Contacts',        icon: Users,      roles: ['ADMIN', 'SALES', 'MARKETING'],            group: 'operations' },
  { id: 'sales-pipeline', label: 'Deals',           icon: Kanban,     roles: ['ADMIN', 'SALES'],                         group: 'operations' },
  { id: 'freshsales-archive', label: 'Freshsales Archive', icon: Archive, roles: ['ADMIN', 'SUPER_ADMIN'],                          group: 'operations' },
  { id: 'yachts',        label: 'Yachts',          icon: Anchor,     roles: ['ADMIN'],                                  group: 'operations' },
  { id: 'destinations',  label: 'Destinations',    icon: Compass,    roles: ['ADMIN'],                                  group: 'operations' },
  { id: 'payments',      label: 'Payments',        icon: CreditCard, roles: ['ADMIN', 'FINANCE'],                       group: 'finance'    },
  { id: 'trip-sheet',    label: 'Trip Sheet',      icon: Ship,       roles: ['ADMIN', 'FINANCE', 'PURCHASING', 'HR'],   group: 'operations' },
  { id: 'finance-flywire', label: 'Flywire Links',  icon: Link2,      roles: ['ADMIN', 'FINANCE'],                       group: 'finance'    },
  { id: 'banks',         label: 'Bank Accounts',   icon: Building2,  roles: ['ADMIN', 'FINANCE'],                       group: 'finance'    },
  { id: 'finance-po-payments', label: 'PO Payments', icon: Wallet,   roles: ['ADMIN', 'FINANCE'],                       group: 'finance', feature: 'purchasing' },
  { id: 'finance-po-reimbursements', label: 'Reimbursements', icon: Banknote, roles: ['ADMIN', 'FINANCE'],              group: 'finance', feature: 'purchasing' },
  { id: 'finance-delivery-fee-payments', label: 'Delivery Fee Payments', icon: Wallet,   roles: ['ADMIN', 'FINANCE'],   group: 'finance', feature: 'purchasing' },
  { id: 'finance-delivery-fee-reimbursements', label: 'Delivery Fee Reimbursements', icon: Banknote, roles: ['ADMIN', 'FINANCE'], group: 'finance', feature: 'purchasing' },
  { id: 'finance-business-trip-reimbursements', label: 'Business Trip Claims', icon: Banknote, roles: ['ADMIN', 'FINANCE'], group: 'finance' },
  { id: 'finance-agent-clawback', label: 'Agent Clawback', icon: Banknote, roles: ['ADMIN', 'FINANCE'], group: 'finance' },
  { id: 'statistics',    label: 'Overview',        icon: TrendingUp, roles: ['ADMIN'],                                  group: 'statistics' },
  { id: 'finance-stats', label: 'Finance Stats',   icon: TrendingUp, roles: ['ADMIN', 'FINANCE'],                       group: 'statistics' },
  { id: 'sales-stats',   label: 'Sales Stats',     icon: TrendingUp, roles: ['ADMIN', 'SALES'],                         group: 'statistics' },
  { id: 'leads-stats',   label: 'Leads Stats',     icon: TrendingUp, roles: ['ADMIN', 'MARKETING'],                     group: 'statistics' },
  { id: 'won-attribution', label: 'Won Attribution', icon: Trophy,   roles: ['ADMIN', 'SUPER_ADMIN', 'MARKETING'],      group: 'statistics' },
  { id: 'agents',        label: 'Agents',          icon: Briefcase,  roles: ['ADMIN', 'SALES'],                         group: 'operations' },
  { id: 'agent-leads',   label: 'Agent Leads',     icon: Users,      roles: ['ADMIN', 'SALES_MARKETING'],               group: 'operations' }, // hidden from plain Sales
  { id: 'vouchers',      label: 'Vouchers',        icon: Tag,        roles: ['ADMIN'],                                  group: 'marketing'  },
  { id: 'marketing-dashboard',      label: 'Command Center',   icon: LayoutDashboard, roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing' },
  { id: 'marketing-campaign-hub',   label: 'Campaigns',        icon: Target,          roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing' },
  { id: 'marketing-campaigns',      label: 'Email Campaigns',  icon: Send,            roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing' },
  { id: 'marketing-calendar',       label: 'Content Calendar', icon: Calendar,        roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing' },
  { id: 'marketing-automations',    label: 'Automations',      icon: Zap,             roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing' },
  { id: 'marketing-audiences',      label: 'Audiences',        icon: Users,           roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing' },
  { id: 'marketing-content-studio', label: 'Content Studio',   icon: PenSquare,       roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing', subGroup: 'create-publish' },
  { id: 'marketing-templates',      label: 'Email Templates',  icon: LayoutTemplate,  roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing', subGroup: 'create-publish' },
  { id: 'marketing-lead-magnet-template', label: 'Lead Magnet Template', icon: FileCog, roles: ['ADMIN', 'MARKETING'], group: 'marketing', feature: 'marketing', subGroup: 'create-publish' },
  { id: 'marketing-subscriber-template', label: 'Subscriber Template', icon: MailPlus, roles: ['ADMIN', 'MARKETING'], group: 'marketing', feature: 'marketing', subGroup: 'create-publish' },
  { id: 'marketing-fonts',          label: 'Email Fonts',      icon: CaseSensitive,   roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing', subGroup: 'create-publish' },
  { id: 'marketing-publishing',     label: 'Publishing Center', icon: Send,           roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing', subGroup: 'create-publish' },
  { id: 'marketing-landing-pages',  label: 'Landing Pages',    icon: Globe,           roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing', subGroup: 'create-publish' },
  { id: 'marketing-assets',         label: 'Media Kit',        icon: Image,           roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing', subGroup: 'create-publish' },
  { id: 'marketing-performance',    label: 'Performance',      icon: LineChart,       roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing', subGroup: 'measure' },
  { id: 'marketing-reports',        label: 'Reports',          icon: Layers,          roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing', subGroup: 'measure' },
  { id: 'marketing-meta-ads',       label: 'Meta Ads',         icon: Film,            roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing', subGroup: 'measure' },
  { id: 'marketing-google-ads',     label: 'Google Ads',       icon: Target,          roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing', subGroup: 'measure' },
  { id: 'marketing-sheet-sync-log', label: 'Sheet Sync Log',   icon: History,         roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing', subGroup: 'measure' },
  { id: 'marketing-meta-capi-log',  label: 'Meta CAPI Log',    icon: History,         roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing', subGroup: 'measure' },
  { id: 'marketing-settings',       label: 'Settings',         icon: Settings,        roles: ['ADMIN', 'MARKETING'],    group: 'marketing', feature: 'marketing' },
  { id: 'users',         label: 'Team',            icon: UserCog,    roles: ['ADMIN'],                                  group: 'management' },
  { id: 'roles',         label: 'Roles & Permissions', icon: KeyRound, roles: ['ADMIN', 'SUPER_ADMIN'],                 group: 'management' },
  { id: 'activity-log',  label: 'Activity Log',    icon: Shield,     roles: ['ADMIN'],                                  group: 'management' },
  { id: 'document-version-control', label: 'Document Version Control', icon: History, roles: ['ADMIN', 'SUPER_ADMIN'], group: 'management' },
  { id: 'settings',      label: 'Settings',        icon: Settings,   roles: ['ADMIN', 'SUPER_ADMIN'],                   group: 'management' },
  { id: 'purchasing-overview',   label: 'Dashboard',        icon: ShoppingCart,   roles: ['ADMIN', 'PURCHASING'], group: 'purchasing', feature: 'purchasing' },
  { id: 'purchasing-requests',  label: 'Purchase Requests', icon: ClipboardList,  roles: ['ADMIN', 'PURCHASING', 'WAREHOUSE', 'CREW', 'BOAT_CAPTAIN', 'CRUISE_DIRECTOR'],               group: 'purchasing', feature: 'purchasing' },
  { id: 'purchasing-orders',    label: 'Purchase Orders',   icon: FileText,       roles: ['ADMIN', 'PURCHASING', 'WAREHOUSE', 'BOAT_CAPTAIN', 'CRUISE_DIRECTOR'], group: 'purchasing', feature: 'purchasing' },
  { id: 'purchasing-services',  label: 'Services',          icon: Briefcase,      roles: ['ADMIN', 'PURCHASING'], group: 'purchasing', feature: 'purchasing' },
  { id: 'purchasing-stock',     label: 'Item by Location', icon: Boxes,          roles: ['ADMIN', 'PURCHASING', 'WAREHOUSE', 'CREW'], group: 'purchasing', feature: 'purchasing' },
  { id: 'purchasing-transfers', label: 'Transfers',          icon: ArrowRightLeft, roles: ['ADMIN', 'PURCHASING', 'WAREHOUSE', 'CRUISE_DIRECTOR', 'BOAT_CAPTAIN', 'CREW'], group: 'purchasing', feature: 'purchasing' },
  { id: 'purchasing-items',        label: 'Items & Pricing',  icon: Package,     roles: ['ADMIN', 'PURCHASING'], group: 'purchasing', feature: 'purchasing' },
  { id: 'purchasing-item-types',   label: 'Item Categories',       icon: Tag,         roles: ['ADMIN'], group: 'purchasing', feature: 'purchasing' },
  { id: 'purchasing-locations',    label: 'Locations',        icon: MapPin,      roles: ['ADMIN', 'PURCHASING'], group: 'purchasing', feature: 'purchasing' },
  { id: 'purchasing-stock-counts', label: 'Stock Counts',     icon: Shield,      roles: ['ADMIN', 'PURCHASING', 'WAREHOUSE', 'CREW'], group: 'purchasing', feature: 'purchasing' },
  // Temporary onboarding-only menu — see memory project-initial-stock-opname-temporary.
  // No approval step. WAREHOUSE added 2026-09-30 at Roy's request; CREW (own yacht only) 2026-11-25; PURCHASING still excluded.
  { id: 'purchasing-initial-stock-opname', label: 'Stock Opname Awal', icon: PackagePlus, roles: ['ADMIN', 'SUPER_ADMIN', 'FINANCE_DIRECTOR', 'WAREHOUSE', 'CREW'], group: 'purchasing', feature: 'purchasing' },
  { id: 'purchasing-suppliers',     label: 'Suppliers',        icon: Building2,   roles: ['ADMIN', 'PURCHASING'], group: 'purchasing', feature: 'purchasing' },
  { id: 'purchasing-exceptions',   label: 'Exceptions',        icon: Bell,        roles: ['ADMIN', 'PURCHASING'], group: 'purchasing', feature: 'purchasing' },
  { id: 'purchasing-withdrawals',  label: 'Withdrawal Report', icon: TrendingDown, roles: ['ADMIN', 'PURCHASING'], group: 'purchasing', feature: 'purchasing' },
  { id: 'purchasing-usage-stats',  label: 'Usage Stats',       icon: LineChart,   roles: ['ADMIN', 'PURCHASING'], group: 'purchasing', feature: 'purchasing' },
  { id: 'purchasing-trip-usage',   label: 'Trip Usage',        icon: Ship,        roles: ['ADMIN', 'PURCHASING', 'WAREHOUSE', 'FINANCE'], group: 'purchasing', feature: 'purchasing' },
  { id: 'purchasing-reports',      label: 'Reports',           icon: TrendingUp,  roles: ['ADMIN', 'PURCHASING'], group: 'purchasing', feature: 'purchasing' },
  { id: 'inventory-items',  label: 'Items',              icon: Package, roles: ['ADMIN', 'PURCHASING', 'WAREHOUSE', 'CREW'], group: 'inventory', feature: 'purchasing' },
  { id: 'inventory-rooms',  label: 'Rooms & Categories', icon: DoorOpen, roles: ['ADMIN', 'PURCHASING', 'WAREHOUSE', 'CREW'], group: 'inventory', feature: 'purchasing' },
  { id: 'inventory-opname', label: 'Stock Opname',       icon: Star,    roles: ['ADMIN', 'PURCHASING', 'WAREHOUSE', 'BOAT_CAPTAIN', 'CRUISE_DIRECTOR', 'CREW'], group: 'inventory', feature: 'purchasing' },
  { id: 'pos-categories', label: 'Categories',      icon: Tag,         roles: ['ADMIN', 'SUPER_ADMIN'], group: 'pos', feature: 'pos' },
  { id: 'pos-recipes',    label: 'Menu',            icon: Martini,     roles: ['ADMIN', 'SUPER_ADMIN'], group: 'pos', feature: 'pos' },
  { id: 'pos-menu',       label: 'Products & Pricing', icon: Receipt,  roles: ['ADMIN', 'SUPER_ADMIN'], group: 'pos', feature: 'pos' },
  { id: 'pos-packages',   label: 'Packages',        icon: PackagePlus, roles: ['ADMIN', 'SUPER_ADMIN'], group: 'pos', feature: 'pos' },
  { id: 'pos-discounts',  label: 'Discounts',       icon: Percent,     roles: ['ADMIN', 'SUPER_ADMIN'], group: 'pos', feature: 'pos' },
  { id: 'pos-billing',    label: 'Billing History', icon: ClipboardList, roles: ['ADMIN', 'SUPER_ADMIN'], group: 'pos', feature: 'pos' },
  // People & HR is OWNER-only among admins (salaries, personal documents) — plain ADMIN does not
  // see these; see hrAccessRole / effectiveModulesFromOverride.
  { id: 'hr-overview',   label: 'Overview',       icon: LayoutDashboard, roles: ['OWNER', 'HR'],        group: 'hr'         },
  { id: 'hr-employees',  label: 'Employees',      icon: IdCard,     roles: ['OWNER', 'HR'],             group: 'hr'         },
  { id: 'hr-leave-requests', label: 'Leave Requests', icon: Calendar, roles: ['OWNER', 'HR'],           group: 'hr'         },
  { id: 'hr-business-trips', label: 'Business Trips', icon: Plane, roles: ['OWNER', 'HR'],              group: 'hr'         },
  { id: 'hr-recruitment', label: 'Recruitment',   icon: BriefcaseBusiness, roles: ['OWNER', 'HR'],      group: 'hr'         },
  { id: 'hr-candidates', label: 'Candidates',     icon: UserPlus,   roles: ['OWNER', 'HR'],             group: 'hr'         },
  { id: 'hr-onboarding', label: 'Onboarding',     icon: ClipboardCheck, roles: ['OWNER', 'HR'],         group: 'hr'         },
  { id: 'hr-entities-assignments', label: 'Entities & Assignments', icon: Building2, roles: ['OWNER', 'HR'], group: 'hr'   },
  { id: 'hr-compensation', label: 'Roles',         icon: Briefcase, roles: ['OWNER', 'HR'],      group: 'hr'         },
  { id: 'hr-performance-reviews', label: 'Performance Reviews', icon: Star, roles: ['OWNER', 'HR'],     group: 'hr'         },
  { id: 'hr-payroll',    label: 'Payroll', icon: Banknote, roles: ['OWNER', 'HR', 'FINANCE'],           group: 'hr'         },
  { id: 'hr-attendance', label: 'Attendance Recap', icon: CalendarCheck, roles: ['OWNER', 'HR'],        group: 'hr'         },
  { id: 'hr-national-holidays', label: 'National Holidays', icon: CalendarOff, roles: ['OWNER', 'HR'], group: 'hr'         },
  // Phase 1: HR-only while the weekend/holiday-only rule and approval flow get tried out
  // internally — see src/app/api/hr/overtime/mine/route.ts. Once confirmed, "My Overtime"
  // moves to the 'main' group with the same broad roles list as my-business-trips above,
  // so every user can self-file — the HR queue below stays as-is either way.
  { id: 'my-overtime', label: 'My Overtime', icon: Clock, roles: ['ADMIN', 'SUPER_ADMIN', 'HR'],                      group: 'hr'         },
  { id: 'hr-overtime', label: 'Overtime',    icon: Clock, roles: ['OWNER', 'HR'],                      group: 'hr'         },
  { id: 'hr-loans', label: 'Employee Loans & Cash Bon', icon: HandCoins, roles: ['OWNER', 'HR', 'FINANCE'], group: 'hr'    },
  { id: 'hr-boat-documents', label: 'Boat Documents', icon: Anchor, roles: ['OWNER', 'HR'],                 group: 'hr'    },
  { id: 'hr-separation', label: 'Separation', icon: UserX, roles: ['OWNER', 'HR'],                          group: 'hr'    },
]
