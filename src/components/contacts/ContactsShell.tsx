'use client'

import type { ReactNode } from 'react'
import type { View } from '@/lib/nav-items'

/**
 * Contacts menu (Roy, 18 Dec 2026): Leads, Guests, Subscribers and Lead Magnet merged into one menu.
 * "All contacts" is the merged list (AllContacts.tsx); the old screens stay as views of it so no tool
 * is lost. Each tab is still its own app view (src/app/page.tsx), so Back / deep links keep working.
 */
export const CONTACTS_VIEWS = ['contacts', 'leads', 'customers', 'marketing-subscribers', 'marketing-lead-magnet', 'marketing-comments'] as const satisfies readonly View[]
export type ContactsView = (typeof CONTACTS_VIEWS)[number]
export const isContactsView = (v: View): v is ContactsView => (CONTACTS_VIEWS as readonly View[]).includes(v)

const LABEL: Record<ContactsView, string> = {
  contacts: 'All contacts',
  leads: 'Leads',
  customers: 'Guests',
  'marketing-subscribers': 'Subscribers',
  'marketing-lead-magnet': 'Lead Magnet',
  'marketing-comments': 'Comments',
}

export default function ContactsShell({ view, views, onView, children }: {
  view: ContactsView
  /** Tabs this user may open, in order. */
  views: ContactsView[]
  onView: (v: ContactsView) => void
  children: ReactNode
}) {
  return (
    <div className="space-y-5">
      {views.length > 1 && (
        <div role="tablist" aria-label="Contacts views" className="flex gap-1 overflow-x-auto border-b -mx-1 px-1">
          {views.map(v => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={v === view}
              onClick={() => v !== view && onView(v)}
              className={`shrink-0 px-3 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
                v === view ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              {LABEL[v]}
            </button>
          ))}
        </div>
      )}
      {children}
    </div>
  )
}
