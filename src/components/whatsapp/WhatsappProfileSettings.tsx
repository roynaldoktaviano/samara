'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { toast } from 'sonner'
import { Store, Upload, ExternalLink, RefreshCw, ImageIcon } from 'lucide-react'
import { useFileDrop } from '@/hooks/useFileDrop'
import { WHATSAPP_BRAND_LABELS, type WhatsappBrand } from '@/lib/whatsapp-brands'
import { useTenantBrands, useKeepBrandInTenant } from '@/hooks/useTenantBrands'
import { WA_PROFILE_LIMITS, WA_PROFILE_VERTICALS } from '@/lib/whatsapp-profile'

interface PhoneInfo {
  display_phone_number?: string
  verified_name?: string
  name_status?: string
  new_display_name?: string
  new_name_status?: string
  quality_rating?: string
}
interface Profile {
  about?: string; address?: string; description?: string; email?: string
  profile_picture_url?: string; websites?: string[]; vertical?: string
}
interface FormState { about: string; address: string; description: string; email: string; website1: string; website2: string; vertical: string }

const MIN_PHOTO_PX = 192
const MAX_PHOTO_BYTES = 5 * 1024 * 1024
const WA_MANAGER_URL = 'https://business.facebook.com/latest/whatsapp_manager/phone_numbers'

const toForm = (p: Profile): FormState => ({
  about: p.about ?? '', address: p.address ?? '', description: p.description ?? '', email: p.email ?? '',
  website1: p.websites?.[0] ?? '', website2: p.websites?.[1] ?? '', vertical: p.vertical ?? '',
})

const humanize = (s?: string) => (s ? s.toLowerCase().replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase()) : '—')

function imageSize(file: File): Promise<{ w: number; h: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new window.Image()
    img.onload = () => { resolve({ w: img.naturalWidth, h: img.naturalHeight }); URL.revokeObjectURL(url) }
    img.onerror = () => { reject(new Error('Could not read the image')); URL.revokeObjectURL(url) }
    img.src = url
  })
}

type FetchResult = { ok: true; phone: PhoneInfo; profile: Profile } | { ok: false; error: string }

async function fetchProfile(brand: WhatsappBrand): Promise<FetchResult> {
  try {
    const res = await fetch(`/api/whatsapp/profile?brand=${brand}`)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, error: data.error || 'Failed to load profile' }
    return { ok: true, phone: data.phone ?? {}, profile: data.profile ?? {} }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Failed to load profile' }
  }
}

function CharCount({ value, max }: { value: string; max: number }) {
  return <span className={`text-[11px] tabular-nums ${value.length > max ? 'text-destructive' : 'text-muted-foreground'}`}>{value.length}/{max}</span>
}

/**
 * The WhatsApp Business profile of each brand number (photo, About, description, address,
 * email, websites, category) — what customers see when they tap the business name. Our numbers
 * run on the Cloud API with no phone app, so this is where it gets changed. The display name is
 * read-only here: changing it needs Meta's review in WhatsApp Manager.
 */
export default function WhatsappProfileSettings() {
  const brands = useTenantBrands()
  const [brand, setBrand] = useState<WhatsappBrand>(brands[0])
  useKeepBrandInTenant(brands, brand, setBrand)
  const [phone, setPhone] = useState<PhoneInfo | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [form, setForm] = useState<FormState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const confirm = useConfirm()

  // Fetches whenever the brand tab or reloadKey changes; state is only set in the .then, and a
  // response that arrives after a quick tab switch is dropped. The spinner is switched on by
  // the handlers that trigger a load (reload / switchBrand), not here.
  useEffect(() => {
    let stale = false
    fetchProfile(brand).then(r => {
      if (stale) return
      if (r.ok) { setError(null); setPhone(r.phone); setProfile(r.profile); setForm(toForm(r.profile)) }
      else { setPhone(null); setProfile(null); setForm(null); setError(r.error) }
      setLoading(false)
    })
    return () => { stale = true }
  }, [brand, reloadKey])

  const reload = () => { setLoading(true); setError(null); setReloadKey(k => k + 1) }
  const switchBrand = (next: WhatsappBrand) => { setLoading(true); setError(null); setProfile(null); setForm(null); setBrand(next) }

  // Only the fields that differ from what Meta returned are sent, so an untouched field is never overwritten.
  const changes = useMemo(() => {
    if (!form || !profile) return null
    const base = toForm(profile)
    const out: Record<string, unknown> = {}
    for (const k of ['about', 'address', 'description', 'email'] as const) if (form[k].trim() !== base[k].trim()) out[k] = form[k].trim()
    if (form.website1.trim() !== base.website1.trim() || form.website2.trim() !== base.website2.trim()) {
      out.websites = [form.website1.trim(), form.website2.trim()].filter(Boolean)
    }
    if (form.vertical !== base.vertical) out.vertical = form.vertical
    return out
  }, [form, profile])
  const dirty = !!changes && Object.keys(changes).length > 0

  const overLimit = !!form && (
    form.about.length > WA_PROFILE_LIMITS.about || form.address.length > WA_PROFILE_LIMITS.address ||
    form.description.length > WA_PROFILE_LIMITS.description || form.email.length > WA_PROFILE_LIMITS.email
  )

  async function save() {
    if (!dirty || !changes) return
    setSaving(true)
    try {
      const res = await fetch('/api/whatsapp/profile', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand, ...changes }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed to save')
      toast.success(`${WHATSAPP_BRAND_LABELS[brand]} profile updated`)
      reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to save')
    } finally {
      setSaving(false)
    }
  }

  async function uploadPhoto(file: File | undefined) {
    if (!file || uploading) return
    if (!['image/jpeg', 'image/png'].includes(file.type)) { toast.error('Photo must be a JPG or PNG'); return }
    if (file.size > MAX_PHOTO_BYTES) { toast.error('Photo must be 5 MB or smaller'); return }
    let size: { w: number; h: number }
    try { size = await imageSize(file) } catch { toast.error('Could not read the image'); return }
    if (size.w < MIN_PHOTO_PX || size.h < MIN_PHOTO_PX) { toast.error(`Photo must be at least ${MIN_PHOTO_PX}×${MIN_PHOTO_PX} px (this one is ${size.w}×${size.h})`); return }
    if (!(await confirm({
      title: `Replace the ${WHATSAPP_BRAND_LABELS[brand]} WhatsApp profile photo?`,
      description: `${file.name} (${size.w}×${size.h}) — every customer sees the new photo right away.${size.w !== size.h ? ' The photo is not square, so WhatsApp will crop it to a circle from the center.' : ''}`,
    }))) return
    setUploading(true)
    try {
      const fd = new FormData()
      fd.append('brand', brand)
      fd.append('file', file)
      const res = await fetch('/api/whatsapp/profile', { method: 'POST', body: fd })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed to upload photo')
      toast.success('Profile photo updated — it can take a few minutes to show on phones')
      reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to upload photo')
    } finally {
      setUploading(false)
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  const { isDragging, dropProps } = useFileDrop(files => uploadPhoto(files[0]), uploading || !profile)

  const verticalOptions = useMemo(() => {
    const cur = profile?.vertical
    return cur && !WA_PROFILE_VERTICALS.some(v => v.value === cur) ? [...WA_PROFILE_VERTICALS, { value: cur, label: humanize(cur) }] : WA_PROFILE_VERTICALS
  }, [profile?.vertical])

  const pendingName = phone?.new_display_name && phone.new_name_status && phone.new_name_status !== 'NONE'

  return (
    <div className="max-w-3xl mx-auto space-y-4">
      <div>
        <h2 className="text-lg font-bold tracking-tight flex items-center gap-2">
          <Store className="h-5 w-5" /> WhatsApp Profile
        </h2>
        <p className="text-sm text-muted-foreground mt-0.5">
          The business profile customers see when they tap the brand name in WhatsApp. Changes are sent straight to Meta
          and show on customers&apos; phones within a few minutes.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs value={brand} onValueChange={v => switchBrand(v as WhatsappBrand)}>
          <TabsList>
            {brands.map(b => <TabsTrigger key={b} value={b}>{WHATSAPP_BRAND_LABELS[b]}</TabsTrigger>)}
          </TabsList>
        </Tabs>
        <Button size="sm" variant="outline" onClick={() => reload()} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Reload
        </Button>
      </div>

      {loading && !profile ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">Loading profile from Meta…</CardContent></Card>
      ) : error ? (
        <Card><CardContent className="py-8 text-center space-y-3">
          <p className="text-sm text-destructive">{error}</p>
          <Button size="sm" variant="outline" onClick={() => reload()}>Try again</Button>
        </CardContent></Card>
      ) : form && profile && (
        <>
          <Card>
            <CardContent className="pt-6 flex flex-col sm:flex-row gap-5 sm:items-center">
              <label
                {...dropProps}
                className={`relative shrink-0 size-28 rounded-full border-2 border-dashed overflow-hidden cursor-pointer grid place-items-center bg-muted/40 transition-colors ${isDragging ? 'border-primary bg-primary/10' : 'border-transparent hover:border-muted-foreground/40'} ${uploading ? 'opacity-60 pointer-events-none' : ''}`}
                aria-label="Upload a new profile photo"
              >
                {profile.profile_picture_url
                  ? <img src={profile.profile_picture_url} alt={`${WHATSAPP_BRAND_LABELS[brand]} profile photo`} className="size-full object-cover" />
                  : <ImageIcon className="size-8 text-muted-foreground" />}
                <input ref={fileInput} type="file" accept="image/jpeg,image/png" className="sr-only" onChange={e => uploadPhoto(e.target.files?.[0])} />
              </label>
              <div className="min-w-0 flex-1 space-y-1.5">
                <p className="text-base font-semibold">{phone?.verified_name ?? '—'}</p>
                <p className="text-sm text-muted-foreground tabular-nums">{phone?.display_phone_number ?? '—'}</p>
                {pendingName && (
                  <p className="text-xs text-amber-700 dark:text-amber-400">
                    Name change to &ldquo;{phone!.new_display_name}&rdquo; — {humanize(phone!.new_name_status)}
                  </p>
                )}
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button size="sm" variant="outline" onClick={() => fileInput.current?.click()} loading={uploading}>
                    {!uploading && <Upload className="h-4 w-4" />} Change photo
                  </Button>
                  <Button size="sm" variant="ghost" asChild>
                    <a href={WA_MANAGER_URL} target="_blank" rel="noopener noreferrer">
                      <ExternalLink className="h-4 w-4" /> Change name in WhatsApp Manager
                    </a>
                  </Button>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  JPG or PNG, square, at least {MIN_PHOTO_PX}×{MIN_PHOTO_PX} px (640×640 recommended), max 5 MB. Drop a file on the photo or use the button.
                  The display name can only be changed in WhatsApp Manager, because Meta reviews every name change (usually 1–3 days).
                </p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Business info — {WHATSAPP_BRAND_LABELS[brand]}</CardTitle>
              <CardDescription>Leave a field empty to hide it from the profile.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between"><Label htmlFor="wa-about" className="text-xs">About</Label><CharCount value={form.about} max={WA_PROFILE_LIMITS.about} /></div>
                <Input id="wa-about" value={form.about} onChange={e => setForm({ ...form, about: e.target.value })} placeholder="Short status line under the name" className="h-9" />
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between"><Label htmlFor="wa-description" className="text-xs">Description</Label><CharCount value={form.description} max={WA_PROFILE_LIMITS.description} /></div>
                <Textarea id="wa-description" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} rows={4} placeholder="What the business offers" />
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between"><Label htmlFor="wa-address" className="text-xs">Address</Label><CharCount value={form.address} max={WA_PROFILE_LIMITS.address} /></div>
                <Input id="wa-address" value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} className="h-9" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="wa-email" className="text-xs">Email</Label>
                  <Input id="wa-email" type="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} className="h-9" />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="wa-vertical" className="text-xs">Category</Label>
                  <NativeSelect id="wa-vertical" value={form.vertical} onChange={e => setForm({ ...form, vertical: e.target.value })}>
                    {!form.vertical && <option value="">— Select —</option>}
                    {verticalOptions.map(v => <option key={v.value} value={v.value}>{v.label}</option>)}
                  </NativeSelect>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="wa-web1" className="text-xs">Website 1</Label>
                  <Input id="wa-web1" value={form.website1} onChange={e => setForm({ ...form, website1: e.target.value })} placeholder="https://…" className="h-9" />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="wa-web2" className="text-xs">Website 2</Label>
                  <Input id="wa-web2" value={form.website2} onChange={e => setForm({ ...form, website2: e.target.value })} placeholder="https://…" className="h-9" />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <Button variant="outline" disabled={!dirty || saving} onClick={() => setForm(toForm(profile))}>Discard</Button>
                <Button onClick={save} loading={saving} disabled={!dirty || overLimit}>Save to WhatsApp</Button>
              </div>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  )
}
