import { useEffect, useMemo, useState } from 'react'
import { useForm, Controller } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { motion } from 'framer-motion'
import {
  Plus, FileUp, MoreVertical, Pencil, Package, Store as StoreIcon, Trash2,
  EyeOff, Eye, Save, ChevronLeft, ChevronRight, IndianRupee, ListChecks,
} from 'lucide-react'
import { useStagger } from '@/hooks/misc'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useProducts, useVariants, useCategories, useBrands, useStores, useConfig } from '@/hooks/queries'
import { useProductActions } from '@/hooks/mutations'
import {
  createCatalogMediaTarget, uploadToTarget, createCatalogImport, getCatalogImport, approveCatalogImport,
  listProductImages, registerCatalogMedia, replaceProductImages, listAssortment, listSynonyms,
  type CatalogImport, type CatalogMediaTarget, type ProductImages,
} from '@/api/catalog'
import { rupeesStringToPaise, paiseToRupeesString } from '@/api/money'
import { toast } from '@/lib/toast'
import { PageHeader, SearchInput, StatusPill, EmptyState } from '@/components/shared/misc'
import { Select, Field } from '@/components/ui/form'
import { Button, Card, Input, Switch, Badge, Textarea, Label } from '@/components/ui/base'
import {
  Dialog, DialogContent, Drawer, ConfirmDialog, DropdownMenu, DropdownMenuTrigger,
  DropdownMenuContent, DropdownItem, DropdownSeparator, Tooltip,
} from '@/components/ui/overlays'
import { DataTable } from '@/components/shared/DataTable'
import { ProductTile } from '@/illustrations/productIcons'
import type { Product, Variant } from '@/types'
import { fmtINR } from '@/lib/utils'

/* ── Local helpers ─────────────────────────────────────────── */
const ICON_POOL = ['milk', 'paneer', 'ghee', 'curd', 'butter', 'lassi', 'buttermilk', 'cream', 'cheese', 'khoya', 'flavored_milk'] as const
const iconFor = (seed: string): (typeof ICON_POOL)[number] => {
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0
  return ICON_POOL[Math.abs(h) % ICON_POOL.length]!
}

/**
 * Server problem bodies carry only a stable `code` (no prose detail), so map
 * the catalog codes an admin can act on to the next-step reason. Falls back
 * to the error message for anything else.
 */
function catalogErrorMessage(error: unknown, context?: string): string {
  const code = (error as { code?: string } | null)?.code
  const prefix = context ? `${context}: ` : ''
  switch (code) {
    case 'CATALOG_IN_USE':
      return `${prefix}this entry is used by a published product — unpublish those products first, then delete it.`
    case 'PRODUCT_NOT_PUBLISHABLE':
      if (context?.startsWith('Could not delete variant')) {
        return `${prefix}deleting it would leave the product not meeting the publish requirements (a published product needs a live variant) — add another variant or unpublish the product first, then delete it.`
      }
      return `${prefix}the product does not meet the publish requirements yet (live variant, registered photo, live category, HSN code, an allowed GST rate, and expiry tracking for perishables). Open the product and follow the publish checklist's next step.`
    case 'CONCURRENT_MODIFICATION':
      return `${prefix}it changed elsewhere just now — the view has been refreshed; review and try again.`
    case 'MEDIA_NOT_FOUND':
      return `${prefix}the uploaded photo target was not found or has expired — retry to request a new target.`
    default:
      return error instanceof Error ? `${prefix}${error.message}` : `${prefix}the server rejected the change.`
  }
}
const isMediaNotFound = (error: unknown) => (error as { code?: string } | null)?.code === 'MEDIA_NOT_FOUND'
const uploadStatus = (error: unknown) => (error as { status?: number } | null)?.status

/* ── Variant edit dialog ───────────────────────────────────── */
const variantSchema = z.object({
  name: z.string().min(1, 'Name is required'),
  sku: z.string().min(1, 'SKU is required').max(100),
  barcode: z.string().max(100),
  baseUnit: z.enum(['PIECE', 'GRAM', 'MILLILITRE']),
})
type VariantFormValues = z.infer<typeof variantSchema>

function VariantEditDialog({ open, onOpenChange, product, variant, serverError, onSave }: {
  open: boolean
  onOpenChange: (v: boolean) => void
  product: Product
  variant: Variant | null
  serverError: string | null
  onSave: (values: VariantFormValues) => void
}) {
  const { register, handleSubmit, control, reset, formState: { errors } } = useForm<VariantFormValues>({
    resolver: zodResolver(variantSchema),
    defaultValues: { name: '', sku: '', barcode: '', baseUnit: 'PIECE' },
  })
  useEffect(() => {
    if (open && variant) reset({ name: variant.name, sku: variant.sku, barcode: variant.barcode ?? '', baseUnit: variant.baseUnit })
    if (open && !variant) reset({ name: '', sku: '', barcode: '', baseUnit: 'PIECE' })
  }, [open, variant, reset])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={variant ? `Edit ${product.name} – ${variant.name}` : `Add variant to ${product.name}`} description="SKU and barcode must be real values — nothing is generated">
        <form onSubmit={handleSubmit(onSave)} className="space-y-3">
          <Field label="Name" required error={errors.name?.message}><Input {...register('name')} placeholder="e.g. 500 ml pouch" /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="SKU" required error={errors.sku?.message}><Input {...register('sku')} className="font-mono" /></Field>
            <Field label="Base unit">
              <Controller control={control} name="baseUnit" render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange} options={[
                  { value: 'PIECE', label: 'Piece' }, { value: 'GRAM', label: 'Gram' }, { value: 'MILLILITRE', label: 'Millilitre' },
                ]} />
              )} />
            </Field>
          </div>
          <Field label="Barcode" error={errors.barcode?.message}><Input {...register('barcode')} className="font-mono" placeholder="EAN/UPC" /></Field>
          {serverError && <p className="rounded-lg bg-destructive-soft px-3 py-2 text-xs font-semibold text-destructive">{serverError}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="secondary" size="md" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="primary" size="md"><Save className="h-4 w-4" /> {variant ? 'Save variant' : 'Add variant'}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/* ── Add/Edit product dialog ───────────────────────────────── */
const productSchema = z.object({
  name: z.string().min(2, 'Product name is required'),
  categoryId: z.string().min(1, 'Pick a category'),
  brandId: z.string(),
  description: z.string().min(1, 'Description is required'),
  hsnCode: z.string().max(32),
  gstRateBps: z.coerce.number({ invalid_type_error: 'GST must be a number' }).int().min(0).max(10000),
  perishable: z.boolean(),
  expiryTracking: z.boolean(),
})
type ProductFormValues = z.infer<typeof productSchema>

function ProductFormDialog({ open, onOpenChange, initial, categories, brands, serverError, onSubmit }: {
  open: boolean
  onOpenChange: (v: boolean) => void
  initial: Product | null
  categories: Array<{ id: string; name: string }>
  brands: Array<{ id: string; name: string }>
  serverError: string | null
  onSubmit: (values: ProductFormValues) => void
}) {
  const { register, handleSubmit, control, reset, formState: { errors } } = useForm<ProductFormValues>({
    resolver: zodResolver(productSchema),
    defaultValues: { name: '', categoryId: '', brandId: '', description: '', hsnCode: '', gstRateBps: 0, perishable: true, expiryTracking: true },
  })
  useEffect(() => {
    if (open) {
      reset(initial
        ? { name: initial.name, categoryId: initial.categoryId, brandId: initial.brandId ?? '', description: initial.description, hsnCode: initial.hsnCode ?? '', gstRateBps: initial.gstRateBps ?? 0, perishable: initial.perishable, expiryTracking: initial.expiryTracking }
        : { name: '', categoryId: '', brandId: '', description: '', hsnCode: '', gstRateBps: 0, perishable: true, expiryTracking: true })
    }
  }, [open, initial, reset])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={initial ? `Edit ${initial.name}` : 'Add product'} wide description="Catalog entry — GST is entered in basis points (5% = 500)">
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-3">
          <Field label="Name" required error={errors.name?.message}><Input {...register('name')} placeholder="e.g. Organic Cow Milk" /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Category" required error={errors.categoryId?.message}>
              <Controller control={control} name="categoryId" render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange} options={categories.map((c) => ({ value: c.id, label: c.name }))} placeholder="Pick category" />
              )} />
            </Field>
            <Field label="Brand">
              <Controller control={control} name="brandId" render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange} options={[{ value: '', label: 'No brand' }, ...brands.map((b) => ({ value: b.id, label: b.name }))]} />
              )} />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="HSN code" error={errors.hsnCode?.message}><Input {...register('hsnCode')} className="font-mono" /></Field>
            <Field label="GST rate (bps)" required error={errors.gstRateBps?.message} hint="500 = 5%"><Input type="number" {...register('gstRateBps')} /></Field>
          </div>
          <Field label="Description" required error={errors.description?.message}><Textarea {...register('description')} placeholder="Short customer-facing description" /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Controller control={control} name="perishable" render={({ field }) => (
              <div className="flex items-center justify-between rounded-xl border border-border bg-muted/40 px-4 py-3">
                <div><Label className="mb-0">Perishable</Label><p className="text-xs text-muted-foreground">Needs cold-chain handling</p></div>
                <Switch checked={field.value} onCheckedChange={field.onChange} />
              </div>
            )} />
            <Controller control={control} name="expiryTracking" render={({ field }) => (
              <div className="flex items-center justify-between rounded-xl border border-border bg-muted/40 px-4 py-3">
                <div><Label className="mb-0">Expiry tracking</Label><p className="text-xs text-muted-foreground">FEFO batches and shelf-life policy</p></div>
                <Switch checked={field.value} onCheckedChange={field.onChange} />
              </div>
            )} />
          </div>
          {serverError && <p className="rounded-lg bg-destructive-soft px-3 py-2 text-xs font-semibold text-destructive">{serverError}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="secondary" size="md" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="primary" size="md"><Save className="h-4 w-4" /> {initial ? 'Save product' : 'Create product'}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/* ── Product detail drawer: variants + store pricing ───────── */
/** Publish checklist mirroring server assertPublishable + first missing step. */
function publishChecklist(product: Product, variants: Variant[], imageCount: number, allowedGstBps?: number[]): Array<{ label: string; ok: boolean }> {
  return [
    { label: 'At least one live variant', ok: variants.length > 0 },
    { label: 'At least one registered product photo', ok: imageCount > 0 },
    { label: 'Live category', ok: !!product.categoryId },
    { label: 'HSN code set', ok: !!(product.hsnCode ?? '').trim() },
    // When the server config is loaded, check against its allowed rates;
    // otherwise only "a rate is set" can be stated client-side.
    { label: 'GST rate set (allowed rate)', ok: product.gstRateBps != null && (!allowedGstBps || allowedGstBps.includes(product.gstRateBps)) },
    { label: 'Expiry tracking for perishables', ok: !product.perishable || product.expiryTracking },
  ]
}
function nextStepFor(checks: Array<{ label: string; ok: boolean }>): string {
  const missing = checks.find((c) => !c.ok)
  if (!missing) return 'Ready to publish — use Publish from the product menu.'
  if (missing.label.includes('variant')) return 'Next: add a variant for this product.'
  if (missing.label.includes('photo')) return 'Next: upload a product photo below.'
  if (missing.label.includes('category')) return 'Next: assign a live category.'
  if (missing.label.includes('GST')) return 'Next: set an allowed GST rate on this product (Edit product).'
  if (missing.label.includes('HSN')) return 'Next: set the HSN code on this product (Edit product).'
  if (missing.label.includes('Expiry')) return 'Next: turn on expiry tracking for this perishable product (Edit product).'
  return 'Next: set the HSN code, GST rate and expiry tracking on the product.'
}

/* ── Product photos (target → upload → register, read back) ── */
interface PhotoDraft { target: CatalogMediaTarget; uploaded: boolean }
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp']
function photoContentType(file: File): string | null {
  if (PHOTO_TYPES.includes(file.type)) return file.type
  if (file.type) return null
  const name = file.name.toLowerCase()
  if (name.endsWith('.png')) return 'image/png'
  if (name.endsWith('.webp')) return 'image/webp'
  if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg'
  return null
}

function ProductPhotos({ productId, published, onSaved }: {
  productId: string
  published: boolean
  onSaved: (message: string) => void
}) {
  const qc = useQueryClient()
  const imagesQ = useQuery({ queryKey: ['product-images', productId], queryFn: () => listProductImages(productId) })
  const [file, setFile] = useState<File | null>(null)
  const [draft, setDraft] = useState<PhotoDraft | null>(null)
  const [phase, setPhase] = useState<'idle' | 'uploading' | 'registering' | 'done' | 'error'>('idle')
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState('')
  const [collectionBusy, setCollectionBusy] = useState<string | null>(null)
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])
  const images: ProductImages | undefined = imagesQ.data
  const busy = phase === 'uploading' || phase === 'registering'
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['product-images', productId] }) }

  const finish = (message: string) => {
    setDraft(null); setProgress(null); setFile(null); setPreview(''); setError('')
    setPhase('done'); refresh(); onSaved(message); toast.success(message)
  }
  /** True when the draft media is already attached (lost-response reconcile). */
  const reconcile = async (mediaId: string): Promise<boolean> => {
    try {
      const listed = await listProductImages(productId)
      return listed.items.some((i) => i.mediaId === mediaId)
    } catch { return false }
  }
  const newTarget = async (f: File, contentType: string): Promise<PhotoDraft> => {
    const target = await createCatalogMediaTarget('PRODUCT_IMAGE', contentType, f.size)
    const d = { target, uploaded: false }
    setDraft(d)
    return d
  }
  const putToTarget = async (d: PhotoDraft, f: File) => {
    setPhase('uploading'); setProgress(0)
    await uploadToTarget(d.target, f, (fraction) => setProgress(Math.round(fraction * 100)))
    const done = { ...d, uploaded: true }
    setDraft(done)
    return done
  }

  const upload = async () => {
    if (!file || busy) return
    const contentType = photoContentType(file)
    if (!contentType) {
      setError('Only JPEG, PNG or WebP photos can be uploaded.'); setPhase('error'); return
    }
    setError('')
    try {
      let current = draft
      // Retry after a lost/failed registration response: reconcile against
      // the attached media BEFORE creating another upload, then register
      // the same draft again. Only an expired/consumed draft
      // (MEDIA_NOT_FOUND) falls through to a fresh target.
      if (current?.uploaded) {
        if (await reconcile(current.target.mediaId)) {
          finish('Photo registered (reconciled after a lost response)')
          return
        }
        setPhase('registering')
        try {
          await registerCatalogMedia(current.target.mediaId, productId)
          finish('Photo uploaded')
          return
        } catch (e) {
          if (!isMediaNotFound(e)) throw e
          current = null; setDraft(null)
        }
      }
      if (!current) current = await newTarget(file, contentType)
      if (!current.uploaded) {
        // A target the server stamped with a past expiry (kept across a
        // retry while the admin was away) is replaced before any bytes are
        // sent; targets without a stamp rely on the 403/410 path below.
        const expiresAt = current.target.expiresAt ? Date.parse(current.target.expiresAt) : NaN
        if (Number.isFinite(expiresAt) && expiresAt <= Date.now()) {
          current = await newTarget(file, contentType)
        }
        try {
          current = await putToTarget(current, file)
        } catch (e) {
          const status = uploadStatus(e)
          if (status !== 403 && status !== 410) throw e
          // The presigned target expired before the PUT landed: request a
          // new target and upload to it (once, to avoid a retry loop).
          current = await putToTarget(await newTarget(file, contentType), file)
        }
      }
      setPhase('registering'); setProgress(null)
      try {
        await registerCatalogMedia(current.target.mediaId, productId)
      } catch (e) {
        if (await reconcile(current.target.mediaId)) {
          finish('Photo registered (reconciled after a lost response)')
          return
        }
        throw e
      }
      finish('Photo uploaded')
    } catch (e) {
      setError(catalogErrorMessage(e, 'Photo upload failed')); setPhase('error')
    }
  }

  const writeCollection = async (mediaIds: string[], busyKey: string) => {
    if (!images) return
    setCollectionBusy(busyKey); setError('')
    try {
      await replaceProductImages(productId, mediaIds, images.revision)
      refresh()
      toast.success('Product photos saved')
    } catch (e) {
      setError(catalogErrorMessage(e, 'Could not save photos'))
      refresh()
    } finally { setCollectionBusy(null) }
  }

  const onPickFile = (picked: File | null) => {
    // A different file invalidates any draft created for the previous one.
    setDraft(null); setProgress(null); setError(''); setPhase('idle')
    if (!picked) { setFile(null); setPreview(''); return }
    if (!photoContentType(picked)) {
      setFile(null); setPreview('')
      setError('Only JPEG, PNG or WebP photos can be uploaded.'); setPhase('error')
      return
    }
    setFile(picked); setPreview(URL.createObjectURL(picked))
  }

  const uploadLabel = phase === 'uploading' ? 'Uploading…' : phase === 'registering' ? 'Registering…'
    : draft?.uploaded ? 'Retry registration' : draft ? 'Retry upload' : 'Upload photo'

  return (
    <section>
      <h4 className="mb-2 text-[13px] font-bold uppercase tracking-wide text-muted-foreground">Product photos</h4>
      <div className="space-y-2">
        {(images?.items ?? []).map((im) => (
          <div key={im.mediaId} className="flex items-center gap-3 rounded-xl border border-border/70 px-3 py-2">
            <img src={im.url} alt="" className="h-12 w-12 rounded-lg object-cover" />
            <span className="font-mono text-[11px]">{im.mediaId.slice(0, 8)}… · position {im.position}</span>
            {im.position === 0 && <Badge tone="green">Primary</Badge>}
            <span className="ml-auto flex items-center gap-1">
              {im.position > 0 && (
                <Button size="sm" variant="ghost" disabled={collectionBusy !== null}
                  onClick={() => void writeCollection([im.mediaId, ...images!.items.filter((i) => i.mediaId !== im.mediaId).map((i) => i.mediaId)], im.mediaId)}>
                  Make primary
                </Button>
              )}
              <Button size="sm" variant="ghost" className="text-destructive"
                disabled={collectionBusy !== null || (published && (images?.items.length ?? 0) <= 1)}
                title={published && (images?.items.length ?? 0) <= 1 ? 'A published product must keep at least one photo' : 'Remove this photo'}
                onClick={() => void writeCollection(images!.items.filter((i) => i.mediaId !== im.mediaId).map((i) => i.mediaId), im.mediaId)}>
                Remove
              </Button>
            </span>
          </div>
        ))}
        {imagesQ.isLoading ? <p className="text-xs text-muted-foreground">Loading photos…</p> : (images?.items.length ?? 0) === 0 && <p className="text-xs text-muted-foreground">No photos yet — publishing needs at least one.</p>}
        {published && (images?.items.length ?? 0) === 1 && <p className="text-[11px] text-muted-foreground">Published products must keep at least one photo — upload a replacement before removing this one.</p>}
        <input type="file" aria-label="Product photo file" accept="image/jpeg,image/png,image/webp" onChange={(e) => onPickFile(e.target.files?.[0] ?? null)} className="w-full rounded-xl border border-input bg-card px-3 py-2 text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-primary-soft file:px-3 file:py-1.5 file:text-xs file:font-bold file:text-brand-700" />
        {preview && <img src={preview} alt="Selected photo preview" className="h-24 w-24 rounded-xl object-cover" />}
        <div className="flex items-center gap-2">
          <Button size="sm" variant="primary" disabled={!file || busy} onClick={() => void upload()}>
            {uploadLabel}
          </Button>
        </div>
        {phase === 'uploading' && (
          <div>
            <div role="progressbar" aria-label="Photo upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress ?? 0} className="h-2 w-full overflow-hidden rounded-full bg-muted">
              <div className="h-full bg-primary transition-all" style={{ width: `${progress ?? 0}%` }} />
            </div>
            <p className="mt-1 text-[11px] font-semibold text-muted-foreground">Uploading… {progress ?? 0}%</p>
          </div>
        )}
        {phase === 'registering' && <p className="text-[11px] font-semibold text-muted-foreground">Registering photo…</p>}
        {phase === 'done' && <p className="text-[11px] font-semibold text-success">Registered photo is shown after readback.</p>}
        {error && phase !== 'uploading' && phase !== 'registering' && <p role="alert" className="rounded-lg bg-destructive-soft px-3 py-2 text-xs font-semibold text-destructive">{error}{draft ? ` (draft ${draft.target.mediaId.slice(0, 8)}… kept — retry reconciles and registers the same draft; a new target is requested only if it expired)` : ''}</p>}
        <p className="text-[11px] text-muted-foreground">First photo is primary. JPEG, PNG and WebP only; the server verifies size, MIME and image signature.</p>
      </div>
    </section>
  )
}

function ProductDrawer({ product, variants, stores, variantsLoading, variantsError, retryVariants, storesLoading, storesError, retryStores, onClose, onUpdateVariant, onAddVariant, onDeleteVariant, onSetPrice, onSetAssortment, serverError }: {
  product: Product
  variants: Variant[]
  stores: Array<{ id: string; name: string }>
  variantsLoading: boolean
  variantsError: boolean
  retryVariants: () => void
  storesLoading: boolean
  storesError: boolean
  retryStores: () => void
  onClose: () => void
  onUpdateVariant: (v: Variant, values: VariantFormValues) => void
  onAddVariant: (values: VariantFormValues) => void
  onDeleteVariant: (v: Variant) => void
  onSetPrice: (variantId: string, storeId: string, sellingPaise: string, mrpPaise: string) => void
  onSetAssortment: (variantId: string, storeId: string, active: boolean) => void
  serverError: string | null
}) {
  const [editVariant, setEditVariant] = useState<Variant | null>(null)
  const [addingVariant, setAddingVariant] = useState(false)
  const [priceVariantId, setPriceVariantId] = useState(variants[0]?.id ?? '')
  const [priceStoreId, setPriceStoreId] = useState(stores[0]?.id ?? '')
  const [selling, setSelling] = useState('')
  const [mrp, setMrp] = useState('')
  const [priceNote, setPriceNote] = useState('')
  const selectedVariantId = variants.some(v => v.id === priceVariantId) ? priceVariantId : variants[0]?.id ?? ''
  const selectedVariant = variants.find(v => v.id === selectedVariantId)
  const selectedStoreId = stores.some(s => s.id === priceStoreId) ? priceStoreId : stores[0]?.id ?? ''
  const assortmentQ = useQuery({
    queryKey: ['assortment', selectedVariantId],
    queryFn: () => listAssortment(selectedVariantId),
    enabled: !!selectedVariantId,
  })
  const listedByStore = new Map((assortmentQ.data?.items ?? []).map((r) => [r.storeId, r.listed]))
  const imagesQ = useQuery({ queryKey: ['product-images', product.id], queryFn: () => listProductImages(product.id) })
  const configQ = useConfig()
  const allowedGstRaw = configQ.data?.config.catalogAllowedGstBps
  const allowedGstBps = Array.isArray(allowedGstRaw) ? allowedGstRaw.filter((n): n is number => typeof n === 'number') : undefined
  const checks = publishChecklist(product, variants, imagesQ.data?.items.length ?? 0, allowedGstBps)
  const [pendingDeleteVariant, setPendingDeleteVariant] = useState<Variant | null>(null)

  return (
    <Drawer open onOpenChange={(v) => { if (!v) onClose() }} width="lg" title={product.name} subtitle={`${product.perishable ? 'Perishable' : 'Shelf-stable'} · GST ${((product.gstRateBps ?? 0) / 100).toFixed(1)}%`}>
      <div className="space-y-5">
        {serverError && !editVariant && !addingVariant && (
          <p role="alert" className="rounded-lg bg-destructive-soft px-3 py-2 text-xs font-semibold text-destructive">{serverError}</p>
        )}
        {/* details */}
        <div className="rounded-xl border border-border/70 bg-muted/30 p-4">
          <p className="text-[13px] text-foreground/85">{product.description || 'No description yet.'}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {product.hsnCode && <Badge tone="blue">HSN {product.hsnCode}</Badge>}
            <Badge tone="violet">{product.expiryTracking ? 'Expiry tracked' : 'No expiry tracking'}</Badge>
            <Badge tone={product.published ? 'green' : 'neutral'}>{product.published ? 'Published' : 'Unpublished'}</Badge>
          </div>
        </div>

        {/* publish checklist */}
        <section className="rounded-xl border border-border/70 bg-muted/30 p-4">
          <h4 className="mb-2 text-[13px] font-bold uppercase tracking-wide text-muted-foreground">Publish checklist</h4>
          <ul className="space-y-1">
            {checks.map((c) => (
              <li key={c.label} className="flex items-center gap-2 text-[12px] font-medium">
                <span className={c.ok ? 'text-success' : 'text-muted-foreground'}>{c.ok ? '✓' : '○'}</span>
                <span className={c.ok ? '' : 'text-muted-foreground'}>{c.label}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[12px] font-bold text-brand-700 dark:text-brand-300">{nextStepFor(checks)}</p>
        </section>

        <ProductPhotos productId={product.id} published={product.published} onSaved={() => {}} />

        {/* variant list */}
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h4 className="text-[13px] font-bold uppercase tracking-wide text-muted-foreground">Variants {!variantsLoading && !variantsError && `(${variants.length})`}</h4>
            <Button size="sm" variant="outline" onClick={() => setAddingVariant(true)}><Plus className="h-3.5 w-3.5" /> Add variant</Button>
          </div>
          <div className="space-y-1.5">
            {variantsLoading ? <div role="status" aria-label="Loading variants" className="space-y-2">{[1, 2].map(i => <div key={i} className="skeleton h-12 rounded-xl" />)}</div> : variantsError ? <div role="alert" className="space-y-2 text-sm text-muted-foreground"><p>Could not load variants.</p><Button size="sm" variant="secondary" onClick={retryVariants}>Try again</Button></div> : variants.length === 0 ? <p className="rounded-xl border border-dashed border-border px-3 py-3 text-center text-xs text-muted-foreground">No variants yet</p> : variants.map((v) => (
              <div key={v.id} className="flex items-center gap-3 rounded-xl border border-border/70 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-semibold">{v.name}</p>
                  <p className="truncate font-mono text-[11px] text-muted-foreground">SKU {v.sku}{v.barcode ? ` · barcode ${v.barcode}` : ''}</p>
                </div>
                <Button size="sm" variant="ghost" onClick={() => setEditVariant(v)}><Pencil className="h-3.5 w-3.5" /> Edit</Button>
                <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setPendingDeleteVariant(v)}><Trash2 className="h-3.5 w-3.5" /> Delete</Button>
              </div>
            ))}
          </div>
        </section>

        {/* Shared price and per-store listings */}
        <section>
          <h4 className="mb-2 flex items-center gap-2 text-[13px] font-bold uppercase tracking-wide text-muted-foreground"><StoreIcon className="h-3.5 w-3.5" /> Price & store listings</h4>
          {variantsLoading || storesLoading ? <div role="status" aria-label="Loading store pricing" className="skeleton h-16 rounded-xl" /> : variantsError || storesError ? <div role="alert" className="space-y-2 text-sm text-muted-foreground"><p>Could not load listing options.</p><Button size="sm" variant="secondary" onClick={() => { if (variantsError) retryVariants(); if (storesError) retryStores() }}>Try again</Button></div> : <>
          {variants.length > 0 && (
            <div className="mb-2 w-72">
              <Select value={selectedVariantId} onValueChange={setPriceVariantId} options={variants.map((v) => ({ value: v.id, label: `${v.name} · ${v.sku}` }))} />
            </div>
          )}
          <div className="mb-3 rounded-xl border border-border/70 px-3 py-2.5">
            <p className="text-[13px] font-semibold">
              Shared price (all stores)
              {selectedVariant?.sellingPaise != null
                ? ` · Current selling ₹${paiseToRupeesString(selectedVariant.sellingPaise)} · Current MRP ₹${selectedVariant.mrpPaise != null ? paiseToRupeesString(selectedVariant.mrpPaise) : '—'}`
                : ' · Not set'}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Input type="text" inputMode="decimal" value={selling} onChange={(e) => setSelling(e.target.value)} placeholder="Selling ₹ (0 allowed)" className="h-8 w-32" />
              <Input type="text" inputMode="decimal" value={mrp} onChange={(e) => setMrp(e.target.value)} placeholder="MRP ₹" className="h-8 w-28" />
              <Select value={selectedStoreId} onValueChange={setPriceStoreId} options={stores.map((s) => ({ value: s.id, label: `Store: ${s.name}` }))} />
              <Button size="sm" variant="primary" disabled={!selectedVariantId || !selectedStoreId} onClick={() => {
                try {
                  const sP = rupeesStringToPaise(selling)
                  const mP = rupeesStringToPaise(mrp)
                  if (BigInt(sP) > BigInt(mP)) { setPriceNote('Selling price must be at most the MRP.'); return }
                  setPriceNote('')
                  onSetPrice(selectedVariantId, selectedStoreId, sP, mP)
                } catch { setPriceNote('Enter exact amounts like 99.50 (paise are exact).') }
              }}>
                <IndianRupee className="h-3.5 w-3.5" /> Set shared price
              </Button>
            </div>
            {priceNote && <p className="mt-1 text-[11px] font-semibold text-destructive">{priceNote}</p>}
            <p className="mt-1 text-[11px] text-muted-foreground">Shared across stores — the store above is the selected listing store for this write. A large change goes to approval; the result appears in Approvals.</p>
          </div>
          <div className="space-y-1.5">
            {stores.map((s) => {
              const listed = listedByStore.get(s.id) ?? false
              return (
                <div key={s.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-border/70 px-3 py-2.5">
                  <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{s.name}</span>
                  <Badge tone={listed ? 'green' : 'neutral'}>{listed ? 'Listed' : 'Withdrawn'}</Badge>
                  <Tooltip content={listed ? 'Withdraw this variant from the store' : 'List this variant at the store'}>
                    <span>
                      <Button size="sm" variant="outline" disabled={!selectedVariantId} onClick={() => onSetAssortment(selectedVariantId, s.id, !listed)}>
                        <ListChecks className="h-3.5 w-3.5" /> {listed ? 'Withdraw' : 'List'}
                      </Button>
                    </span>
                  </Tooltip>
                </div>
              )
            })}
          </div>
          </>}
        </section>
      </div>

      <VariantEditDialog
        open={!!editVariant || addingVariant}
        onOpenChange={(v) => { if (!v) { setEditVariant(null); setAddingVariant(false) } }}
        product={product}
        variant={addingVariant ? null : editVariant}
        serverError={serverError}
        onSave={(values) => {
          if (editVariant && !addingVariant) onUpdateVariant(editVariant, values)
          else onAddVariant(values)
          setEditVariant(null); setAddingVariant(false)
        }}
      />
      <ConfirmDialog
        open={!!pendingDeleteVariant}
        onOpenChange={(v) => { if (!v) setPendingDeleteVariant(null) }}
        title={pendingDeleteVariant ? `Delete variant ${pendingDeleteVariant.name}?` : ''}
        description="The variant is removed from the catalog. If the server still needs it — for example a published product would lose its last live variant — the delete is refused and the reason is shown here."
        confirmLabel="Delete variant"
        destructive
        onConfirm={() => {
          if (pendingDeleteVariant) onDeleteVariant(pendingDeleteVariant)
          setPendingDeleteVariant(null)
        }}
      />
    </Drawer>
  )
}

/* ── Category / brand manager ────────────────────────────── */
function NamedManagerDialog({ open, onOpenChange, title, rows, serverError, onAdd, onEdit, onDelete }: {
  open: boolean
  onOpenChange: (v: boolean) => void
  title: string
  rows: Array<{ id: string; name: string }>
  serverError: string | null
  onAdd: (name: string) => void
  onEdit: (id: string, name: string) => void
  onDelete: (row: { id: string; name: string }) => void
}) {
  const [name, setName] = useState('')
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null)
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null)
  const singular = title.endsWith('ies') ? `${title.slice(0, -3)}y` : title.replace(/s$/, '')
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={title} description="Deleting is blocked server-side while published products use the entry.">
        <div className="space-y-2">
          {rows.map((r) => (
            <div key={r.id} className="flex items-center gap-2 rounded-xl border border-border/70 px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{r.name}</span>
              <Button size="sm" variant="ghost" aria-label={`Rename ${r.name}`} onClick={() => { setEditing(r); setName(r.name) }}>Rename</Button>
              <Button size="sm" variant="ghost" className="text-destructive" aria-label={`Delete ${r.name}`} onClick={() => setPendingDelete(r)}>Delete</Button>
            </div>
          ))}
          {rows.length === 0 && <p className="text-xs text-muted-foreground">None yet.</p>}
        </div>
        {serverError && <p role="alert" className="mt-2 rounded-lg bg-destructive-soft px-3 py-2 text-xs font-semibold text-destructive">{serverError}</p>}
        <div className="mt-3 flex items-end gap-2">
          <div className="min-w-0 flex-1"><Field label={editing ? 'New name' : `New ${singular.toLowerCase()} name`}><Input aria-label={editing ? 'New name' : `New ${singular.toLowerCase()} name`} value={name} onChange={(e) => setName(e.target.value)} /></Field></div>
          <Button size="md" variant="primary" disabled={!name.trim()} onClick={() => {
            const n = name.trim()
            if (editing) onEdit(editing.id, n)
            else onAdd(n)
            setName(''); setEditing(null)
          }}>{editing ? 'Save' : `Add ${singular.toLowerCase()}`}</Button>
          {editing && <Button size="md" variant="secondary" onClick={() => { setEditing(null); setName('') }}>Cancel</Button>}
        </div>
        <ConfirmDialog
          open={!!pendingDelete}
          onOpenChange={(v) => { if (!v) setPendingDelete(null) }}
          title={pendingDelete ? `Delete ${singular.toLowerCase()} ${pendingDelete.name}?` : ''}
          description="If a published product still uses this entry the server refuses the delete and shows the reason here."
          confirmLabel={`Delete ${singular.toLowerCase()}`}
          destructive
          onConfirm={() => {
            if (pendingDelete) onDelete(pendingDelete)
            setPendingDelete(null)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

/* ── Search synonyms editor ──────────────────────────────── */
function SynonymsDialog({ open, onOpenChange, onSave, serverError }: {
  open: boolean
  onOpenChange: (v: boolean) => void
  onSave: (term: string, expansion: string | null) => void
  serverError: string | null
}) {
  const q = useQuery({ queryKey: ['synonyms'], queryFn: () => listSynonyms(100), enabled: open })
  const [term, setTerm] = useState('')
  const [expansion, setExpansion] = useState('')
  const [editingTerm, setEditingTerm] = useState<string | null>(null)
  const startEdit = (t: string, e: string | null) => { setEditingTerm(t); setTerm(t); setExpansion(e ?? '') }
  const cancelEdit = () => { setEditingTerm(null); setTerm(''); setExpansion('') }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Search synonyms" description="Map a search term to its expansion. Edit a row to change its expansion; delete removes the mapping.">
        <div className="space-y-2">
          {(q.data?.items ?? []).map((s) => (
            <div key={s.term} className="flex items-center gap-2 rounded-xl border border-border/70 px-3 py-2 text-[13px]">
              <span className="font-mono font-bold">{s.term}</span>
              <span className="text-muted-foreground">→</span>
              <span className="min-w-0 flex-1 truncate">{s.expansion}</span>
              <Button size="sm" variant="ghost" aria-label={`Edit synonym ${s.term}`} onClick={() => startEdit(s.term, s.expansion)}>Edit</Button>
              <Button size="sm" variant="ghost" className="text-destructive" aria-label={`Delete synonym ${s.term}`} onClick={() => onSave(s.term, null)}>Delete</Button>
            </div>
          ))}
          {q.isLoading && <p className="text-xs text-muted-foreground">Loading…</p>}
          {q.isError && (
            <div role="alert" className="space-y-2 text-sm text-muted-foreground">
              <p>Could not load synonyms.</p>
              <Button size="sm" variant="secondary" onClick={() => void q.refetch()}>Try again</Button>
            </div>
          )}
          {!q.isLoading && !q.isError && (q.data?.items.length ?? 0) === 0 && <p className="text-xs text-muted-foreground">No synonyms yet.</p>}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Field label="Term" hint={editingTerm ? 'Term is fixed while editing — delete and re-add to rename' : undefined}><Input aria-label="Synonym term" disabled={!!editingTerm} value={term} onChange={(e) => setTerm(e.target.value)} /></Field>
          <Field label="Expansion"><Input aria-label="Synonym expansion" value={expansion} onChange={(e) => setExpansion(e.target.value)} /></Field>
        </div>
        {serverError && <p role="alert" className="mt-2 rounded-lg bg-destructive-soft px-3 py-2 text-xs font-semibold text-destructive">{serverError}</p>}
        <div className="mt-3 flex justify-end gap-2">
          {editingTerm && <Button variant="secondary" size="md" onClick={cancelEdit}>Cancel edit</Button>}
          <Button variant="primary" size="md" disabled={!term.trim() || !expansion.trim()} onClick={() => { onSave(term.trim(), expansion.trim()); cancelEdit() }}>{editingTerm ? 'Update synonym' : 'Save synonym'}</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/* ── CSV import dialog (real backend flow: target → upload → dry run → approve) ── */
function CatalogImportDialog({ open, onOpenChange, stores }: {
  open: boolean
  onOpenChange: (v: boolean) => void
  stores: Array<{ id: string; name: string }>
}) {
  const [file, setFile] = useState<File | null>(null)
  const [storeId, setStoreId] = useState(stores[0]?.id ?? '')
  const [phase, setPhase] = useState<'idle' | 'uploading' | 'polling' | 'done' | 'error'>('idle')
  const [import_, setImport] = useState<CatalogImport | null>(null)
  const [error, setError] = useState('')
  const [dryRun, setDryRun] = useState(true)

  useEffect(() => {
    if (!open || !import_ || phase !== 'polling') return
    const t = setInterval(() => {
      void getCatalogImport(import_.id).then((res) => {
        setImport(res)
        if (res.status === 'COMPLETED' || res.status === 'FAILED' || res.status === 'AWAITING_APPROVAL') setPhase('done')
      }).catch(() => {})
    }, 1500)
    return () => clearInterval(t)
  }, [open, import_, phase])

  const start = async () => {
    if (!file || !storeId) return
    setPhase('uploading'); setError('')
    try {
      const target = await createCatalogMediaTarget('CATALOG_IMPORT', file.type || 'text/csv', file.size)
      await uploadToTarget(target, file)
      const { id } = await createCatalogImport(target.mediaId, storeId, dryRun)
      setImport({ id, status: 'QUEUED', dryRun, rowsTotal: 0, checkpoint: 0, errors: [], approvalId: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
      setPhase('polling')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Import could not be started')
      setPhase('error')
    }
  }

  const approve = async () => {
    if (!import_?.approvalId) return
    try {
      await approveCatalogImport(import_.approvalId)
      toast.success('Import approved — applying rows')
      setPhase('polling')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Approval failed')
    }
  }

  const statusLabel = (s: CatalogImport['status']) => s.toLowerCase().replace(/_/g, ' ')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Import catalog from CSV" description="The file uploads to private media and rows are processed server-side (dry run first)" wide>
        <div className="space-y-3">
          <Field label="Target store" required>
            <Select value={storeId} onValueChange={setStoreId} options={stores.map((s) => ({ value: s.id, label: s.name }))} />
          </Field>
          <Field label="CSV file" required hint="Headers: name, category, brand, sku, barcode, base_unit, selling_paise, mrp_paise, …">
            <input type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="w-full rounded-xl border border-input bg-card px-3 py-2 text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-primary-soft file:px-3 file:py-1.5 file:text-xs file:font-bold file:text-brand-700" />
          </Field>
          <div className="flex items-center justify-between rounded-xl border border-border bg-muted/40 px-4 py-3">
            <div><Label className="mb-0">Dry run first</Label><p className="text-xs text-muted-foreground">Validate rows without applying — approve separately</p></div>
            <Switch checked={dryRun} onCheckedChange={setDryRun} />
          </div>

          {phase === 'polling' && (
            <div className="rounded-xl border border-border bg-muted/30 p-4 text-[13px]">
              <p className="font-semibold">Import {import_?.id.slice(0, 8)}… · status <Badge tone="blue">{statusLabel(import_?.status ?? 'QUEUED')}</Badge></p>
              <p className="mt-1 text-xs text-muted-foreground">{import_?.checkpoint ?? 0}/{import_?.rowsTotal ?? 0} rows processed</p>
              <div className="mt-2 space-y-1">
                {(import_?.errors ?? []).slice(0, 5).map((e, i) => (
                  <p key={i} className="text-xs font-medium text-destructive">Row {e.row}: {e.code}</p>
                ))}
              </div>
              {(import_?.errors ?? []).length > 0 && import_ && (
                <a href={`/v1/admin/catalog/imports/${import_.id}/report`} target="_blank" rel="noreferrer" className="mt-2 inline-block text-xs font-bold text-brand-700 hover:underline dark:text-brand-300">Download error report (CSV)</a>
              )}
            </div>
          )}
          {phase === 'done' && import_?.status === 'AWAITING_APPROVAL' && (
            <div className="rounded-xl border border-amber-200 bg-warning-soft p-4 dark:border-amber-500/30">
              <p className="text-[13px] font-bold text-amber-800 dark:text-amber-200">Dry run validated — approval required</p>
              <Button size="sm" variant="primary" className="mt-2" onClick={() => void approve()}>Approve import</Button>
            </div>
          )}
          {phase === 'done' && import_?.status === 'COMPLETED' && <p className="rounded-xl bg-success-soft px-3 py-2 text-[13px] font-bold text-success">Import completed</p>}
          {phase === 'done' && import_?.status === 'FAILED' && <p className="rounded-xl bg-destructive-soft px-3 py-2 text-[13px] font-bold text-destructive">Import failed{import_?.rejectionReason ? `: ${import_.rejectionReason}` : ' — check the error report'}{import_?.rejectionReason ? ' (correct the CSV and submit a new import)' : ''}</p>}
          {error && <p className="rounded-lg bg-destructive-soft px-3 py-2 text-xs font-semibold text-destructive">{error}</p>}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="secondary" size="md" onClick={() => onOpenChange(false)}>Close</Button>
            <Button size="md" variant="primary" disabled={!file || !storeId || phase === 'uploading' || phase === 'polling'} onClick={() => void start()}>
              <FileUp className="h-4 w-4" /> {phase === 'uploading' ? 'Uploading…' : phase === 'polling' ? 'Processing…' : 'Start import'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/* ── Page ──────────────────────────────────────────────────── */
const PAGE_SIZE = 12

export function Products() {
  const container = useStagger()
  const actions = useProductActions()
  const qc = useQueryClient()
  const [serverError, setServerError] = useState<string | null>(null)

  const [search, setSearch] = useState('')
  const [cursor, setCursor] = useState<string | null>(null)
  const [cursorStack, setCursorStack] = useState<Array<string | null>>([null])

  const productsQ = useProducts(PAGE_SIZE, cursor ?? undefined)
  const variantsQ = useVariants(100)
  const categoriesQ = useCategories()
  const brandsQ = useBrands()
  const storesQ = useStores()

  const rows = productsQ.data?.items ?? []
  const variants = variantsQ.data ?? []
  const categories = categoriesQ.data ?? []
  const brands = brandsQ.data ?? []
  const stores = storesQ.data ?? []

  // client-side search over the loaded page (server list has no search param)
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return rows
    const vs = variants.filter((v) => v.sku.toLowerCase().includes(q) || v.name.toLowerCase().includes(q)).map((v) => v.productId)
    return rows.filter((p) => p.name.toLowerCase().includes(q) || vs.includes(p.id))
  }, [rows, search, variants])

  useEffect(() => {
    setCursor(null)
    setCursorStack([null])
  }, [search])

  const goNext = () => {
    const nc = productsQ.data?.nextCursor ?? null
    if (!nc) return
    setCursorStack((st) => [...st, nc]); setCursor(nc)
  }
  const goPrev = () => {
    setCursorStack((st) => {
      if (st.length <= 1) return st
      const next = st.slice(0, -1)
      setCursor(next[next.length - 1] ?? null)
      return next
    })
  }

  const [formOpen, setFormOpen] = useState(false)
  const [editingProduct, setEditingProduct] = useState<Product | null>(null)
  const [detail, setDetail] = useState<Product | null>(null)
  const [publishTarget, setPublishTarget] = useState<Product | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null)
  const [csvOpen, setCsvOpen] = useState(false)
  const [catMgrOpen, setCatMgrOpen] = useState(false)
  const [brandMgrOpen, setBrandMgrOpen] = useState(false)
  const [synOpen, setSynOpen] = useState(false)

  const detailProduct = detail ? rows.find((p) => p.id === detail.id) ?? detail : null
  // Drawer variants come straight from the server (productId filter) with the
  // global page as fallback when the drawer is closed.
  const drawerVariantsQ = useVariants(100, detailProduct?.id, !!detailProduct)
  const detailVariants = detailProduct
    ? (drawerVariantsQ.isPlaceholderData ? [] : drawerVariantsQ.data ?? [])
    : []

  const catName = (id: string) => categories.find((c) => c.id === id)?.name ?? '—'
  const brandName = (id: string | null) => (id ? brands.find((b) => b.id === id)?.name ?? '—' : 'No brand')

  return (
    <div className="space-y-5">
      <PageHeader
        title="Products &"
        titleAccent="pricing"
        subtitle="Catalog, pack sizes, store-level pricing and the approval flow for sensitive changes."
        artwork="products"
        breadcrumb={['Products']}
      />

      {/* Durable server-error banner; suppressed while a dialog/drawer that
          renders the same error inline is open, so it never shows twice. */}
      {serverError && !formOpen && !catMgrOpen && !brandMgrOpen && !synOpen && !detailProduct && (
        <p role="alert" className="rounded-xl bg-destructive-soft px-4 py-3 text-[13px] font-semibold text-destructive">{serverError}</p>
      )}

      <motion.div variants={container.container} initial="hidden" animate="show" className="space-y-4">
        <motion.section variants={container.item} className="flex flex-wrap items-center gap-2.5">
          <SearchInput value={search} onChange={setSearch} placeholder="Search by name or SKU…" className="min-w-[220px] flex-1" />
          <Button variant="primary" size="md" onClick={() => { setServerError(null); setEditingProduct(null); setFormOpen(true) }}>
            <Plus className="h-4 w-4" /> Add Product
          </Button>
          <Button variant="secondary" size="md" onClick={() => setCsvOpen(true)}>
            <FileUp className="h-4 w-4" /> CSV import
          </Button>
          <Button variant="secondary" size="md" onClick={() => { setServerError(null); setCatMgrOpen(true) }}>Categories</Button>
          <Button variant="secondary" size="md" onClick={() => { setServerError(null); setBrandMgrOpen(true) }}>Brands</Button>
          <Button variant="secondary" size="md" onClick={() => { setServerError(null); setSynOpen(true) }}>Synonyms</Button>
        </motion.section>

        <motion.section variants={container.item} className="space-y-3">
          <Card className="overflow-hidden">
            <DataTable
              keyId={(p) => p.id}
              rows={filtered}
              loading={productsQ.isLoading || productsQ.isPlaceholderData}
              error={productsQ.isError && !productsQ.data}
              onRetry={() => void productsQ.refetch()}
              onRowClick={(p) => { setServerError(null); setDetail(p) }}
              empty={<EmptyState icon={Package} title="No products match" body="Try a different search or clear the filter." />}
              columns={[
                {
                  key: 'name', header: 'Product',
                  render: (p: Product) => (
                    <div className="flex items-center gap-3">
                      <ProductTile icon={iconFor(p.id)} />
                      <div className="min-w-0">
                        <p className="truncate font-semibold">{p.name}</p>
                        <p className="truncate text-xs text-muted-foreground">{catName(p.categoryId)} · {brandName(p.brandId)}</p>
                      </div>
                    </div>
                  ),
                },
                {
                  key: 'variants', header: 'Variants',
                  render: (p: Product) => {
                    const vs = variants.filter((v) => v.productId === p.id)
                    return (
                      <div className="flex max-w-[260px] flex-wrap gap-1.5">
                        {vs.length === 0 && <span className="text-xs text-muted-foreground">—</span>}
                        {vs.map((v) => (
                          <Badge key={v.id} tone="neutral" className="max-w-full gap-1.5">
                            <span className="truncate">{v.name}</span>
                            <span className="font-mono text-[9.5px] opacity-60">{v.sku}</span>
                          </Badge>
                        ))}
                      </div>
                    )
                  },
                },
                { key: 'gst', header: 'GST', render: (p: Product) => <span className="tabular">{p.gstRateBps != null ? `${(p.gstRateBps / 100).toFixed(1)}%` : '—'}</span> },
                { key: 'perishable', header: 'Type', render: (p: Product) => <span className="text-[13px]">{p.perishable ? 'Perishable' : 'Shelf-stable'}</span> },
                { key: 'state', header: 'State', render: (p: Product) => <StatusPill status={p.published ? 'published' : 'unpublished'} /> },
                {
                  key: 'actions', header: '', align: 'right' as const,
                  render: (p: Product) => (
                    <div className="flex justify-end" onClick={(e) => e.stopPropagation()}>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button size="iconSm" variant="ghost" aria-label={`Actions for ${p.name}`}><MoreVertical className="h-4 w-4" /></Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                          <DropdownItem onSelect={() => { setServerError(null); setEditingProduct(p); setFormOpen(true) }}><Pencil className="h-3.5 w-3.5" /> Edit product</DropdownItem>
                          <DropdownItem onSelect={() => { setServerError(null); setDetail(p) }}><Package className="h-3.5 w-3.5" /> Manage variants & pricing</DropdownItem>
                          <DropdownSeparator />
                          {p.published ? (
                            <DropdownItem onSelect={() => setPublishTarget(p)}><EyeOff className="h-3.5 w-3.5" /> Unpublish</DropdownItem>
                          ) : (
                            <DropdownItem onSelect={() => setPublishTarget(p)}><Eye className="h-3.5 w-3.5" /> Publish</DropdownItem>
                          )}
                          <DropdownItem danger onSelect={() => setDeleteTarget(p)}><Trash2 className="h-3.5 w-3.5" /> Delete</DropdownItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  ),
                },
              ]}
            />
            {/* cursor pagination */}
            <div className="flex items-center justify-between gap-3 border-t border-border/60 px-4 py-3">
              <span className="text-xs text-muted-foreground">Page {cursorStack.length} of the catalog feed</span>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" disabled={cursorStack.length <= 1 || productsQ.isLoading} onClick={goPrev}>
                  <ChevronLeft className="h-3.5 w-3.5" /> Prev
                </Button>
                <Button size="sm" variant="outline" disabled={!productsQ.data?.nextCursor || productsQ.isLoading} onClick={goNext}>
                  Next <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </Card>
        </motion.section>
      </motion.div>

      {/* detail drawer */}
      {detailProduct && (
        <ProductDrawer
          key={detailProduct.id}
          product={detailProduct}
          variants={detailVariants}
          stores={stores.map((s) => ({ id: s.id, name: s.name }))}
          variantsLoading={drawerVariantsQ.isLoading || drawerVariantsQ.isPlaceholderData}
          variantsError={drawerVariantsQ.isError && !drawerVariantsQ.data}
          retryVariants={() => void drawerVariantsQ.refetch()}
          storesLoading={storesQ.isLoading || storesQ.isPlaceholderData}
          storesError={storesQ.isError && !storesQ.data}
          retryStores={() => void storesQ.refetch()}
          onClose={() => setDetail(null)}
          serverError={serverError}
          onUpdateVariant={(v, values) => actions.updateVariant(v.id, { name: values.name, productId: detailProduct.id, sku: values.sku, barcode: values.barcode || undefined, baseUnit: values.baseUnit }, `${detailProduct.name} – ${values.name}`).mutate(undefined, {
            onError: (e) => setServerError(catalogErrorMessage(e, `Could not save variant ${values.sku}`)),
            onSuccess: () => setServerError(null),
          })}
          onAddVariant={(values) => actions.addVariant({ name: values.name, productId: detailProduct.id, sku: values.sku, barcode: values.barcode || undefined, baseUnit: values.baseUnit }).mutate(undefined, {
            onError: (e) => setServerError(catalogErrorMessage(e, `Could not add variant ${values.sku}`)),
            onSuccess: () => setServerError(null),
          })}
          onDeleteVariant={(v) => actions.deleteVariant(v.id, v.sku).mutate(undefined, {
            onError: (e) => setServerError(catalogErrorMessage(e, `Could not delete variant ${v.sku}`)),
            onSuccess: () => setServerError(null),
          })}
          onSetPrice={(variantId, storeId, sellingPaise, mrpPaise) => actions.setPrice(storeId, variantId, sellingPaise, mrpPaise).mutate(undefined, {
            onError: (e) => setServerError(catalogErrorMessage(e, 'Could not save the shared price')),
            onSuccess: (res) => {
              setServerError(null)
              if (res?.approvalId) toast.info('Price change sent for approval — track it in Approvals')
              else toast.success('Shared price saved')
            },
          })}
          onSetAssortment={(variantId, storeId, active) => actions.setAssortmentActive(storeId, variantId, active).mutate(undefined, {
            onError: (e) => setServerError(catalogErrorMessage(e, 'Could not update the store listing')),
            onSuccess: () => setServerError(null),
          })}
        />
      )}

      {/* add / edit */}
      <ProductFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        initial={editingProduct}
        categories={categories}
        brands={brands}
        serverError={serverError}
        onSubmit={(v) => {
          const payload = {
            name: v.name,
            categoryId: v.categoryId,
            brandId: v.brandId || null,
            description: v.description,
            hsnCode: v.hsnCode || null,
            gstRateBps: v.gstRateBps,
            perishable: v.perishable,
            expiryTracking: v.expiryTracking,
          }
          if (editingProduct) {
            actions.updateProduct(editingProduct.id, payload, editingProduct.name).mutate(undefined, {
              onError: (e) => setServerError(catalogErrorMessage(e, `Could not save ${payload.name}`)),
              onSuccess: () => { setServerError(null); setFormOpen(false) },
            })
          } else {
            actions.addProduct(payload).mutate(undefined, {
              onError: (e) => setServerError(catalogErrorMessage(e, `Could not create ${payload.name}`)),
              // Resume the same product in the drawer: the publish checklist
              // there is the next-step guidance (variant → photo → price).
              onSuccess: (res) => {
                setServerError(null); setFormOpen(false)
                setDetail({ ...payload, id: res.id, published: false })
              },
            })
          }
        }}
      />

      {/* publish / unpublish */}
      <ConfirmDialog
        open={!!publishTarget}
        onOpenChange={(v) => { if (!v) setPublishTarget(null) }}
        title={publishTarget?.published ? `Unpublish ${publishTarget?.name}?` : `Publish ${publishTarget?.name}?`}
        description={publishTarget?.published
          ? 'The product disappears from the storefront immediately.'
          : publishTarget && !variants.some((v) => v.productId === publishTarget.id)
            ? 'This product has no variant yet — publishing will be refused until one is added. You can still try; the reason will be shown, or cancel and open “Manage variants & pricing” to follow the publish checklist.'
            : 'The product goes live on the storefront in all stores that carry it. It needs a live variant, a registered photo, a live category, an HSN code, an allowed GST rate and expiry tracking for perishables — open “Manage variants & pricing” to see the checklist.'}
        confirmLabel={publishTarget?.published ? 'Unpublish' : 'Publish'}
        destructive={publishTarget?.published}
        onConfirm={() => {
          if (publishTarget) actions.publishProduct(publishTarget.id, publishTarget.name, !publishTarget.published).mutate(undefined, {
            onError: (e) => setServerError(catalogErrorMessage(e, publishTarget.published ? `Could not unpublish ${publishTarget.name}` : `Could not publish ${publishTarget.name}`)),
            onSuccess: () => setServerError(null),
          })
          setPublishTarget(null)
        }}
      />

      {/* delete */}
      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(v) => { if (!v) setDeleteTarget(null) }}
        title={`Delete ${deleteTarget?.name}?`}
        description="The product and all its variants are removed from the catalog. Past orders keep their line items."
        confirmLabel="Delete product"
        destructive
        onConfirm={() => { if (deleteTarget) actions.deleteProduct(deleteTarget.id, deleteTarget.name).mutate(undefined, { onError: (e) => setServerError(catalogErrorMessage(e, `Could not delete ${deleteTarget.name}`)), onSuccess: () => setServerError(null) }); setDeleteTarget(null) }}
      />

      {/* CSV import (server-side) */}
      <CatalogImportDialog open={csvOpen} onOpenChange={setCsvOpen} stores={stores.map((s) => ({ id: s.id, name: s.name }))} />

      <NamedManagerDialog
        open={catMgrOpen} onOpenChange={setCatMgrOpen} title="Categories" rows={categories} serverError={serverError}
        onAdd={(name) => actions.addCategory(name).mutate(undefined, { onError: (e) => setServerError(catalogErrorMessage(e, `Could not add category ${name}`)), onSuccess: () => setServerError(null) })}
        onEdit={(id, name) => actions.updateCategory(id, name).mutate(undefined, { onError: (e) => setServerError(catalogErrorMessage(e, `Could not rename category to ${name}`)), onSuccess: () => setServerError(null) })}
        onDelete={(r) => actions.deleteCategory(r.id, r.name).mutate(undefined, { onError: (e) => setServerError(catalogErrorMessage(e, `Could not delete category ${r.name}`)), onSuccess: () => setServerError(null) })}
      />
      <NamedManagerDialog
        open={brandMgrOpen} onOpenChange={setBrandMgrOpen} title="Brands" rows={brands} serverError={serverError}
        onAdd={(name) => actions.addBrand(name).mutate(undefined, { onError: (e) => setServerError(catalogErrorMessage(e, `Could not add brand ${name}`)), onSuccess: () => setServerError(null) })}
        onEdit={(id, name) => actions.updateBrand(id, name).mutate(undefined, { onError: (e) => setServerError(catalogErrorMessage(e, `Could not rename brand to ${name}`)), onSuccess: () => setServerError(null) })}
        onDelete={(r) => actions.deleteBrand(r.id, r.name).mutate(undefined, { onError: (e) => setServerError(catalogErrorMessage(e, `Could not delete brand ${r.name}`)), onSuccess: () => setServerError(null) })}
      />
      <SynonymsDialog
        open={synOpen} onOpenChange={setSynOpen} serverError={serverError}
        onSave={(term, expansion) => actions.setSynonym(term, expansion).mutate(undefined, {
          onError: (e) => setServerError(catalogErrorMessage(e, 'Could not save the synonym')),
          // The shared mutation invalidator does not cover ['synonyms'];
          // refresh this dialog's list so saves/deletes show immediately.
          onSuccess: () => { setServerError(null); void qc.invalidateQueries({ queryKey: ['synonyms'] }) },
        })}
      />
    </div>
  )
}

export default Products

