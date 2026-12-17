'use client'

import { UserRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import LeadConversations, { type OpenConversation } from '@/components/leads/LeadConversations'

// Marketing › Meta Ads › Enquiries, click a row: that guest's conversations (read-only) without leaving
// the campaign. Replying happens in Chat / Email, for those who can open it.

/** Where the Enquiries list can send the user — each only when their role has that menu. */
export interface EnquiryLinks {
  onOpenConversation?: OpenConversation
  onOpenLead?: (leadId: string) => void
  onOpenLeadMagnet?: (sendId: string) => void
}

export interface EnquiryLead { leadId: string; name: string | null; via: string }

export default function EnquiryChatDialog({ enquiry, onClose, onOpenConversation, onOpenLead }: {
  enquiry: EnquiryLead | null
  onClose: () => void
} & Pick<EnquiryLinks, 'onOpenConversation' | 'onOpenLead'>) {
  return (
    <Dialog open={!!enquiry} onOpenChange={v => { if (!v) onClose() }}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-words">{enquiry?.name ?? 'Enquiry'}</DialogTitle>
          <DialogDescription>{enquiry?.via}</DialogDescription>
        </DialogHeader>
        {enquiry && <LeadConversations leadId={enquiry.leadId} onOpen={onOpenConversation} />}
        {enquiry && onOpenLead && (
          <div className="flex justify-end">
            <Button size="sm" variant="outline" onClick={() => onOpenLead(enquiry.leadId)}><UserRound className="h-3.5 w-3.5" /> Open lead</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
