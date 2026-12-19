import { CONTACT_TAG_CLASS, CONTACT_TAG_LABEL, type ContactTag } from '@/lib/contact-tags'

/** What a person is across the ERP — the Contacts list's tags (several at once), on the list and the profile. */
export function ContactTagPills({ tags, extra, size = 'sm' }: {
  tags: ContactTag[]
  /** Text appended to a tag's label, e.g. { GUEST: '3 trips' } */
  extra?: Partial<Record<ContactTag, string>>
  size?: 'sm' | 'md'
}) {
  return (
    <>
      {tags.map(t => (
        <span key={t} className={`inline-flex items-center rounded-full font-medium whitespace-nowrap ${size === 'md' ? 'px-2.5 py-0.5 text-xs' : 'px-2 py-0.5 text-[11px]'} ${CONTACT_TAG_CLASS[t]}`}>
          {CONTACT_TAG_LABEL[t]}{extra?.[t] ? ` · ${extra[t]}` : ''}
        </span>
      ))}
    </>
  )
}
