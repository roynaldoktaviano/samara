'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { useFileDrop } from '@/hooks/useFileDrop'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent } from '@/components/ui/card'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Palette, Plus, Pencil, Trash2, Copy, Loader2, Code2, LayoutTemplate, Eye, EyeOff, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { formatDate } from '@/lib/format'
import EmailBuilder, { TEMPLATES } from '@/components/marketing/builder/EmailBuilder'
import { createBlock, normalizeDesign, renderBlocksToHtml, isRawHtmlDesign, uniformPadding, DEFAULT_EMAIL_SETTINGS, type EmailBlock, type EmailSettings, type FooterBlock } from '@/lib/email-builder'

const ACCENT = 'var(--primary)'

interface Template {
  id: string
  name: string
  description: string | null
  bodyHtml: string
  createdByName: string | null
  createdAt: string
  updatedAt: string
  _count: { campaigns: number }
}

interface TemplateFull extends Template {
  blocksJson: unknown
}

export default function TemplatesPage() {
  const [templates, setTemplates] = useState<Template[]>([])
  const [loading, setLoading] = useState(true)
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [blocks, setBlocks] = useState<EmailBlock[]>([])
  const [settings, setSettings] = useState<EmailSettings>(DEFAULT_EMAIL_SETTINGS)
  const [saving, setSaving] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<Template | null>(null)
  const [previewTarget, setPreviewTarget] = useState<Template | null>(null)
  const [pickModeOpen, setPickModeOpen] = useState(false)
  const [galleryOpen, setGalleryOpen] = useState(false)
  const [htmlMode, setHtmlMode] = useState(false)
  const [rawHtml, setRawHtml] = useState('')
  // HTML mode still sends the fixed footer under the custom HTML — kept here so an
  // existing template's edited footer (company name, address, links) survives a re-save.
  const [htmlFooter, setHtmlFooter] = useState<FooterBlock>(() => createBlock('footer') as FooterBlock)
  const [showHtmlPreview, setShowHtmlPreview] = useState(false)
  const htmlFileInput = useRef<HTMLInputElement>(null)

  // Load a finished .html file (dropped onto the editor or picked via "Upload .html")
  // into the HTML editor, replacing whatever is there.
  const loadHtmlFile = async (files: File[]) => {
    const file = files.find(f => /\.html?$/i.test(f.name) || f.type === 'text/html')
    if (!file) { toast.error('Please drop an .html file'); return }
    if (file.size > 2 * 1024 * 1024) { toast.error('HTML file is too large (max 2 MB)'); return }
    const text = await file.text()
    if (!text.trim()) { toast.error('That HTML file is empty'); return }
    setRawHtml(text)
    setShowHtmlPreview(true)
    // Images exported next to the .html (src="images/x.png") don't travel with it —
    // only absolute URLs survive into the sent email.
    const relativeImg = /<img[^>]+src=["'](?!https?:|data:|cid:|\{\{)[^"']+["']/i.test(text)
    if (relativeImg) toast.warning(`Loaded ${file.name} — some images use local paths and won't show in the email. Use full https:// image URLs.`)
    else toast.success(`Loaded ${file.name}`)
  }
  const { isDragging: htmlDragging, dropProps: htmlDropProps } = useFileDrop(files => { void loadHtmlFile(files) })

  // A template is "HTML mode" if its design is a single raw-HTML block (+ the fixed
  // footer) — that's how the HTML editor path saves, so re-detect it to reopen the same editor.
  const isHtmlModeDesign = isRawHtmlDesign
  const htmlModeBlocks = (): EmailBlock[] => [{ ...createBlock('html'), code: rawHtml, padding: uniformPadding(0) } as EmailBlock, htmlFooter]

  const fetchTemplates = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/marketing/templates')
      if (res.ok) setTemplates(await res.json())
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { fetchTemplates() }, [fetchTemplates])

  const openNew = () => {
    setEditingId(null)
    setName('')
    setDescription('')
    setPickModeOpen(true)
  }

  const openGallery = () => {
    setPickModeOpen(false)
    setGalleryOpen(true)
  }

  const startBlank = () => {
    setBlocks([createBlock('text'), createBlock('footer')])
    setSettings(DEFAULT_EMAIL_SETTINGS)
    setHtmlMode(false)
    setShowHtmlPreview(false)
    setGalleryOpen(false)
    setEditorOpen(true)
  }

  const startFromGalleryTemplate = (build: () => EmailBlock[]) => {
    setBlocks(build())
    setSettings(DEFAULT_EMAIL_SETTINGS)
    setHtmlMode(false)
    setShowHtmlPreview(false)
    setGalleryOpen(false)
    setEditorOpen(true)
  }

  const startHtmlMode = () => {
    setRawHtml('')
    setHtmlFooter(createBlock('footer') as FooterBlock)
    setSettings(DEFAULT_EMAIL_SETTINGS)
    setHtmlMode(true)
    setShowHtmlPreview(false)
    setPickModeOpen(false)
    setEditorOpen(true)
  }

  const openEdit = async (t: Template) => {
    const res = await fetch(`/api/marketing/templates/${t.id}`)
    if (!res.ok) { toast.error('Failed to load template'); return }
    const full: TemplateFull = await res.json()
    const design = normalizeDesign(full.blocksJson)
    setEditingId(full.id)
    setName(full.name)
    setDescription(full.description ?? '')
    setSettings(design.settings)
    if (isHtmlModeDesign(design.blocks)) {
      setHtmlMode(true)
      const htmlBlock = design.blocks.find(b => b.type === 'html') as { code: string }
      setRawHtml(htmlBlock.code)
      setHtmlFooter((design.blocks.find(b => b.type === 'footer') as FooterBlock | undefined) ?? (createBlock('footer') as FooterBlock))
      setShowHtmlPreview(false)
    } else {
      setHtmlMode(false)
      setBlocks(design.blocks)
    }
    setEditorOpen(true)
  }

  const duplicate = async (t: Template) => {
    const res = await fetch(`/api/marketing/templates/${t.id}`)
    if (!res.ok) { toast.error('Failed to load template'); return }
    const full: TemplateFull = await res.json()
    const create = await fetch('/api/marketing/templates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `${full.name} (copy)`, description: full.description, blocksJson: full.blocksJson }),
    })
    if (create.ok) { toast.success('Template duplicated'); fetchTemplates() }
  }

  const save = async () => {
    if (!name.trim()) { toast.error('Template name is required'); return }
    if (htmlMode && !rawHtml.trim()) { toast.error('HTML content is required'); return }
    setSaving(true)
    try {
      const savedBlocks = htmlMode ? htmlModeBlocks() : blocks
      const url = editingId ? `/api/marketing/templates/${editingId}` : '/api/marketing/templates'
      const res = await fetch(url, {
        method: editingId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, description, blocksJson: { blocks: savedBlocks, settings } }),
      })
      const data = await res.json()
      if (!res.ok) { toast.error(data?.error ?? 'Failed to save template'); return }
      toast.success('Template saved')
      setEditorOpen(false)
      fetchTemplates()
    } finally {
      setSaving(false)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    const res = await fetch(`/api/marketing/templates/${deleteTarget.id}`, { method: 'DELETE' })
    if (res.ok) { toast.success('Template deleted'); fetchTemplates() }
    else toast.error('Failed to delete template')
    setDeleteTarget(null)
  }

  return (
    <div className="p-4 md:p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Palette className="h-5 w-5" style={{ color: ACCENT }} />
          <h1 className="text-xl font-semibold">Email Templates</h1>
        </div>
        <Button onClick={openNew} style={{ backgroundColor: ACCENT, color: 'var(--primary-foreground)' }} className="hover:opacity-90">
          <Plus className="h-4 w-4 mr-2" /> New Template
        </Button>
      </div>

      {loading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : templates.length === 0 ? (
        <Card><CardContent className="py-12 text-center text-sm text-muted-foreground">No templates yet. Create one to reuse across campaigns.</CardContent></Card>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {templates.map(t => (
            <Card key={t.id} className="hover:shadow-md transition-shadow overflow-hidden">
              <div className="h-20 w-full overflow-hidden border-b bg-white">
                {t.bodyHtml ? (
                  <iframe
                    title={`Preview ${t.name}`}
                    srcDoc={t.bodyHtml}
                    sandbox="allow-same-origin"
                    scrolling="no"
                    style={{ width: '400%', height: '400%', transform: 'scale(0.25)', transformOrigin: 'top left', border: 'none', pointerEvents: 'none' }}
                  />
                ) : (
                  <div className="flex h-full items-center justify-center text-[11px] text-muted-foreground">No preview</div>
                )}
              </div>
              <CardContent className="p-4 space-y-1">
                <p className="font-medium text-sm">{t.name}</p>
                {t.description && <p className="text-xs text-muted-foreground line-clamp-2">{t.description}</p>}
                <p className="text-[11px] text-muted-foreground">
                  Created {formatDate(t.createdAt)}
                  {t.createdByName ? ` by ${t.createdByName}` : ''}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Updated {formatDate(t.updatedAt)} · Used {t._count.campaigns}x
                </p>
                <div className="flex gap-1.5 pt-1">
                  <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => setPreviewTarget(t)}><Eye className="h-3 w-3 mr-1" />Preview</Button>
                  <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => openEdit(t)}><Pencil className="h-3 w-3 mr-1" />Edit</Button>
                  <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => duplicate(t)}><Copy className="h-3 w-3 mr-1" />Duplicate</Button>
                  <Button variant="outline" size="sm" className="h-7 text-xs text-destructive ml-auto" onClick={() => setDeleteTarget(t)}><Trash2 className="h-3 w-3" /></Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Sheet open={editorOpen} onOpenChange={setEditorOpen}>
        <SheetContent side="right" className="w-full sm:max-w-none p-0 flex flex-col gap-0">
          <SheetHeader className="border-b shrink-0">
            <SheetTitle>{editingId ? 'Edit Template' : 'New Template'}</SheetTitle>
          </SheetHeader>
          <div className="flex items-center gap-3 border-b px-4 py-2 shrink-0">
            <div className="flex-1">
              <Label className="text-xs">Name</Label>
              <Input value={name} onChange={e => setName(e.target.value)} className="h-8 mt-1" placeholder="e.g. Monthly Newsletter" />
            </div>
            <div className="flex-1">
              <Label className="text-xs">Description (optional)</Label>
              <Input value={description} onChange={e => setDescription(e.target.value)} className="h-8 mt-1" />
            </div>
          </div>
          <div className="flex-1 min-h-0">
            {htmlMode ? (
              <div className="h-full flex flex-col p-4 gap-3">
                <div className="flex items-center justify-between">
                  <div>
                    <Label className="text-xs">HTML</Label>
                    <p className="text-[11px] text-muted-foreground">The standard footer (logo, social links, address, unsubscribe) is added below your HTML automatically.</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      ref={htmlFileInput}
                      type="file"
                      accept=".html,.htm,text/html"
                      className="hidden"
                      onChange={e => { const f = Array.from(e.target.files ?? []); e.target.value = ''; if (f.length) void loadHtmlFile(f) }}
                    />
                    <Button type="button" variant="ghost" size="sm" className="text-xs" onClick={() => htmlFileInput.current?.click()}>
                      <Upload className="h-3.5 w-3.5 mr-1" />
                      Upload .html
                    </Button>
                    <Button type="button" variant="ghost" size="sm" className="text-xs" onClick={() => setShowHtmlPreview(v => !v)}>
                      {showHtmlPreview ? <EyeOff className="h-3.5 w-3.5 mr-1" /> : <Eye className="h-3.5 w-3.5 mr-1" />}
                      {showHtmlPreview ? 'Hide preview' : 'View preview'}
                    </Button>
                    <Button onClick={save} disabled={saving} style={{ backgroundColor: ACCENT, color: 'var(--primary-foreground)' }} className="hover:opacity-90 rounded-full" size="sm">
                      {saving && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                      Save Template
                    </Button>
                  </div>
                </div>
                <div className={`flex-1 min-h-0 grid ${showHtmlPreview ? 'grid-cols-2' : 'grid-cols-1'} gap-3`}>
                  <div {...htmlDropProps} className="relative h-full min-h-0">
                    <Textarea
                      value={rawHtml}
                      onChange={e => setRawHtml(e.target.value)}
                      placeholder={"<table>...</table> or <div>...</div> — your template's full HTML\n\nOr drag & drop a finished .html file here."}
                      className="font-mono text-xs h-full resize-none"
                    />
                    {htmlDragging && (
                      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed border-primary bg-primary/10 text-sm font-medium text-primary">
                        <Upload className="h-6 w-6" />
                        Drop .html file to load it
                      </div>
                    )}
                  </div>
                  {showHtmlPreview && (
                    <div className="border rounded-lg overflow-hidden bg-white">
                      <iframe
                        title="Template HTML preview"
                        srcDoc={rawHtml ? renderBlocksToHtml(htmlModeBlocks(), settings) : '<p style="color:#9ca3af;font-family:sans-serif;padding:12px">No content yet…</p>'}
                        className="w-full h-full"
                        style={{ border: 'none' }}
                        sandbox="allow-same-origin"
                      />
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <EmailBuilder
                blocks={blocks}
                onBlocksChange={setBlocks}
                settings={settings}
                onSettingsChange={setSettings}
                toolbarExtra={
                  <Button onClick={save} disabled={saving} style={{ backgroundColor: ACCENT, color: 'var(--primary-foreground)' }} className="hover:opacity-90 rounded-full" size="sm">
                    {saving && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                    Save Template
                  </Button>
                }
              />
            )}
          </div>
        </SheetContent>
      </Sheet>

      <Dialog open={pickModeOpen} onOpenChange={setPickModeOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Create new template</DialogTitle>
            <DialogDescription>Build the design with your own HTML, or use the drag & drop builder?</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3 pt-2">
            <button
              type="button"
              onClick={startHtmlMode}
              className="flex flex-col items-center gap-2 rounded-lg border p-5 hover:border-primary hover:bg-muted/50 transition-colors"
            >
              <Code2 className="h-6 w-6" style={{ color: ACCENT }} />
              <span className="text-sm font-medium">HTML</span>
              <span className="text-[11px] text-muted-foreground text-center">Write / paste your own HTML code</span>
            </button>
            <button
              type="button"
              onClick={openGallery}
              className="flex flex-col items-center gap-2 rounded-lg border p-5 hover:border-primary hover:bg-muted/50 transition-colors"
            >
              <LayoutTemplate className="h-6 w-6" style={{ color: ACCENT }} />
              <span className="text-sm font-medium">Builder</span>
              <span className="text-[11px] text-muted-foreground text-center">Arrange with drag & drop blocks</span>
            </button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={galleryOpen} onOpenChange={setGalleryOpen}>
        <DialogContent className="max-w-4xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Select a starting design</DialogTitle>
            <DialogDescription>Select a ready-made template, or start from a blank canvas. Everything is fully editable once selected.</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 pt-2">
            <button
              type="button"
              onClick={startBlank}
              className="flex flex-col rounded-lg border overflow-hidden hover:border-primary hover:shadow-sm transition-all text-left"
            >
              <div className="h-28 w-full flex items-center justify-center bg-muted/40 border-b">
                <Plus className="h-6 w-6 text-muted-foreground" />
              </div>
              <div className="p-2.5">
                <p className="text-xs font-medium">Start blank</p>
                <p className="text-[10px] text-muted-foreground">Blank canvas, build from scratch</p>
              </div>
            </button>
            {TEMPLATES.map(t => (
              <button
                key={t.id}
                type="button"
                onClick={() => startFromGalleryTemplate(t.build)}
                className="flex flex-col rounded-lg border overflow-hidden hover:border-primary hover:shadow-sm transition-all text-left"
              >
                <div className="h-28 w-full overflow-hidden bg-white border-b">
                  <iframe
                    title={`Preview ${t.label}`}
                    srcDoc={renderBlocksToHtml(t.build(), DEFAULT_EMAIL_SETTINGS)}
                    sandbox="allow-same-origin"
                    scrolling="no"
                    style={{ width: '400%', height: '400%', transform: 'scale(0.25)', transformOrigin: 'top left', border: 'none', pointerEvents: 'none' }}
                  />
                </div>
                <div className="p-2.5">
                  <p className="text-xs font-medium">{t.label}</p>
                  <p className="text-[10px] text-muted-foreground line-clamp-2">{t.description}</p>
                </div>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!previewTarget} onOpenChange={open => !open && setPreviewTarget(null)}>
        <DialogContent className="max-w-2xl max-h-[85vh] flex flex-col p-0 gap-0 overflow-hidden">
          <DialogHeader className="p-4 border-b shrink-0">
            <DialogTitle>{previewTarget?.name}</DialogTitle>
          </DialogHeader>
          <div className={`flex-1 min-h-0 ${previewTarget?.bodyHtml ? 'bg-white' : 'bg-card'}`}>
            {previewTarget?.bodyHtml ? (
              <iframe
                title={`Preview ${previewTarget.name}`}
                srcDoc={previewTarget.bodyHtml}
                sandbox="allow-same-origin"
                className="w-full h-full"
                style={{ border: 'none', minHeight: '70vh' }}
              />
            ) : (
              <p className="p-6 text-sm text-muted-foreground">No preview available.</p>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteTarget} onOpenChange={open => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete template?</AlertDialogTitle>
            <AlertDialogDescription>This will permanently delete &quot;{deleteTarget?.name}&quot;. Campaigns already using it keep their own copy of the design.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete} className="bg-destructive hover:bg-destructive/90">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
