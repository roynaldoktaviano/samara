'use client'

import { useState } from 'react'
import { Workflow, Zap } from 'lucide-react'
import AutomationsPage from './AutomationsPage'
import WorkflowsPage from '@/components/marketing/workflows/WorkflowsPage'

// Marketing › Automations — one menu for both engines: the visual Workflows builder and the
// older trip/birthday Guest Journeys. Each tab keeps its own page; this only switches between them.
export type AutomationsTab = 'workflows' | 'journeys'

export default function AutomationsHub({ initialTab = 'workflows' }: { initialTab?: AutomationsTab }) {
  const [tab, setTab] = useState<AutomationsTab>(initialTab)
  const tabs = (
    <div role="tablist" aria-label="Automation type" className="inline-flex rounded-lg border bg-muted/40 p-1">
      {([['workflows', 'Workflows', Workflow], ['journeys', 'Guest Journeys', Zap]] as const).map(([id, label, Icon]) => (
        <button
          key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
          className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 ${tab === id ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
        >
          <Icon className="h-4 w-4" />{label}
        </button>
      ))}
    </div>
  )
  return tab === 'workflows' ? <WorkflowsPage tabs={tabs} /> : <AutomationsPage tabs={tabs} />
}
