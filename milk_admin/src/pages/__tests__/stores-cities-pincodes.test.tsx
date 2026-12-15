/**
 * B1 — Store setup: cities/zones CRUD dependency errors, pagination,
 * new-store-offline, PIN serviceability modes.
 * FALLBACK transport (mockServer stub, labeled) — same pattern as the other
 * fallback suites; no network, no real backend claim.
 */
import { describe, expect, it } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '../../test/utils'
import { requests, setRoute } from '../../test/mockServer'
import {
  createCity, createStore, deleteCity, describeCityDeleteError, fetchAllPages,
  listAllCities, updateCity,
} from '@/api/stores'
import { Stores } from '@/pages/Stores'
import { DeliveryPincodes } from '@/pages/DeliveryPincodes'

const BOUNDS = { type: 'Polygon', coordinates: [[[72.8, 19.0], [72.9, 19.0], [72.9, 19.1], [72.8, 19.0]]] }
const cityRow = (id: string, name: string) => ({ id, name, bounds: BOUNDS, zone_version: '1' })
const storeRow = (id: string, name: string, cityId: string, status = 'ONLINE') => ({
  id, name, legal_entity_id: 'le-1', city_id: cityId, status, pause_reason: null,
  hourly_capacity: 60, last_order_buffer_minutes: 30, accepts_cod: true,
  lat: 19.07, lng: 72.87, version: '1',
})
const zoneRow = (id: string, name: string, storeId: string, active = true) => ({
  id, name, store_id: storeId, priority: 1, active, version: '1',
  geometry: { type: 'Polygon', coordinates: [[[72.87, 19.07], [72.89, 19.07], [72.89, 19.09], [72.87, 19.07]]] },
})
const page = (items: unknown[], nextCursor: string | null = null) => ({ items, nextCursor })

describe('B1 pagination (mock transport)', () => {
  it('fetchAllPages follows more than five pages to exhaustion', async () => {
    let calls = 0
    const items = await fetchAllPages(async (cursor) => {
      calls += 1
      const idx = cursor ? Number(cursor.slice(1)) : 0
      return { items: [idx], nextCursor: idx < 11 ? `c${idx + 1}` : null }
    })
    expect(items).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
    expect(calls).toBe(12)
  })

  it('fetchAllPages fails loudly on a repeated cursor instead of truncating', async () => {
    await expect(fetchAllPages(async () => ({ items: [1], nextCursor: 'stuck' })))
      .rejects.toThrow(/did not advance/)
  })

  it('listAllCities reaches the seventh page', async () => {
    setRoute('GET', /^\/v1\/admin\/cities$/, ({ query }) => {
      const cursor = query.get('cursor')
      const idx = cursor ? Number(cursor.slice(1)) : 0
      return page(
        [cityRow(`ci-${idx}a`, `City ${idx}A`), cityRow(`ci-${idx}b`, `City ${idx}B`)],
        idx < 6 ? `c${idx + 1}` : null,
      )
    })
    const cities = await listAllCities(2)
    expect(cities).toHaveLength(14)
    expect(cities.at(-1)?.name).toBe('City 6B')
    expect(requests.filter((r) => r.method === 'GET' && r.path.startsWith('/v1/admin/cities')).length).toBe(7)
  })
})

describe('B1 city CRUD + dependency errors (mock transport)', () => {
  it('create/edit send name+bounds to the city endpoints', async () => {
    setRoute('POST', /^\/v1\/admin\/cities$/, () => ({ id: 'ci-new' }))
    setRoute('PATCH', /^\/v1\/admin\/cities\/(?<id>[^/]+)$/, ({ params }) => ({ id: params.id }))
    await expect(createCity('Pune', BOUNDS)).resolves.toEqual({ id: 'ci-new' })
    await expect(updateCity('ci-9', 'Pune City', BOUNDS)).resolves.toEqual({ id: 'ci-9' })
    expect(requests.find((r) => r.method === 'POST' && r.path === '/v1/admin/cities')?.body)
      .toEqual({ name: 'Pune', bounds: BOUNDS })
    expect(requests.find((r) => r.method === 'PATCH' && r.path === '/v1/admin/cities/ci-9')?.body)
      .toEqual({ name: 'Pune City', bounds: BOUNDS })
  })

  it('a 409 RESOURCE_CONFLICT delete names the stores blocking the city', async () => {
    setRoute('DELETE', /^\/v1\/admin\/cities\/(?<id>[^/]+)$/, () =>
      ({ status: 409, body: { code: 'RESOURCE_CONFLICT' } }) as never)
    const error = await deleteCity('ci-1').then(() => null, (e: unknown) => e)
    expect(error).toMatchObject({ status: 409, code: 'RESOURCE_CONFLICT' })
    expect(describeCityDeleteError(error, 'Mumbai', ['Powai Store', 'Colaba Store']))
      .toBe('Cannot delete city "Mumbai": 2 stores use this city (Powai Store, Colaba Store). Delete or move those stores first.')
    expect(describeCityDeleteError(new Error('boom'), 'Mumbai', []))
      .toBe('Could not delete city "Mumbai": boom')
  })

  it('createStore never sends a status — new stores start offline server-side', async () => {
    setRoute('POST', /^\/v1\/admin\/stores$/, () => ({ id: 'st-new' }))
    await createStore({
      name: 'New Store', legalEntityId: 'le-1', cityId: 'ci-1',
      lat: 19.07, lng: 72.87, hourlyCapacity: 60, lastOrderBufferMinutes: 30,
    })
    const body = requests.find((r) => r.method === 'POST' && r.path === '/v1/admin/stores')?.body as Record<string, unknown>
    expect(body).toMatchObject({ name: 'New Store', cityId: 'ci-1' })
    expect(body).not.toHaveProperty('status')
  })
})

describe('B1 Stores page (mock transport)', () => {
  it('search reaches a store on a later cursor page', async () => {
    setRoute('GET', /^\/v1\/admin\/stores$/, ({ query }) => (
      query.get('cursor') === 'p2'
        ? page([storeRow('st-2', 'Zzz Last Page Store', 'ci-1')])
        : page([storeRow('st-1', 'First Page Store', 'ci-1')], 'p2')
    ))
    const user = userEvent.setup()
    renderWithProviders(<Stores />, { authenticated: true })
    await screen.findByText('First Page Store')
    await user.type(screen.getByPlaceholderText('Search stores by name…'), 'Zzz')
    expect(await screen.findByText('Zzz Last Page Store')).toBeInTheDocument()
    expect(requests.filter((r) => r.method === 'GET' && r.path.startsWith('/v1/admin/stores')).length).toBeGreaterThanOrEqual(2)
  }, 15000)

  it('shows cities with no zones, warns on linked stores, and surfaces the server dependency error', async () => {
    setRoute('GET', /^\/v1\/admin\/stores$/, () => page([storeRow('st-1', 'Powai Store', 'ci-1')]))
    setRoute('GET', /^\/v1\/admin\/cities$/, () => page([
      cityRow('ci-1', 'Mumbai'),
      cityRow('ci-2', 'Emptyton'),
    ]))
    setRoute('GET', /^\/v1\/admin\/zones$/, () => page([]))
    setRoute('DELETE', /^\/v1\/admin\/cities\/(?<id>[^/]+)$/, () =>
      ({ status: 409, body: { code: 'RESOURCE_CONFLICT' } }) as never)
    const user = userEvent.setup()
    renderWithProviders(<Stores />, { authenticated: true })
    await user.click(await screen.findByRole('tab', { name: /Cities & zones/ }))
    // Cities exist and are manageable even with zero zones.
    expect(await screen.findByText('Emptyton')).toBeInTheDocument()
    expect(screen.getAllByText('No zones in this city yet.')).toHaveLength(2)
    expect(screen.getByText(/Stores: Powai Store/)).toBeInTheDocument()

    const deleteButtons = screen.getAllByRole('button', { name: /Delete/ })
    await user.click(deleteButtons[0]!)
    expect(await screen.findByText(/is used by 1 store \(Powai Store\)/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Delete city' }))
    expect(await screen.findByText(/Cannot delete city "Mumbai": 1 store uses this city \(Powai Store\)/)).toBeInTheDocument()
    expect(requests.some((r) => r.method === 'DELETE' && r.path === '/v1/admin/cities/ci-1')).toBe(true)
  }, 20000)

  it('deletes an unused city successfully', async () => {
    setRoute('GET', /^\/v1\/admin\/stores$/, () => page([storeRow('st-1', 'Powai Store', 'ci-1')]))
    setRoute('GET', /^\/v1\/admin\/cities$/, () => page([cityRow('ci-1', 'Mumbai'), cityRow('ci-2', 'Emptyton')]))
    setRoute('GET', /^\/v1\/admin\/zones$/, () => page([]))
    setRoute('DELETE', /^\/v1\/admin\/cities\/(?<id>[^/]+)$/, () => ({}))
    const user = userEvent.setup()
    renderWithProviders(<Stores />, { authenticated: true })
    await user.click(await screen.findByRole('tab', { name: /Cities & zones/ }))
    await screen.findByText('Emptyton')
    await user.click(screen.getAllByRole('button', { name: /Delete/ })[1]!)
    await user.click(screen.getByRole('button', { name: 'Delete city' }))
    await waitFor(() => expect(requests.some((r) => r.method === 'DELETE' && r.path === '/v1/admin/cities/ci-2')).toBe(true))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  }, 20000)

  it('groups inactive and orphan zones instead of hiding them', async () => {
    setRoute('GET', /^\/v1\/admin\/stores$/, () => page([storeRow('st-1', 'Powai Store', 'ci-1')]))
    setRoute('GET', /^\/v1\/admin\/cities$/, () => page([cityRow('ci-1', 'Mumbai')]))
    setRoute('GET', /^\/v1\/admin\/zones$/, () => page([
      zoneRow('zo-1', 'Dormant belt', 'st-1', false),
      zoneRow('zo-2', 'Lost-store belt', 'st-missing', true),
    ]))
    const user = userEvent.setup()
    renderWithProviders(<Stores />, { authenticated: true })
    await user.click(await screen.findByRole('tab', { name: /Cities & zones/ }))
    expect(await screen.findByText('Dormant belt')).toBeInTheDocument()
    expect(screen.getByText('Inactive')).toBeInTheDocument()
    expect(await screen.findByText('Lost-store belt')).toBeInTheDocument()
    expect(screen.getByText('Unassigned zones')).toBeInTheDocument()
  }, 20000)
})

describe('B1 DeliveryPincodes serviceability modes (mock transport)', () => {
  it('location-required mode: PIN mapping alone is not sufficient', async () => {
    setRoute('GET', /^\/v1\/admin\/config$/, () => ({ config: {}, flags: { customer_location_required: true } }))
    setRoute('GET', /^\/v1\/admin\/delivery-pincodes$/, () => [])
    renderWithProviders(<DeliveryPincodes />, { authenticated: true })
    expect(await screen.findByText(/must also confirm their location/)).toBeInTheDocument()
  })

  it('PIN-only mode: the enabled PIN mapping drives checkout alone', async () => {
    setRoute('GET', /^\/v1\/admin\/config$/, () => ({ config: {}, flags: { customer_location_required: false } }))
    setRoute('GET', /^\/v1\/admin\/delivery-pincodes$/, () => [])
    renderWithProviders(<DeliveryPincodes />, { authenticated: true })
    expect(await screen.findByText(/from the address PIN alone/)).toBeInTheDocument()
  })
})
