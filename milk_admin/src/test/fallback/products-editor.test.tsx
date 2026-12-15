/**
 * FALLBACK (mocked-fetch) acceptance tests for the admin product editor:
 * category/brand CRUD, variant deletion feedback, synonym editor, product
 * photo preview/progress/retry with lost-response reconciliation, and
 * publish next-step guidance. Routes are the labeled mockServer stub plus
 * per-test stateful catalog routes installed below.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '../utils'
import { getTestState, requests, setRoute } from '../mockServer'
import { Products } from '@/pages/Products'

const catalogMocks = vi.hoisted(() => ({ uploadToTarget: vi.fn() }))
vi.mock('@/api/catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/catalog')>()
  return { ...actual, uploadToTarget: catalogMocks.uploadToTarget }
})

const { ids } = getTestState()
const page = <T,>(items: T[], nextCursor: string | null = null) => ({ items, nextCursor })
type NamedRow = { id: string; name: string }
type VariantRow = {
  id: string; name: string; productId: string; baseUnit: string; sku: string; barcode: string | null
  sellingPaise?: string | null; mrpPaise?: string | null
}
type ImageRow = { mediaId: string; url: string; position: number }

const defaultVariant: VariantRow = {
  id: ids.VARIANT_ID, name: '500 ml', productId: ids.PRODUCT_ID, baseUnit: 'MILLILITRE',
  sku: 'DD-MILK-500', barcode: '8901234567890', sellingPaise: '4000', mrpPaise: '5000',
}

function installVariants(rows: VariantRow[]) {
  let current = [...rows]
  setRoute('GET', /^\/v1\/admin\/catalog\/variants$/, ({ query }) => {
    const pid = query.get('productId')
    return page(pid ? current.filter((v) => v.productId === pid) : current)
  })
  setRoute('DELETE', /^\/v1\/admin\/catalog\/variants\/(?<id>[^/]+)$/, ({ params }) => {
    current = current.filter((v) => v.id !== params.id)
    return {}
  })
  return () => current
}

function installImages(initial: ImageRow[]) {
  let attached = [...initial]
  let revision = initial.length
  const snapshot = () => ({ items: attached, revision: String(revision) })
  setRoute('GET', /^\/v1\/admin\/catalog\/products\/[^/]+\/images$/, () => snapshot())
  setRoute('PUT', /^\/v1\/admin\/catalog\/products\/[^/]+\/images$/, ({ body }) => {
    const b = body as { mediaIds: string[]; expectedRevision: string }
    if (b.expectedRevision !== String(revision)) {
      return { status: 409, body: { code: 'CONCURRENT_MODIFICATION' } }
    }
    attached = b.mediaIds.map((mediaId, i) => ({
      mediaId,
      url: attached.find((a) => a.mediaId === mediaId)?.url ?? `/media/${mediaId}`,
      position: i,
    }))
    revision += 1
    return snapshot()
  })
  return {
    snapshot,
    attach(mediaId: string) {
      if (!attached.some((a) => a.mediaId === mediaId)) {
        attached = [...attached, { mediaId, url: `/media/${mediaId}`, position: attached.length }]
        revision += 1
      }
    },
  }
}

function installDrawerBits(variants: VariantRow[], images: { attach: (id: string) => void }) {
  installVariants(variants)
  setRoute('GET', /^\/v1\/admin\/catalog\/assortment$/, () => page([
    { storeId: ids.STORE_ID, storeName: 'Powai Store', listed: true },
    { storeId: ids.STORE2_ID, storeName: 'Colaba Store', listed: false },
  ]))
  return images
}

function installNamed(kind: 'categories' | 'brands', seed: NamedRow[], blockDeleteId?: string) {
  let rows = [...seed]
  setRoute('GET', new RegExp(`^/v1/admin/catalog/${kind}$`), () => page(rows))
  setRoute('POST', new RegExp(`^/v1/admin/catalog/${kind}$`), ({ body }) => {
    const row = { id: `${kind}-new-${rows.length + 1}`, name: (body as { name: string }).name }
    rows = [...rows, row]
    return { id: row.id }
  })
  setRoute('PUT', new RegExp(`^/v1/admin/catalog/${kind}/(?<id>[^/]+)$`), ({ params, body }) => {
    rows = rows.map((r) => (r.id === params.id ? { ...r, name: (body as { name: string }).name } : r))
    return { id: params.id }
  })
  setRoute('DELETE', new RegExp(`^/v1/admin/catalog/${kind}/(?<id>[^/]+)$`), ({ params }) => {
    if (params.id === blockDeleteId) return { status: 409, body: { code: 'CATALOG_IN_USE' } }
    rows = rows.filter((r) => r.id !== params.id)
    return {}
  })
  return () => rows
}

async function openDrawer(user: ReturnType<typeof userEvent.setup>, productName: string) {
  await user.click(await screen.findByText(productName))
  await screen.findByText('Publish checklist')
}

beforeEach(() => {
  catalogMocks.uploadToTarget.mockReset()
  catalogMocks.uploadToTarget.mockImplementation(async (_t: unknown, _f: unknown, cb?: (fraction: number) => void) => { cb?.(1) })
  // Radix Switch (product form) measures via ResizeObserver, absent in jsdom.
  vi.stubGlobal('ResizeObserver', class {
    observe() { /* noop */ }
    unobserve() { /* noop */ }
    disconnect() { /* noop */ }
  })
  // Radix Select captures/releases pointer on the trigger; jsdom lacks these.
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => undefined
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => undefined
  Object.assign(URL, {
    createObjectURL: vi.fn(() => 'blob:selected-preview'),
    revokeObjectURL: vi.fn(() => undefined),
  })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('FALLBACK: product editor — categories & brands', () => {
  it('creates and renames a category, and shows the server reason when delete is blocked', async () => {
    const user = userEvent.setup()
    installNamed('categories', [{ id: 'ca-1', name: 'Milk' }], 'ca-1')
    renderWithProviders(<Products />, { authenticated: true })

    await user.click(await screen.findByRole('button', { name: 'Categories' }))
    expect(await screen.findByText('Milk')).toBeInTheDocument()

    await user.type(screen.getByLabelText('New category name'), 'Curd')
    await user.click(screen.getByRole('button', { name: 'Add category' }))
    expect(await screen.findByText('Curd')).toBeInTheDocument()
    expect(requests.find((r) => r.method === 'POST' && r.path === '/v1/admin/catalog/categories')?.body)
      .toEqual({ name: 'Curd' })

    await user.click(screen.getByRole('button', { name: 'Rename Milk' }))
    const renameInput = screen.getByLabelText('New name')
    await user.clear(renameInput)
    await user.type(renameInput, 'Dairy Milk')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Dairy Milk')).toBeInTheDocument()
    expect(requests.find((r) => r.method === 'PUT' && r.path === '/v1/admin/catalog/categories/ca-1')?.body)
      .toEqual({ name: 'Dairy Milk' })

    await user.click(screen.getByRole('button', { name: 'Delete Dairy Milk' }))
    await user.click(await screen.findByRole('button', { name: 'Delete category' }))
    const alert = await screen.findByText(/Could not delete category Dairy Milk: this entry is used by a published product/)
    expect(alert).toBeInTheDocument()
    expect(screen.getByText('Dairy Milk')).toBeInTheDocument()
  })

  it('creates, renames and deletes a brand', async () => {
    const user = userEvent.setup()
    installNamed('brands', [{ id: 'br-1', name: 'Classic' }])
    renderWithProviders(<Products />, { authenticated: true })

    await user.click(await screen.findByRole('button', { name: 'Brands' }))
    expect(await screen.findByText('Classic')).toBeInTheDocument()

    await user.type(screen.getByLabelText('New brand name'), 'Fresh Farms')
    await user.click(screen.getByRole('button', { name: 'Add brand' }))
    expect(await screen.findByText('Fresh Farms')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Rename Fresh Farms' }))
    const renameInput = screen.getByLabelText('New name')
    await user.clear(renameInput)
    await user.type(renameInput, 'Fresh Farms Daily')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Fresh Farms Daily')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Delete Fresh Farms Daily' }))
    await user.click(await screen.findByRole('button', { name: 'Delete brand' }))
    await waitFor(() => expect(screen.queryByText('Fresh Farms Daily')).not.toBeInTheDocument())
    expect(requests.some((r) => r.method === 'DELETE' && r.path.startsWith('/v1/admin/catalog/brands/'))).toBe(true)
  })
})

describe('FALLBACK: product editor — synonyms', () => {
  it('adds, edits and deletes synonyms with the list refreshing after each save', async () => {
    const user = userEvent.setup()
    let rows = [{ term: 'dahi', expansion: 'curd' }]
    setRoute('GET', /^\/v1\/admin\/catalog\/synonyms$/, () => page(rows))
    setRoute('PUT', /^\/v1\/admin\/catalog\/synonyms$/, ({ body }) => {
      const b = body as { term: string; expansion: string | null }
      rows = b.expansion === null
        ? rows.filter((r) => r.term !== b.term)
        : [...rows.filter((r) => r.term !== b.term), { term: b.term, expansion: b.expansion }]
      return {}
    })
    renderWithProviders(<Products />, { authenticated: true })

    await user.click(await screen.findByRole('button', { name: 'Synonyms' }))
    expect(await screen.findByText('dahi')).toBeInTheDocument()

    await user.type(screen.getByLabelText('Synonym term'), 'lassi')
    await user.type(screen.getByLabelText('Synonym expansion'), 'buttermilk')
    await user.click(screen.getByRole('button', { name: 'Save synonym' }))
    expect(await screen.findByText('lassi')).toBeInTheDocument()
    expect(requests.find((r) => r.method === 'PUT' && r.path === '/v1/admin/catalog/synonyms')?.body)
      .toEqual({ term: 'lassi', expansion: 'buttermilk' })

    await user.click(screen.getByRole('button', { name: 'Edit synonym dahi' }))
    const expansion = screen.getByLabelText('Synonym expansion')
    expect((expansion as HTMLInputElement).value).toBe('curd')
    await user.clear(expansion)
    await user.type(expansion, 'plain curd')
    await user.click(screen.getByRole('button', { name: 'Update synonym' }))
    expect(await screen.findByText('plain curd')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Delete synonym lassi' }))
    await waitFor(() => expect(screen.queryByText('lassi')).not.toBeInTheDocument())
    expect(requests.some((r) => r.method === 'PUT' && JSON.stringify(r.body) === JSON.stringify({ term: 'lassi', expansion: null }))).toBe(true)
  })
})

describe('FALLBACK: product editor — variant deletion & publish guidance', () => {
  it('requires confirmation for variant deletion and shows the server dependency reason', async () => {
    const user = userEvent.setup()
    const images = installImages([])
    installDrawerBits([defaultVariant], images)
    setRoute('DELETE', /^\/v1\/admin\/catalog\/variants\/(?<id>[^/]+)$/, () => ({ status: 409, body: { code: 'PRODUCT_NOT_PUBLISHABLE' } }))
    renderWithProviders(<Products />, { authenticated: true })

    await openDrawer(user, 'Cow Milk')
    expect(await screen.findByText(/SKU DD-MILK-500/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Delete' }))
    expect(await screen.findByRole('button', { name: 'Delete variant' })).toBeInTheDocument()
    expect(requests.some((r) => r.method === 'DELETE')).toBe(false)

    await user.click(screen.getByRole('button', { name: 'Delete variant' }))
    const alert = await screen.findByText(/Could not delete variant DD-MILK-500: deleting it would leave the product not meeting the publish requirements/)
    expect(alert).toBeInTheDocument()
    expect(screen.getByText(/SKU DD-MILK-500/)).toBeInTheDocument()
    expect(requests.some((r) => r.method === 'DELETE' && r.path === `/v1/admin/catalog/variants/${ids.VARIANT_ID}`)).toBe(true)
  })

  it('recommends adding a variant first when the product has none', async () => {
    const user = userEvent.setup()
    setRoute('GET', /^\/v1\/admin\/catalog\/products$/, () => page([{
      id: 'pr-paneer', name: 'Paneer', categoryId: 'ca-1', brandId: null,
      description: 'Fresh paneer', hsnCode: '0405', gstRateBps: 500,
      perishable: true, expiryTracking: true, published: false,
    }]))
    const images = installImages([])
    installDrawerBits([], images)
    renderWithProviders(<Products />, { authenticated: true })

    await openDrawer(user, 'Paneer')
    expect(await screen.findByText('Next: add a variant for this product.')).toBeInTheDocument()
    expect(screen.getByText('At least one live variant')).toBeInTheDocument()
  })

  it('recommends uploading a photo when a variant exists but no photo is registered', async () => {
    const user = userEvent.setup()
    setRoute('GET', /^\/v1\/admin\/catalog\/products$/, () => page([{
      id: 'pr-paneer', name: 'Paneer', categoryId: 'ca-1', brandId: null,
      description: 'Fresh paneer', hsnCode: '0405', gstRateBps: 500,
      perishable: true, expiryTracking: true, published: false,
    }]))
    const images = installImages([])
    installDrawerBits([{ ...defaultVariant, id: 'vr-paneer', productId: 'pr-paneer', sku: 'DD-PANEER-200' }], images)
    renderWithProviders(<Products />, { authenticated: true })

    await openDrawer(user, 'Paneer')
    expect(await screen.findByText('Next: upload a product photo below.')).toBeInTheDocument()
  })

  it('creating a product resumes it in the drawer at the first missing publish step', async () => {
    const user = userEvent.setup()
    setRoute('POST', /^\/v1\/admin\/catalog\/products$/, () => ({ id: 'pr-new-1' }))
    const images = installImages([])
    installDrawerBits([], images)
    renderWithProviders(<Products />, { authenticated: true })

    await user.click(await screen.findByRole('button', { name: /Add Product/ }))
    await user.type(screen.getByPlaceholderText('e.g. Organic Cow Milk'), 'Organic Cow Milk')
    await user.click(screen.getAllByRole('combobox')[0])
    await user.click(await screen.findByRole('option', { name: 'Milk' }))
    await user.type(screen.getByPlaceholderText('Short customer-facing description'), 'Fresh organic cow milk')
    await user.click(screen.getByRole('button', { name: 'Create product' }))

    expect(await screen.findByText('Next: add a variant for this product.')).toBeInTheDocument()
    expect(requests.find((r) => r.method === 'POST' && r.path === '/v1/admin/catalog/products')?.body)
      .toMatchObject({ name: 'Organic Cow Milk', categoryId: 'ca-1' })
  })
})

function installPhotoFlow(registerImpl: (mediaId: string, call: number, attach: (id: string) => void) => unknown) {
  const images = installImages([])
  installDrawerBits([defaultVariant], images)
  let targets = 0
  let registers = 0
  setRoute('POST', /^\/v1\/admin\/catalog\/media\/targets$/, () => ({
    mediaId: `media-${++targets}`, url: 'https://upload.test/put', fields: { authorization: 'Bearer t' },
  }))
  setRoute('POST', /^\/v1\/admin\/catalog\/media\/(?<mediaId>[^/]+)\/register$/, ({ params }) => {
    registers += 1
    return registerImpl(params.mediaId, registers, (id) => images.attach(id))
  })
  return { images, counts: () => ({ targets, registers }) }
}

const photoFile = () => new File(['fake-jpeg-bytes'], 'milk.jpg', { type: 'image/jpeg' })

describe('FALLBACK: product editor — photos', () => {
  it('shows a local preview and upload progress, then the registered image after readback', async () => {
    const user = userEvent.setup()
    const flow = installPhotoFlow((mediaId, _call, attach) => { attach(mediaId); return {} })
    let releaseUpload: () => void = () => undefined
    catalogMocks.uploadToTarget.mockImplementation(async (_t: unknown, _f: unknown, cb?: (fraction: number) => void) => {
      cb?.(0.5)
      await new Promise<void>((resolve) => { releaseUpload = resolve })
    })
    renderWithProviders(<Products />, { authenticated: true })
    await openDrawer(user, 'Cow Milk')

    await user.upload(screen.getByLabelText('Product photo file'), photoFile())
    expect(screen.getByAltText('Selected photo preview')).toHaveAttribute('src', 'blob:selected-preview')

    await user.click(screen.getByRole('button', { name: 'Upload photo' }))
    expect(await screen.findByText('Uploading… 50%')).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'Photo upload progress' })).toHaveAttribute('aria-valuenow', '50')
    expect(flow.counts()).toEqual({ targets: 1, registers: 0 })

    releaseUpload()
    expect(await screen.findByText('Registered photo is shown after readback.')).toBeInTheDocument()
    expect(await screen.findByText('Primary')).toBeInTheDocument()
    expect(flow.counts()).toEqual({ targets: 1, registers: 1 })
    expect(catalogMocks.uploadToTarget).toHaveBeenCalledTimes(1)
    // The published product's only photo cannot be removed.
    expect(screen.getByRole('button', { name: 'Remove' })).toBeDisabled()
  })

  it('reconciles a lost registration response against attached media without a second upload', async () => {
    const user = userEvent.setup()
    const flow = installPhotoFlow((mediaId, _call, attach) => {
      attach(mediaId) // the server committed…
      return { status: 500, body: { code: 'UPSTREAM_ERROR' } } // …but the response was lost
    })
    renderWithProviders(<Products />, { authenticated: true })
    await openDrawer(user, 'Cow Milk')

    await user.upload(screen.getByLabelText('Product photo file'), photoFile())
    await user.click(screen.getByRole('button', { name: 'Upload photo' }))

    expect(await screen.findByText('Registered photo is shown after readback.')).toBeInTheDocument()
    expect(await screen.findByText('Primary')).toBeInTheDocument()
    expect(flow.counts()).toEqual({ targets: 1, registers: 1 })
    expect(catalogMocks.uploadToTarget).toHaveBeenCalledTimes(1)
  })

  it('retries registration on the same draft after a failed response (no new target or upload)', async () => {
    const user = userEvent.setup()
    const flow = installPhotoFlow((mediaId, call, attach) => {
      if (call === 1) return { status: 503, body: { code: 'STORAGE_UNAVAILABLE' } }
      attach(mediaId)
      return {}
    })
    renderWithProviders(<Products />, { authenticated: true })
    await openDrawer(user, 'Cow Milk')

    await user.upload(screen.getByLabelText('Product photo file'), photoFile())
    await user.click(screen.getByRole('button', { name: 'Upload photo' }))

    const retry = await screen.findByRole('button', { name: 'Retry registration' })
    expect(screen.getByText(/draft media-1… kept/)).toBeInTheDocument()
    await user.click(retry)

    expect(await screen.findByText('Registered photo is shown after readback.')).toBeInTheDocument()
    expect(flow.counts()).toEqual({ targets: 1, registers: 2 })
    expect(catalogMocks.uploadToTarget).toHaveBeenCalledTimes(1)
  })

  it('requests a new target only when the kept draft has expired (MEDIA_NOT_FOUND)', async () => {
    const user = userEvent.setup()
    const flow = installPhotoFlow((mediaId, call, attach) => {
      if (call <= 2) return { status: 404, body: { code: 'MEDIA_NOT_FOUND' } }
      attach(mediaId)
      return {}
    })
    renderWithProviders(<Products />, { authenticated: true })
    await openDrawer(user, 'Cow Milk')

    await user.upload(screen.getByLabelText('Product photo file'), photoFile())
    await user.click(screen.getByRole('button', { name: 'Upload photo' }))
    const retry = await screen.findByRole('button', { name: 'Retry registration' })
    await user.click(retry)

    expect(await screen.findByText('Registered photo is shown after readback.')).toBeInTheDocument()
    expect(flow.counts()).toEqual({ targets: 2, registers: 3 })
    expect(catalogMocks.uploadToTarget).toHaveBeenCalledTimes(2)
  })

  it('replaces a target whose stamped expiry has already passed before uploading', async () => {
    const user = userEvent.setup()
    const images = installImages([])
    installDrawerBits([defaultVariant], images)
    let targets = 0
    setRoute('POST', /^\/v1\/admin\/catalog\/media\/targets$/, () => {
      targets += 1
      return {
        mediaId: `media-${targets}`, url: 'https://upload.test/put', fields: { authorization: 'Bearer t' },
        expiresAt: targets === 1 ? '2000-01-01T00:00:00.000Z' : new Date(Date.now() + 60_000).toISOString(),
      }
    })
    setRoute('POST', /^\/v1\/admin\/catalog\/media\/(?<mediaId>[^/]+)\/register$/, ({ params }) => {
      images.attach(params.mediaId)
      return {}
    })
    renderWithProviders(<Products />, { authenticated: true })
    await openDrawer(user, 'Cow Milk')

    await user.upload(screen.getByLabelText('Product photo file'), photoFile())
    await user.click(screen.getByRole('button', { name: 'Upload photo' }))

    expect(await screen.findByText('Registered photo is shown after readback.')).toBeInTheDocument()
    // The expired first target was discarded without a PUT (one upload total).
    expect(targets).toBe(2)
    expect(catalogMocks.uploadToTarget).toHaveBeenCalledTimes(1)
    expect((catalogMocks.uploadToTarget.mock.calls[0]?.[0] as { mediaId: string }).mediaId).toBe('media-2')
  })

  it('makes another photo primary through the version-checked collection write', async () => {
    const user = userEvent.setup()
    const images = installImages([
      { mediaId: 'media-a', url: '/media/media-a', position: 0 },
      { mediaId: 'media-b', url: '/media/media-b', position: 1 },
    ])
    installDrawerBits([defaultVariant], images)
    renderWithProviders(<Products />, { authenticated: true })
    await openDrawer(user, 'Cow Milk')

    await user.click(await screen.findByRole('button', { name: 'Make primary' }))
    await waitFor(() => {
      const put = requests.find((r) => r.method === 'PUT' && r.path === `/v1/admin/catalog/products/${ids.PRODUCT_ID}/images`)
      expect(put?.body).toEqual({ mediaIds: ['media-b', 'media-a'], expectedRevision: '2' })
    })
    expect(images.snapshot().items[0]?.mediaId).toBe('media-b')
  })
})

describe('FALLBACK: product editor — uploadToTarget transport', () => {
  class FakeXHR {
    static status = 200
    upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null }
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    headers: Record<string, string> = {}
    open(_method: string, _url: string) { /* recorded by assertions on headers/send */ }
    setRequestHeader(name: string, value: string) { this.headers[name] = value }
    send(_body: unknown) {
      this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 })
      this.onload?.()
    }
    get status() { return FakeXHR.status }
  }

  it('reports XHR upload progress and rejects with the HTTP status on failure', async () => {
    const actual = await vi.importActual<typeof import('@/api/catalog')>('@/api/catalog')
    vi.stubGlobal('XMLHttpRequest', FakeXHR)
    const target = { mediaId: 'media-1', url: 'https://upload.test/put', fields: { authorization: 'Bearer t' } }
    const file = new File(['12345'], 'milk.jpg', { type: 'image/jpeg' })

    FakeXHR.status = 200
    const seen: number[] = []
    const progressPromise = actual.uploadToTarget(target, file, (f) => seen.push(f))
    await expect(progressPromise).resolves.toBeUndefined()
    expect(seen).toEqual([0.5, 1])

    FakeXHR.status = 403
    await expect(actual.uploadToTarget(target, file)).rejects.toMatchObject({ status: 403 })
  })
})
