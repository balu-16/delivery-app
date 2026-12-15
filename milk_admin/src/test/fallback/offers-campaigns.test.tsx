import { beforeAll, describe, expect, it } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '../utils'
import { requests, setRoute } from '../mockServer'
import { Offers } from '@/pages/Offers'

// Radix Select needs pointer-capture stubs under jsdom.
beforeAll(() => {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>
  proto.hasPointerCapture ??= () => false
  proto.setPointerCapture ??= () => undefined
  proto.releasePointerCapture ??= () => undefined
})

const FIRST_USER = '11111111-1111-4111-8111-111111111111'
const SECOND_USER = '22222222-2222-4222-8222-222222222222'

function stubCampaignRoutes() {
  setRoute('POST', /^\/v1\/admin\/push-campaigns\/preview$/, () => ({ devices: 42, users: 7 }))
  setRoute('GET', /^\/v1\/admin\/push-campaigns$/, () => ({
    items: [
      {
        id: 'pmc-1',
        title: 'Republic Day',
        body: 'Fresh deals!',
        kind: 'PROMOTIONAL',
        target: { mode: 'ALL', apps: ['CUSTOMER'] },
        recipients: 4,
        created_by: 'u-1',
        created_at: '2026-01-20T00:00:00.000Z',
      },
    ],
    nextCursor: null,
  }))
  // Detail shape mirrors the server: title/body/kind under `payload`,
  // per-status device counts under `results`.
  setRoute('GET', /^\/v1\/admin\/push-campaigns\/pmc-1$/, () => ({
    id: 'pmc-1',
    created_by: 'u-1',
    created_at: '2026-01-20T00:00:00.000Z',
    target: { mode: 'ALL', apps: ['CUSTOMER'] },
    payload: {
      title: 'Republic Day — live detail',
      body: 'Fresh deals!',
      kind: 'PROMOTIONAL',
      target: { mode: 'ALL', apps: ['CUSTOMER'] },
    },
    results: [
      { status: 'PENDING', devices: 1 },
      { status: 'SENT', devices: 3 },
      { status: 'SKIPPED', devices: 1 },
      { status: 'FAILED', devices: 1 },
    ],
    deliveries: [],
    nextCursor: null,
  }))
  setRoute('GET', /^\/v1\/admin\/users$/, () => ({
    users: [
      { userId: FIRST_USER, email: 'first@example.test', name: 'First User', pool: 'CUSTOMER', status: 'ACTIVE', roles: [] },
      { userId: SECOND_USER, email: 'second@example.test', name: 'Second User', pool: 'CUSTOMER', status: 'ACTIVE', roles: [] },
    ],
    nextCursor: null,
  }))
}

async function openCampaignsTab() {
  renderWithProviders(<Offers />, { authenticated: true })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: /Push campaigns/ }))
  await user.click(await screen.findByRole('button', { name: /New campaign/ }))
  const dialog = await screen.findByRole('dialog')
  return { user, dialog }
}

function dialogTextboxes(dialog: HTMLElement) {
  const boxes = within(dialog).getAllByRole('textbox')
  return { title: boxes[0]!, body: boxes[1]! }
}

function idempotencyKeyOf(index: number): string | undefined {
  const req = requests.filter((r) => r.method === 'POST' && r.path === '/v1/admin/push-campaigns')[index]
  if (!req) return undefined
  const header = Object.entries(req.headers).find(([k]) => k.toLowerCase() === 'idempotency-key')
  return header?.[1]
}

describe('FALLBACK: Offers campaign preview, stale guard and test send', () => {
  it('renders real devices/users preview counts, requires whole-app confirmation, and stales on audience change', async () => {
    stubCampaignRoutes()
    const { user, dialog } = await openCampaignsTab()
    const { title, body } = dialogTextboxes(dialog)
    await user.type(title, 'Monsoon sale')
    await user.type(body, 'Flat 10% off')

    const create = () => within(dialog).getByRole('button', { name: /Create campaign|Run preview to enable/ })
    expect(create()).toBeDisabled()

    await user.click(within(dialog).getByRole('button', { name: /^Preview$/ }))
    expect(await within(dialog).findByText('42 devices · 7 users match')).toBeInTheDocument()

    // Whole-app send still needs the explicit confirmation.
    expect(create()).toBeDisabled()
    await user.click(within(dialog).getByLabelText(/I confirm this send goes to the entire/))
    expect(create()).toBeEnabled()

    // Any audience change stales the preview and disables sending again.
    await user.click(within(dialog).getByLabelText('admin'))
    await waitFor(() => expect(create()).toBeDisabled())
    expect(within(dialog).queryByText('42 devices · 7 users match')).toBeNull()

    // A fresh preview re-arms the same prepared attempt.
    await user.click(within(dialog).getByRole('button', { name: /^Preview$/ }))
    expect(await within(dialog).findByText('42 devices · 7 users match')).toBeInTheDocument()
    await waitFor(() => expect(create()).toBeEnabled())

    // Editing the copy stales it again.
    await user.type(body, '!')
    await waitFor(() => expect(create()).toBeDisabled())
  })

  it('test send is limited to the first selected user, needs a fresh preview, and reuses one idempotency key per attempt', async () => {
    stubCampaignRoutes()
    const { user, dialog } = await openCampaignsTab()
    const { title, body } = dialogTextboxes(dialog)
    await user.type(title, 'Test push')
    await user.type(body, 'Checking the tray')

    // Switch audience mode to selected users via the Radix select trigger
    // (combobox order in the dialog: Kind, then Audience mode).
    await user.click(within(dialog).getAllByRole('combobox')[1]!)
    await user.click(await screen.findByRole('option', { name: 'Selected users' }))

    await user.click(await within(dialog).findByRole('button', { name: /First User/ }))
    await user.click(await within(dialog).findByRole('button', { name: /Second User/ }))

    const testSend = () => within(dialog).getByRole('button', { name: 'Test send' })
    // No preview yet: the stale-preview guard blocks the test send too.
    expect(testSend()).toBeDisabled()

    await user.click(within(dialog).getByRole('button', { name: /^Preview$/ }))
    expect(await within(dialog).findByText('42 devices · 7 users match')).toBeInTheDocument()
    await waitFor(() => expect(testSend()).toBeEnabled())

    await user.click(testSend())
    await waitFor(() => {
      const sent = requests.filter((r) => r.method === 'POST' && r.path === '/v1/admin/push-campaigns')
      expect(sent).toHaveLength(1)
      expect(sent[0]!.body).toMatchObject({
        target: { mode: 'USERS', apps: ['CUSTOMER'], userIds: [FIRST_USER] },
      })
    })
    const firstKey = idempotencyKeyOf(0)
    expect(firstKey).toBeTruthy()

    // Re-clicking with the unchanged attempt reuses the same key (server replays).
    await user.click(testSend())
    await waitFor(() => {
      expect(requests.filter((r) => r.method === 'POST' && r.path === '/v1/admin/push-campaigns')).toHaveLength(2)
    })
    expect(idempotencyKeyOf(1)).toBe(firstKey)

    // Editing the copy rotates the attempt: fresh preview required, new key.
    await user.type(body, '!')
    await waitFor(() => expect(testSend()).toBeDisabled())
    await user.click(within(dialog).getByRole('button', { name: /^Preview$/ }))
    await within(dialog).findByText('42 devices · 7 users match')
    await waitFor(() => expect(testSend()).toBeEnabled())
    await user.click(testSend())
    await waitFor(() => {
      expect(requests.filter((r) => r.method === 'POST' && r.path === '/v1/admin/push-campaigns')).toHaveLength(3)
    })
    expect(idempotencyKeyOf(2)).toBeTruthy()
    expect(idempotencyKeyOf(2)).not.toBe(firstKey)
  })

  it('campaign detail drawer fetches live per-status counts and shows the real title/kind', async () => {
    stubCampaignRoutes()
    renderWithProviders(<Offers />, { authenticated: true })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('tab', { name: /Push campaigns/ }))

    const row = await screen.findByText('Republic Day')
    expect(screen.getByText('promotional')).toBeInTheDocument()
    await user.click(row)

    await waitFor(() => {
      expect(requests.some((r) => r.method === 'GET' && r.path === '/v1/admin/push-campaigns/pmc-1')).toBe(true)
    })
    for (const label of ['Pending', 'Delivered', 'Skipped', 'Failed']) {
      expect(await screen.findByText(label)).toBeInTheDocument()
    }
    // Drawer prefers the fetched detail: its title, and recipients summed
    // from the per-status results (1+3+1+1), not the list row's 4.
    expect(await screen.findByText('Republic Day — live detail')).toBeInTheDocument()
    expect(screen.getByText('6')).toBeInTheDocument()
    expect(screen.getByText(/provider acceptance/)).toBeInTheDocument()
  })

  it('PLATFORM audience preview stales when the device platform changes', async () => {
    stubCampaignRoutes()
    const { user, dialog } = await openCampaignsTab()
    const { title, body } = dialogTextboxes(dialog)
    await user.type(title, 'Android only drop')
    await user.type(body, 'Web gets it later')

    await user.click(within(dialog).getAllByRole('combobox')[1]!)
    await user.click(await screen.findByRole('option', { name: 'Platform (device OS)' }))

    await user.click(within(dialog).getByRole('button', { name: /^Preview$/ }))
    expect(await within(dialog).findByText('42 devices · 7 users match')).toBeInTheDocument()
    await user.click(within(dialog).getByLabelText(/I confirm this send goes to the entire/))
    const create = () => within(dialog).getByRole('button', { name: /Create campaign|Run preview to enable/ })
    await waitFor(() => expect(create()).toBeEnabled())

    // Combobox order now: Kind, Audience mode, Platform, Click action.
    await user.click(within(dialog).getAllByRole('combobox')[2]!)
    await user.click(await screen.findByRole('option', { name: 'Web' }))
    await waitFor(() => expect(create()).toBeDisabled())
    expect(within(dialog).queryByText('42 devices · 7 users match')).toBeNull()
  })

  it('create-send rejection (no recipients / over limit) is shown inside the dialog and retry reuses the key', async () => {
    stubCampaignRoutes()
    setRoute('POST', /^\/v1\/admin\/push-campaigns$/, () => ({
      status: 400,
      body: { code: 'INVALID_INPUT', detail: 'no recipients' },
    }))
    const { user, dialog } = await openCampaignsTab()
    const { title, body } = dialogTextboxes(dialog)
    await user.type(title, 'Empty hall')
    await user.type(body, 'Nobody home')

    await user.click(within(dialog).getByRole('button', { name: /^Preview$/ }))
    expect(await within(dialog).findByText('42 devices · 7 users match')).toBeInTheDocument()
    await user.click(within(dialog).getByLabelText(/I confirm this send goes to the entire/))
    const create = within(dialog).getByRole('button', { name: /Create campaign/ })
    await waitFor(() => expect(create).toBeEnabled())
    await user.click(create)

    // The server's no-recipient / over-limit explanation appears in the
    // still-open dialog, not only behind it on the page.
    expect(await within(dialog).findByText(/no recipients, audience too large/)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: /Create campaign/ })).toBeEnabled()
    const firstKey = idempotencyKeyOf(0)
    expect(firstKey).toBeTruthy()

    // Ambiguous-result retry with the unchanged attempt reuses the key.
    await user.click(within(dialog).getByRole('button', { name: /Create campaign/ }))
    await waitFor(() => {
      expect(requests.filter((r) => r.method === 'POST' && r.path === '/v1/admin/push-campaigns')).toHaveLength(2)
    })
    expect(idempotencyKeyOf(1)).toBe(firstKey)
  })
})
