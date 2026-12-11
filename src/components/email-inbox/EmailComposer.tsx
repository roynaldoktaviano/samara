'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import { useEditor, useEditorState, EditorContent, Extension, type Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { TextStyle, Color, FontSize, FontFamily, BackgroundColor } from '@tiptap/extension-text-style'
import { Placeholder } from '@tiptap/extensions'
import { BulletList, OrderedList } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import { Image } from '@tiptap/extension-image'
import { TextAlign } from '@tiptap/extension-text-align'
import {
  Bold, Italic, Underline, Strikethrough, List, ListOrdered, Quote, Link2, Link2Off,
  RemoveFormatting, Undo2, Redo2, PenLine, Paintbrush, IndentDecrease, IndentIncrease, Minus,
  Grid3x3, CodeXml, Baseline, Image as ImageIcon, AlignLeft, AlignCenter, AlignRight, AlignJustify,
  Pilcrow, ChevronDown, Loader2, Upload, ExternalLink, Pencil,
} from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { usePrompt } from '@/components/ui/confirm-dialog'
import EmailSignatureDialog from '@/components/profile/EmailSignatureDialog'
import { renderEmailSignatureHtml, normalizeEmailSignature, type EmailSignature } from '@/lib/email-signature'
import { uploadToR2 } from '@/lib/r2-client'

// Rich-text body for Chat › Email (reply panel + Leads "Follow up by Email"). The HTML it
// produces is re-sanitized on the server (src/lib/email-html.ts) before it's stored/sent, so
// keep the toolbar in step with what that allows.

export interface ComposerValue { html: string; text: string; isEmpty: boolean }

// The email wrapper (src/lib/email-inbox.ts) renders the body in Arial 14px — those are the defaults.
const FONT_FAMILIES = [
  { label: 'Arial', value: '' },
  { label: 'Helvetica', value: 'Helvetica, Arial, sans-serif' },
  { label: 'Verdana', value: 'Verdana, Geneva, sans-serif' },
  { label: 'Tahoma', value: 'Tahoma, Geneva, sans-serif' },
  { label: 'Trebuchet MS', value: '"Trebuchet MS", Helvetica, sans-serif' },
  { label: 'Georgia', value: 'Georgia, serif' },
  { label: 'Times New Roman', value: '"Times New Roman", Times, serif' },
  { label: 'Courier New', value: '"Courier New", Courier, monospace' },
]
const DEFAULT_FONT_SIZE = '14'
const FONT_SIZES = ['8', '9', '10', '11', '12', '14', '16', '18', '20', '24', '28', '32', '36']
const LINE_HEIGHTS = ['1', '1.15', '1.5', '2', '2.5', '3']
const PALETTE = [
  '#000000', '#424242', '#636363', '#9c9c94', '#cec6ce', '#efefef', '#f7f7f7', '#ffffff',
  '#ff0000', '#ff9c00', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#9c00ff', '#ff00ff',
  '#f7c6ce', '#ffe7ce', '#ffefc6', '#d6efd6', '#cedee7', '#cee7f7', '#d6d6e7', '#e7d6de',
  '#e79c9c', '#ffc69c', '#ffe79c', '#b5d6a5', '#a5c6ce', '#9cc6ef', '#b5a5d6', '#d6a5bd',
  '#e76363', '#f7ad6b', '#ffd663', '#94bd7b', '#73a5ad', '#6bade7', '#8c7bc6', '#c67ba5',
  '#ce0000', '#e79439', '#efc631', '#6ba54a', '#4a7b8c', '#3984c6', '#634aa5', '#a54a7b',
  '#9c0000', '#b56308', '#bd9400', '#397b21', '#104a5a', '#085294', '#311873', '#731842',
  '#2c4f5e', '#b3955c', '#1a73e8', '#188038', '#e37400', '#d93025', '#a142f4', '#5f6368',
]
const INDENT_PX = 40
const MAX_INDENT = 8
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
/** Image types that go inline in the body (what mail clients reliably show); other files stay attachments. */
const INLINE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
const isInlineImage = (f: File) => INLINE_IMAGE_TYPES.includes(f.type)

async function uploadInlineImage(file: File): Promise<string> {
  const safeName = file.name.replace(/[^\w.-]+/g, '_') || 'image'
  const key = `email-inbox/inline/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safeName}`
  const { url } = await uploadToR2('/api/email-inbox/upload', key, file)
  return url
}

/** Uploads dropped/pasted images and puts them in the body at `at` (default: the cursor/selection). */
async function insertImageFiles(editor: Editor, files: File[], at?: number) {
  const ok = files.filter(f => {
    if (f.size <= MAX_IMAGE_BYTES) return true
    toast.error(`${f.name} is over 5MB`)
    return false
  })
  if (!ok.length) return
  const toastId = toast.loading(ok.length > 1 ? `Uploading ${ok.length} images…` : 'Uploading image…')
  const results = await Promise.allSettled(ok.map(uploadInlineImage))
  toast.dismiss(toastId)
  const failed = results.filter(r => r.status === 'rejected').length
  if (failed) toast.error(failed > 1 ? `${failed} images failed to upload` : 'Image upload failed')
  const nodes = results.flatMap((r, i) => r.status === 'fulfilled' ? [{ type: 'image', attrs: { src: r.value, alt: ok[i].name } }] : [])
  if (!nodes.length || editor.isDestroyed) return
  const { from, to } = editor.state.selection
  const target = at === undefined ? { from, to } : Math.min(at, editor.state.doc.content.size)
  editor.chain().focus().insertContentAt(target, nodes).run()
}

/** Matches what sanitizeEmailHtml + the email wrapper render, so the editor is WYSIWYG. */
export const EMAIL_BODY_CLASSES =
  'text-sm leading-relaxed text-[#222] dark:text-foreground [&_p]:m-0 [&_p]:min-h-[1.5em] [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:list-decimal [&_ol]:pl-6 ' +
  '[&_blockquote]:ml-2 [&_blockquote]:pl-3 [&_blockquote]:border-l-[3px] [&_blockquote]:border-[#d0d7de] [&_blockquote]:text-[#555] dark:[&_blockquote]:border-border dark:[&_blockquote]:text-muted-foreground ' +
  '[&_a]:text-[#1a73e8] dark:[&_a]:text-info [&_a]:underline'

/**
 * Editor-only look for headings/rules/images/tables. Sent mail carries these as inline styles
 * (sanitizeEmailHtml), so the thread view doesn't need them — and must not get them, since
 * incoming newsletters use layout tables that would sprout borders.
 */
const EDITOR_EXTRA_CLASSES =
  '[&_h1]:m-0 [&_h1]:text-[24px] [&_h1]:font-bold [&_h1]:leading-tight [&_h2]:m-0 [&_h2]:text-[20px] [&_h2]:font-bold [&_h2]:leading-tight [&_h3]:m-0 [&_h3]:text-[16px] [&_h3]:font-bold [&_h3]:leading-tight ' +
  '[&_hr]:my-3 [&_hr]:border-0 [&_hr]:border-t [&_hr]:border-[#d0d7de] [&_img]:max-w-full [&_img]:h-auto ' +
  '[&_table]:border-collapse [&_table]:my-1 [&_td]:border [&_td]:border-[#d0d7de] [&_td]:px-2 [&_td]:py-1 [&_td]:align-top [&_th]:border [&_th]:border-[#d0d7de] [&_th]:px-2 [&_th]:py-1 [&_th]:align-top [&_th]:bg-[#f6f8fa] [&_th]:font-bold [&_th]:text-left dark:[&_th]:bg-muted'

// ── Extensions ────────────────────────────────────────────────────────────────

const listStyleAttr = {
  listStyle: {
    default: null as string | null,
    parseHTML: (el: HTMLElement) => el.style.listStyleType || null,
    renderHTML: (a: { listStyle?: string | null }) => (a.listStyle ? { style: `list-style-type:${a.listStyle}` } : {}),
  },
}
const StyledBulletList = BulletList.extend({ addAttributes() { return { ...this.parent?.(), ...listStyleAttr } } })
const StyledOrderedList = OrderedList.extend({ addAttributes() { return { ...this.parent?.(), ...listStyleAttr } } })

/** Paragraph/heading indent (margin-left) and line height — both plain inline styles, so mail clients keep them. */
const BlockFormat = Extension.create({
  name: 'blockFormat',
  addGlobalAttributes() {
    return [{
      types: ['paragraph', 'heading'],
      attributes: {
        indent: {
          default: 0,
          parseHTML: (el: HTMLElement) => Math.min(MAX_INDENT, Math.round((parseInt(el.style.marginLeft, 10) || 0) / INDENT_PX)),
          renderHTML: (a: { indent?: number }) => (a.indent ? { style: `margin-left:${a.indent * INDENT_PX}px` } : {}),
        },
        lineHeight: {
          default: null,
          parseHTML: (el: HTMLElement) => el.style.lineHeight || null,
          renderHTML: (a: { lineHeight?: string | null }) => (a.lineHeight ? { style: `line-height:${a.lineHeight}` } : {}),
        },
      },
    }]
  },
})

function setBlockAttrs(editor: Editor, fn: (attrs: Record<string, unknown>) => Record<string, unknown>) {
  editor.chain().focus().command(({ tr, state }) => {
    const { from, to } = state.selection
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.type.name === 'paragraph' || node.type.name === 'heading') {
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...fn(node.attrs) })
      }
    })
    return true
  }).run()
}

function shiftIndent(editor: Editor, delta: 1 | -1) {
  if (editor.isActive('listItem')) {
    if (delta > 0) editor.chain().focus().sinkListItem('listItem').run()
    else editor.chain().focus().liftListItem('listItem').run()
    return
  }
  setBlockAttrs(editor, a => ({ indent: Math.max(0, Math.min(MAX_INDENT, (Number(a.indent) || 0) + delta)) }))
}

function editorToValue(editor: Editor): ComposerValue {
  return { html: editor.getHTML(), text: editor.getText({ blockSeparator: '\n' }).trim(), isEmpty: editor.isEmpty }
}

/** Line breaks after block tags so the code view is readable; the parser ignores the whitespace. */
function formatSource(html: string) {
  return html.replace(/(<\/(?:p|h[1-6]|li|ul|ol|blockquote|table|thead|tbody|tr)>|<hr\s*\/?>)/g, '$1\n').trim()
}
function sourceToValue(html: string): ComposerValue {
  const text = html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim()
  return { html, text, isEmpty: !text && !/<(img|hr|table)\b/i.test(html) }
}

// ── Composer ──────────────────────────────────────────────────────────────────

export default function EmailComposer({ initialHtml = '', placeholder, onChange, onSubmit, disabled, minHeight = 120, maxHeight = '40vh', resetKey, autoFocus, onAttachFiles }: {
  initialHtml?: string
  placeholder?: string
  onChange: (value: ComposerValue) => void
  /** Cmd/Ctrl+Enter */
  onSubmit?: () => void
  disabled?: boolean
  minHeight?: number
  /** Editor scrolls past this height; null = grows with the content (the page scrolls instead). */
  maxHeight?: string | null
  /** Change this to clear the editor back to initialHtml (e.g. after sending). */
  resetKey?: string | number
  autoFocus?: boolean
  /** Non-image files dropped together with images onto the body go here (the attachment list). */
  onAttachFiles?: (files: File[]) => void
}) {
  const editorRef = useRef<Editor | null>(null)
  const attachRef = useRef(onAttachFiles)
  attachRef.current = onAttachFiles
  // HTML code view (the </> button) — null while editing normally
  const [source, setSource] = useState<string | null>(null)

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] }, code: false, codeBlock: false, bulletList: false, orderedList: false,
        link: { openOnClick: false, autolink: true, defaultProtocol: 'https' },
      }),
      StyledBulletList, StyledOrderedList,
      TextStyle, Color, BackgroundColor, FontSize, FontFamily,
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      BlockFormat,
      TableKit.configure({ table: { resizable: false } }),
      Image.configure({
        allowBase64: false,
        resize: { enabled: true, alwaysPreserveAspectRatio: true, minWidth: 40, minHeight: 40 },
      }),
      Placeholder.configure({ placeholder: placeholder ?? 'Write your message…' }),
    ],
    content: initialHtml,
    autofocus: autoFocus ? 'end' : false,
    editorProps: {
      attributes: {
        class: `email-composer ${EMAIL_BODY_CLASSES} ${EDITOR_EXTRA_CLASSES} [font-family:Arial,Helvetica,sans-serif] [&_.selectedCell]:bg-info/10 px-4 py-3 focus:outline-none`,
        style: `min-height:${minHeight}px`,
      },
      handleKeyDown: (_view, event) => {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { onSubmit?.(); return true }
        return false
      },
      // Images dropped onto the body go inline at the drop point (same as Image › Upload), not into
      // the attachments. Returning true makes ProseMirror preventDefault, which tells the
      // surrounding useFileDrop zone to leave this drop alone.
      handleDrop: (view, event, _slice, moved) => {
        const editor = editorRef.current
        if (moved || !editor) return false
        const files = Array.from(event.dataTransfer?.files ?? [])
        const images = files.filter(isInlineImage)
        if (!images.length) return false
        const others = files.filter(f => !isInlineImage(f))
        if (others.length) {
          if (attachRef.current) attachRef.current(others)
          else toast.error('Only images can be dropped into the message')
        }
        insertImageFiles(editor, images, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos)
        return true
      },
      // Pasted images (screenshots, "Copy image") are uploaded inline too; rich text with images keeps ProseMirror's paste.
      handlePaste: (_view, event) => {
        const editor = editorRef.current
        const images = Array.from(event.clipboardData?.files ?? []).filter(isInlineImage)
        if (!editor || !images.length || event.clipboardData?.getData('text/plain').trim()) return false
        insertImageFiles(editor, images)
        return true
      },
      // Plain click keeps placing the cursor (so link text stays editable); Cmd/Ctrl+click opens it
      handleClick: (_view, _pos, event) => {
        if (!(event.metaKey || event.ctrlKey)) return false
        const a = (event.target as HTMLElement | null)?.closest('a')
        const href = a?.getAttribute('href')
        if (!href) return false
        window.open(href, '_blank', 'noopener,noreferrer')
        return true
      },
    },
    // Report pre-filled content (e.g. Forward) right away, not only after the first keystroke
    onCreate: ({ editor }) => onChange(editorToValue(editor)),
    onUpdate: ({ editor }) => onChange(editorToValue(editor)),
  })

  useEffect(() => {
    if (!editor || resetKey === undefined) return
    setSource(null)
    editor.commands.setContent(initialHtml)
    onChange(editorToValue(editor))
  }, [resetKey, editor])

  useEffect(() => { editor?.setEditable(!disabled) }, [editor, disabled])
  useEffect(() => { editorRef.current = editor }, [editor])

  const scrollRef = useRef<HTMLDivElement>(null)

  function toggleSource() {
    if (!editor) return
    if (source === null) { setSource(formatSource(editor.getHTML())); return }
    editor.commands.setContent(source)
    onChange(editorToValue(editor))
    setSource(null)
    editor.commands.focus('end')
  }

  return (
    <div className="flex flex-col">
      {editor && <Toolbar editor={editor} sticky={maxHeight === null} sourceMode={source !== null} onToggleSource={toggleSource} />}
      {source !== null ? (
        <textarea
          value={source}
          spellCheck={false}
          disabled={disabled}
          aria-label="HTML source"
          onChange={e => { setSource(e.target.value); onChange(sourceToValue(e.target.value)) }}
          onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); onSubmit?.() } }}
          style={{ minHeight, ...(maxHeight ? { maxHeight } : {}) }}
          className="w-full resize-y bg-muted/20 px-4 py-3 font-mono text-xs leading-relaxed focus:outline-none"
        />
      ) : (
        <div ref={scrollRef} style={maxHeight ? { maxHeight, overflowY: 'auto' } : undefined} className="relative [&_.is-editor-empty:first-child::before]:content-[attr(data-placeholder)] [&_.is-editor-empty:first-child::before]:text-muted-foreground [&_.is-editor-empty:first-child::before]:float-left [&_.is-editor-empty:first-child::before]:h-0 [&_.is-editor-empty:first-child::before]:pointer-events-none">
          <EditorContent editor={editor} />
          {editor && <LinkBubble editor={editor} containerRef={scrollRef} />}
        </div>
      )}
    </div>
  )
}

// ── Link bubble ───────────────────────────────────────────────────────────────

/** Shown under a link while the cursor is in it: the URL (opens in a new tab) + Edit / Remove. */
function LinkBubble({ editor, containerRef }: { editor: Editor; containerRef: React.RefObject<HTMLDivElement | null> }) {
  const link = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      if (!e.isEditable || !e.isActive('link')) return null
      return { href: (e.getAttributes('link').href as string | undefined) ?? '', pos: e.state.selection.from }
    },
    equalityFn: (a, b) => a?.href === b?.href && a?.pos === b?.pos,
  })
  const prompt = usePrompt()
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null)

  useEffect(() => {
    const box = containerRef.current
    if (!link || !box) { setCoords(null); return }
    try {
      const c = editor.view.coordsAtPos(link.pos)
      const r = box.getBoundingClientRect()
      const left = Math.max(4, Math.min(c.left - r.left + box.scrollLeft, box.clientWidth - 300))
      setCoords({ top: c.bottom - r.top + box.scrollTop + 4, left })
    } catch { setCoords(null) }
  }, [link, editor, containerRef])

  if (!link || !coords) return null

  async function edit() {
    const url = await prompt({ title: 'Edit link', label: 'Link URL', defaultValue: link!.href || 'https://' })
    if (!url || url === 'https://') return
    editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run()
  }

  return (
    <div
      contentEditable={false}
      onMouseDown={e => { if ((e.target as HTMLElement).closest('button')) e.preventDefault() }}
      style={{ top: coords.top, left: coords.left }}
      className="absolute z-20 flex max-w-[296px] items-center gap-1 rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md"
    >
      <a href={link.href} target="_blank" rel="noopener noreferrer" title={link.href}
        className="flex min-w-0 items-center gap-1 truncate text-info hover:underline">
        <ExternalLink className="h-3 w-3 shrink-0" />
        <span className="truncate">{link.href || '(empty link)'}</span>
      </a>
      <span className="mx-0.5 h-4 w-px shrink-0 bg-border" />
      <button type="button" title="Edit link" onClick={edit} className="shrink-0 rounded p-1 hover:bg-muted"><Pencil className="h-3 w-3" /></button>
      <button type="button" title="Remove link" onClick={() => editor.chain().focus().extendMarkRange('link').unsetLink().run()}
        className="shrink-0 rounded p-1 hover:bg-muted"><Link2Off className="h-3 w-3" /></button>
    </div>
  )
}

// ── Toolbar ───────────────────────────────────────────────────────────────────

type PaintedMark = { type: string; attrs: Record<string, unknown> }
const ALIGNS = [
  { value: 'left', label: 'Align left', icon: AlignLeft },
  { value: 'center', label: 'Align center', icon: AlignCenter },
  { value: 'right', label: 'Align right', icon: AlignRight },
  { value: 'justify', label: 'Justify', icon: AlignJustify },
] as const
const BULLET_STYLES = [{ value: 'disc', label: '● Disc' }, { value: 'circle', label: '○ Circle' }, { value: 'square', label: '■ Square' }]
const NUMBER_STYLES = [
  { value: 'decimal', label: '1. 2. 3.' }, { value: 'lower-alpha', label: 'a. b. c.' }, { value: 'upper-alpha', label: 'A. B. C.' },
  { value: 'lower-roman', label: 'i. ii. iii.' }, { value: 'upper-roman', label: 'I. II. III.' },
]

function Toolbar({ editor, sticky, sourceMode, onToggleSource }: { editor: Editor; sticky?: boolean; sourceMode: boolean; onToggleSource: () => void }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'), italic: e.isActive('italic'), underline: e.isActive('underline'), strike: e.isActive('strike'),
      bullet: e.isActive('bulletList'), ordered: e.isActive('orderedList'), quote: e.isActive('blockquote'), link: e.isActive('link'),
      bulletStyle: (e.getAttributes('bulletList').listStyle as string | null) ?? 'disc',
      orderedStyle: (e.getAttributes('orderedList').listStyle as string | null) ?? 'decimal',
      heading: ([1, 2, 3] as const).find(level => e.isActive('heading', { level })) ?? 0,
      table: e.isActive('table'),
      align: ALIGNS.find(a => e.isActive({ textAlign: a.value }))?.value ?? 'left',
      lineHeight: ((e.getAttributes('paragraph').lineHeight ?? e.getAttributes('heading').lineHeight) as string | null) ?? '',
      fontSize: ((e.getAttributes('textStyle').fontSize as string | undefined) ?? '').replace(/px$/, ''),
      fontFamily: (e.getAttributes('textStyle').fontFamily as string | undefined) ?? '',
      color: (e.getAttributes('textStyle').color as string | undefined) ?? '',
      bgColor: (e.getAttributes('textStyle').backgroundColor as string | undefined) ?? '',
      canUndo: e.can().undo(), canRedo: e.can().redo(),
    }),
  })
  const chain = () => editor.chain().focus()
  const prompt = usePrompt()

  // Format painter: copy the marks at the cursor, apply them to the next selection made with the mouse
  const [painter, setPainter] = useState<PaintedMark[] | null>(null)
  useEffect(() => {
    if (!painter) return
    const dom = editor.view.dom as HTMLElement
    dom.style.cursor = 'copy'
    const onUp = () => setTimeout(() => {
      if (editor.state.selection.empty) return
      let c = editor.chain().focus().unsetAllMarks()
      for (const m of painter) c = c.setMark(m.type, m.attrs)
      c.run()
      setPainter(null)
    }, 0)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPainter(null) }
    dom.addEventListener('mouseup', onUp)
    document.addEventListener('keydown', onKey)
    return () => { dom.style.cursor = ''; dom.removeEventListener('mouseup', onUp); document.removeEventListener('keydown', onKey) }
  }, [painter, editor])

  function togglePainter() {
    if (painter) { setPainter(null); return }
    const { state } = editor
    const marks = state.storedMarks ?? state.selection.$from.marks()
    setPainter(marks.filter(m => m.type.name !== 'link').map(m => ({ type: m.type.name, attrs: { ...m.attrs } })))
  }

  async function toggleLink() {
    if (s.link) { chain().extendMarkRange('link').unsetLink().run(); return }
    const url = await prompt({ title: 'Insert link', label: 'Link URL', defaultValue: 'https://' })
    if (!url || url === 'https://') return
    chain().extendMarkRange('link').setLink({ href: url }).run()
  }

  function setBlockStyle(style: 'p' | 1 | 2 | 3 | 'quote') {
    if (style === 'quote') { chain().toggleBlockquote().run(); return }
    let c = chain()
    if (s.quote) c = c.unsetBlockquote()
    c = style === 'p' ? c.setParagraph() : c.setHeading({ level: style })
    c.run()
  }

  function setListStyle(kind: 'bulletList' | 'orderedList', listStyle: string) {
    const active = kind === 'bulletList' ? s.bullet : s.ordered
    let c = chain()
    if (!active) c = kind === 'bulletList' ? c.toggleBulletList() : c.toggleOrderedList()
    c.updateAttributes(kind, { listStyle }).run()
  }

  const fontSizes = s.fontSize && !FONT_SIZES.includes(s.fontSize) ? [...FONT_SIZES, s.fontSize].sort((a, b) => +a - +b) : FONT_SIZES
  const fontFamilies = s.fontFamily && !FONT_FAMILIES.some(f => f.value === s.fontFamily)
    ? [...FONT_FAMILIES, { label: s.fontFamily.split(',')[0].replace(/["']/g, ''), value: s.fontFamily }] : FONT_FAMILIES
  const AlignIcon = ALIGNS.find(a => a.value === s.align)?.icon ?? AlignLeft

  return (
    <div className={`border-b ${sticky ? 'sticky top-0 z-10 bg-card' : 'bg-muted/10'}`}>
      {/* Row 1 — paragraph & document tools */}
      <div className="flex flex-wrap items-center gap-0.5 px-2 py-1 border-b border-border/60">
        <fieldset disabled={sourceMode} className="contents">
          <Btn title={painter ? 'Format painter — select text to apply (Esc to cancel)' : 'Format painter'} active={!!painter} onClick={togglePainter}><Paintbrush /></Btn>
          <Btn title="Strikethrough" active={s.strike} onClick={() => chain().toggleStrike().run()}><Strikethrough /></Btn>
          <Btn title="Outdent" onClick={() => shiftIndent(editor, -1)}><IndentDecrease /></Btn>
          <Btn title="Indent" onClick={() => shiftIndent(editor, 1)}><IndentIncrease /></Btn>
          <Drop title="Paragraph style" icon={<Quote />} active={s.quote || s.heading > 0}>
            {close => (
              <div className="w-44">
                <Item active={!s.quote && !s.heading} onClick={() => { setBlockStyle('p'); close() }}>Normal</Item>
                <Item active={s.heading === 1} onClick={() => { setBlockStyle(1); close() }}><span className="text-lg font-bold">Heading 1</span></Item>
                <Item active={s.heading === 2} onClick={() => { setBlockStyle(2); close() }}><span className="text-base font-bold">Heading 2</span></Item>
                <Item active={s.heading === 3} onClick={() => { setBlockStyle(3); close() }}><span className="text-sm font-bold">Heading 3</span></Item>
                <Item active={s.quote} onClick={() => { setBlockStyle('quote'); close() }}><span className="border-l-[3px] border-[#d0d7de] pl-2 text-muted-foreground">Quote</span></Item>
              </div>
            )}
          </Drop>
          <Btn title="Horizontal line" onClick={() => chain().setHorizontalRule().run()}><Minus /></Btn>
          <Drop title="Table" icon={<Grid3x3 />} active={s.table}>
            {close => s.table ? (
              <div className="w-44">
                <Item onClick={() => { chain().addRowBefore().run(); close() }}>Insert row above</Item>
                <Item onClick={() => { chain().addRowAfter().run(); close() }}>Insert row below</Item>
                <Item onClick={() => { chain().addColumnBefore().run(); close() }}>Insert column left</Item>
                <Item onClick={() => { chain().addColumnAfter().run(); close() }}>Insert column right</Item>
                <Item onClick={() => { chain().mergeOrSplit().run(); close() }}>Merge / split cells</Item>
                <Item onClick={() => { chain().toggleHeaderRow().run(); close() }}>Toggle header row</Item>
                <div className="my-1 h-px bg-border" />
                <Item onClick={() => { chain().deleteRow().run(); close() }}>Delete row</Item>
                <Item onClick={() => { chain().deleteColumn().run(); close() }}>Delete column</Item>
                <Item danger onClick={() => { chain().deleteTable().run(); close() }}>Delete table</Item>
              </div>
            ) : (
              <TablePicker onPick={(rows, cols) => { chain().insertTable({ rows, cols, withHeaderRow: false }).run(); close() }} />
            )}
          </Drop>
          <Btn title="Undo (⌘Z)" onClick={() => chain().undo().run()} disabled={!s.canUndo}><Undo2 /></Btn>
          <Btn title="Redo (⌘⇧Z)" onClick={() => chain().redo().run()} disabled={!s.canRedo}><Redo2 /></Btn>
        </fieldset>
        <Btn title={sourceMode ? 'Back to editor' : 'Code view (HTML)'} active={sourceMode} onClick={onToggleSource}><CodeXml /></Btn>
      </div>

      {/* Row 2 — text formatting */}
      <fieldset disabled={sourceMode} className="min-w-0 flex flex-wrap items-center gap-0.5 px-2 py-1 disabled:opacity-50">
        <NativeSelect
          title="Font"
          aria-label="Font"
          value={s.fontFamily}
          onChange={e => e.target.value ? chain().setFontFamily(e.target.value).run() : chain().unsetFontFamily().run()}
          className="h-7 w-32 shrink-0 bg-card pl-2 pr-7 text-xs md:text-xs"
        >
          {fontFamilies.map(f => <option key={f.label} value={f.value} style={f.value ? { fontFamily: f.value } : undefined}>{f.label}</option>)}
        </NativeSelect>
        <NativeSelect
          title="Font size"
          aria-label="Font size"
          value={s.fontSize || DEFAULT_FONT_SIZE}
          onChange={e => e.target.value === DEFAULT_FONT_SIZE ? chain().unsetFontSize().run() : chain().setFontSize(`${e.target.value}px`).run()}
          className="h-7 w-16 shrink-0 bg-card pl-2 pr-6 text-xs md:text-xs"
        >
          {fontSizes.map(size => <option key={size} value={size}>{size}</option>)}
        </NativeSelect>
        <Sep />
        <Btn title="Bold (⌘B)" active={s.bold} onClick={() => chain().toggleBold().run()}><Bold /></Btn>
        <Btn title="Italic (⌘I)" active={s.italic} onClick={() => chain().toggleItalic().run()}><Italic /></Btn>
        <Btn title="Underline (⌘U)" active={s.underline} onClick={() => chain().toggleUnderline().run()}><Underline /></Btn>
        <Btn title="Clear formatting" onClick={() => chain().unsetAllMarks().clearNodes().run()}><RemoveFormatting /></Btn>
        <Drop title="Text & background color" icon={
          <span className="flex flex-col items-center">
            <Baseline className="!h-3.5 !w-3.5" />
            <span className="-mt-0.5 h-[3px] w-3.5 rounded-full border border-border/50" style={{ backgroundColor: s.color || '#222222' }} />
          </span>
        }>
          {close => (
            <div className="flex gap-4 p-1">
              <ColorGrid label="Text color" current={s.color} resetLabel="Default"
                onPick={c => { chain().setColor(c).run(); close() }} onReset={() => { chain().unsetColor().run(); close() }} />
              <ColorGrid label="Background" current={s.bgColor} resetLabel="Transparent"
                onPick={c => { chain().setBackgroundColor(c).run(); close() }} onReset={() => { chain().unsetBackgroundColor().run(); close() }} />
            </div>
          )}
        </Drop>
        <Sep />
        <Drop title="Image" icon={<ImageIcon />}>
          {close => <ImageInsert onInsert={(src, alt) => { chain().setImage({ src, alt }).run(); close() }} />}
        </Drop>
        <Btn title={s.link ? 'Remove link' : 'Insert link'} active={s.link} onClick={toggleLink}>{s.link ? <Link2Off /> : <Link2 />}</Btn>
        <Sep />
        <Drop title="Alignment" icon={<AlignIcon />} active={s.align !== 'left'}>
          {close => (
            <div className="flex gap-0.5">
              {ALIGNS.map(a => (
                <Btn key={a.value} title={a.label} active={s.align === a.value}
                  onClick={() => { (a.value === 'left' ? chain().unsetTextAlign() : chain().setTextAlign(a.value)).run(); close() }}>
                  <a.icon />
                </Btn>
              ))}
            </div>
          )}
        </Drop>
        <Drop title="Numbered list" icon={<ListOrdered />} active={s.ordered}>
          {close => (
            <div className="w-36">
              {NUMBER_STYLES.map(o => (
                <Item key={o.value} active={s.ordered && s.orderedStyle === o.value} onClick={() => { setListStyle('orderedList', o.value); close() }}>{o.label}</Item>
              ))}
              {s.ordered && <><div className="my-1 h-px bg-border" /><Item onClick={() => { chain().toggleOrderedList().run(); close() }}>Remove list</Item></>}
            </div>
          )}
        </Drop>
        <Drop title="Bulleted list" icon={<List />} active={s.bullet}>
          {close => (
            <div className="w-36">
              {BULLET_STYLES.map(o => (
                <Item key={o.value} active={s.bullet && s.bulletStyle === o.value} onClick={() => { setListStyle('bulletList', o.value); close() }}>{o.label}</Item>
              ))}
              {s.bullet && <><div className="my-1 h-px bg-border" /><Item onClick={() => { chain().toggleBulletList().run(); close() }}>Remove list</Item></>}
            </div>
          )}
        </Drop>
        <Drop title="Line height" icon={<Pilcrow />} active={!!s.lineHeight}>
          {close => (
            <div className="w-32">
              <div className="px-2 pt-1 pb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Line height</div>
              <Item active={!s.lineHeight} onClick={() => { setBlockAttrs(editor, () => ({ lineHeight: null })); close() }}>Default</Item>
              {LINE_HEIGHTS.map(h => (
                <Item key={h} active={s.lineHeight === h} onClick={() => { setBlockAttrs(editor, () => ({ lineHeight: h })); close() }}>{h}</Item>
              ))}
            </div>
          )}
        </Drop>
      </fieldset>
    </div>
  )
}

function Btn({ title, onClick, active, disabled, children }: {
  title: string; onClick: () => void; active?: boolean; disabled?: boolean; children: React.ReactNode
}) {
  return (
    <button type="button" title={title} aria-label={title} aria-pressed={active} onMouseDown={e => e.preventDefault()} onClick={onClick} disabled={disabled}
      className={`h-7 w-7 rounded-md flex items-center justify-center [&_svg]:h-3.5 [&_svg]:w-3.5 disabled:opacity-30 transition-colors ${active ? 'bg-info/10 text-info' : 'text-muted-foreground hover:bg-muted'}`}>
      {children}
    </button>
  )
}
const Sep = () => <span className="mx-1 h-4 w-px bg-border" />

/** Toolbar button with a caret that opens a small panel; children get a close() callback. */
function Drop({ title, icon, active, children }: {
  title: string; icon: React.ReactNode; active?: boolean; children: (close: () => void) => React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" title={title} aria-label={title} onMouseDown={e => e.preventDefault()}
          className={`h-7 pl-1.5 pr-1 rounded-md flex items-center gap-0.5 [&_svg]:h-3.5 [&_svg]:w-3.5 disabled:opacity-30 transition-colors ${active || open ? 'bg-info/10 text-info' : 'text-muted-foreground hover:bg-muted'}`}>
          {icon}<ChevronDown className="!h-2.5 !w-2.5 opacity-70" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-1" align="start" onOpenAutoFocus={e => e.preventDefault()} onCloseAutoFocus={e => e.preventDefault()}>
        {children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  )
}

function Item({ onClick, active, danger, children }: { onClick: () => void; active?: boolean; danger?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" onMouseDown={e => e.preventDefault()} onClick={onClick}
      className={`w-full flex items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted ${active ? 'bg-info/10 text-info font-medium' : ''} ${danger ? 'text-destructive' : ''}`}>
      {children}
    </button>
  )
}

function ColorGrid({ label, current, resetLabel, onPick, onReset }: {
  label: string; current: string; resetLabel: string; onPick: (color: string) => void; onReset: () => void
}) {
  return (
    <div className="w-[164px]">
      <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</div>
      <button type="button" onMouseDown={e => e.preventDefault()} onClick={onReset}
        className="mb-1.5 w-full rounded-sm border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted">{resetLabel}</button>
      <div className="grid grid-cols-8 gap-0.5">
        {PALETTE.map(c => (
          <button key={c} type="button" title={c} aria-label={`${label} ${c}`} onMouseDown={e => e.preventDefault()} onClick={() => onPick(c)}
            className={`h-[18px] w-[18px] rounded-[3px] border border-black/10 ${current.toLowerCase() === c ? 'ring-2 ring-info ring-offset-1' : ''}`} style={{ backgroundColor: c }} />
        ))}
      </div>
      <label className="mt-1.5 flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground">
        <input type="color" className="h-5 w-6 cursor-pointer border-0 bg-transparent p-0" value={/^#[0-9a-f]{6}$/i.test(current) ? current : '#000000'}
          onChange={e => onPick(e.target.value)} />
        Custom…
      </label>
    </div>
  )
}

function TablePicker({ onPick }: { onPick: (rows: number, cols: number) => void }) {
  const [hover, setHover] = useState<[number, number]>([0, 0])
  const ROWS = 8, COLS = 10
  return (
    <div className="p-1" onMouseLeave={() => setHover([0, 0])}>
      <div className="grid gap-0.5" style={{ gridTemplateColumns: `repeat(${COLS}, 16px)` }}>
        {Array.from({ length: ROWS * COLS }, (_, i) => {
          const r = Math.floor(i / COLS) + 1, c = (i % COLS) + 1
          const on = r <= hover[0] && c <= hover[1]
          return (
            <button key={i} type="button" aria-label={`${r} × ${c} table`} onMouseDown={e => e.preventDefault()}
              onMouseEnter={() => setHover([r, c])} onClick={() => onPick(r, c)}
              className={`h-4 w-4 rounded-[2px] border ${on ? 'border-info bg-info/20' : 'border-border bg-card'}`} />
          )
        })}
      </div>
      <div className="mt-1 text-center text-[11px] text-muted-foreground">{hover[0] ? `${hover[0]} × ${hover[1]}` : 'Insert table'}</div>
    </div>
  )
}

function ImageInsert({ onInsert }: { onInsert: (src: string, alt?: string) => void }) {
  const [url, setUrl] = useState('')
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  async function upload(file: File) {
    if (!file.type.startsWith('image/')) { toast.error('Please choose an image file'); return }
    if (file.size > MAX_IMAGE_BYTES) { toast.error('Image must be under 5MB'); return }
    setUploading(true)
    try {
      onInsert(await uploadInlineImage(file), file.name)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Image upload failed')
    } finally {
      setUploading(false)
    }
  }

  const validUrl = /^https?:\/\/\S+$/i.test(url.trim())
  return (
    <div className="w-64 space-y-2 p-1.5">
      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" className="hidden"
        onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload(f) }} />
      <Button type="button" variant="outline" size="sm" className="w-full gap-1.5 text-xs" disabled={uploading} onClick={() => fileRef.current?.click()}>
        {uploading ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
        {uploading ? 'Uploading…' : 'Upload image'}
      </Button>
      <div className="text-center text-[10px] uppercase tracking-wide text-muted-foreground">or from URL</div>
      <div className="flex gap-1.5">
        <input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://…" aria-label="Image URL"
          onKeyDown={e => { if (e.key === 'Enter' && validUrl) { e.preventDefault(); onInsert(url.trim()) } }}
          className="h-8 min-w-0 flex-1 rounded-md border bg-card px-2 text-xs focus:outline-none focus:ring-1 focus:ring-info" />
        <Button type="button" size="sm" className="h-8 text-xs" disabled={!validUrl} onClick={() => onInsert(url.trim())}>Insert</Button>
      </div>
    </div>
  )
}

/**
 * The signed-in user's signature exactly as it will be appended to the email,
 * with a shortcut to edit it.
 */
export function SignaturePreview() {
  const { data: session } = useSession()
  const [sig, setSig] = useState<EmailSignature | null>(null)
  const [ctx, setCtx] = useState<{ email: string; company: string | null }>({ email: '', company: null })
  const [loaded, setLoaded] = useState(false)
  const [editing, setEditing] = useState(false)

  const load = useCallback(() => {
    fetch('/api/profile/email-signature')
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (!data) return
        setSig(normalizeEmailSignature(data.signature))
        setCtx({ email: data.defaults?.email ?? '', company: data.defaults?.company ?? null })
      })
      .finally(() => setLoaded(true))
  }, [])
  useEffect(() => { load() }, [load])

  if (!loaded) return null
  const html = renderEmailSignatureHtml(sig, ctx)

  return (
    <div className="px-4 pb-3">
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Signature</span>
        <Button type="button" variant="link" onClick={() => setEditing(true)} className="h-auto gap-1 p-0 has-[>svg]:px-0 text-[11px] font-normal text-info">
          <PenLine className="size-3" /> {html ? 'Edit signature' : 'Set up signature'}
        </Button>
      </div>
      {html ? (
        <div className="pointer-events-none select-none opacity-90 [&>table]:!mt-2" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <p className="text-xs text-muted-foreground mt-1">{sig && !sig.enabled ? 'Signature is turned off — this email will be sent without one.' : 'No signature yet — this email will be sent without one.'}</p>
      )}
      {session?.user?.id && (
        <EmailSignatureDialog open={editing} userId={session.user.id}
          onOpenChange={open => { setEditing(open); if (!open) load() }} />
      )}
    </div>
  )
}
