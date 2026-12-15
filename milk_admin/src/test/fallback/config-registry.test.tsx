import { describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '../utils'
import { requests, setRoute } from '../mockServer'
import { Settings } from '@/pages/Settings'
import {
  INTEGER_RANGES, PAIRS, SETTINGS,
  type ConfigSetting,
} from '@/config/configRegistry'

// Radix Select pointer-capture APIs are absent in jsdom.
if (typeof Element !== 'undefined') {
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => undefined
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => undefined
}

type AnyRecord = Record<string, unknown>

function seedValue(setting: ConfigSetting): unknown {
  switch (setting.kind) {
    case 'money': return '10000'
    case 'time': return 1260
    case 'boolean': return false
    case 'enum': return setting.options![0]
    case 'text': return '1'
    case 'stringList': return ['licence']
    case 'numberList': return [500]
    case 'codEligibility': return { minCompletedPrepaidOrders: 2 }
    case 'number': return 12
    default: {
      const range = INTEGER_RANGES[setting.key]
      if (!range) return 10
      return Math.min(Math.max(range[0], 10), range[1])
    }
  }
}

function seedConfig(overrides: AnyRecord = {}): AnyRecord {
  const config: AnyRecord = {}
  for (const s of SETTINGS) config[s.key] = seedValue(s)
  for (const pair of PAIRS) {
    if (pair.kind === 'money') { config[pair.items[0].key] = '1000'; config[pair.items[1].key] = '10000' }
    else if (pair.kind === 'number') { config[pair.items[0].key] = 1; config[pair.items[1].key] = 1000000 }
    else { config[pair.items[0].key] = 10; config[pair.items[1].key] = 60 }
  }
  config.deliveryFeeSlabs = [
    { maxOrderValuePaise: '20000', feePaise: '4000' },
    { maxOrderValuePaise: null, feePaise: '2000' },
  ]
  config.feeTaxRules = [{ appliesTo: 'DELIVERY', taxBps: 500, split: 'CGST_SGST' }]
  return { ...config, ...overrides }
}

interface ConfigServer {
  config: AnyRecord
  flags: Record<string, boolean>
  revisions: Record<string, string>
  flagRevisions: Record<string, string>
}

/** Stateful fake of GET/POST/PATCH /v1/admin/config with revision checks. */
function installConfigServer(overrides: AnyRecord = {}): ConfigServer {
  const server: ConfigServer = {
    config: seedConfig(overrides),
    flags: {
      cod_enabled: true, online_payments_enabled: false, wallet_enabled: true,
      customer_location_required: false, surge_enabled: false, agent_enabled: true,
      auto_substitution: false, reinstate_expired_orders: false,
    },
    revisions: {},
    flagRevisions: {},
  }
  for (const key of Object.keys(server.config)) server.revisions[key] = '1'
  for (const key of Object.keys(server.flags)) server.flagRevisions[key] = '1'
  const conflict = { status: 409, body: { code: 'CONCURRENT_MODIFICATION', detail: 'changed elsewhere' } }
  setRoute('GET', /^\/v1\/admin\/config$/, () => ({
    config: structuredClone(server.config),
    flags: { ...server.flags },
    configRevisions: { ...server.revisions },
    flagRevisions: { ...server.flagRevisions },
  }))
  setRoute('POST', /^\/v1\/admin\/config\/(?<key>[^/]+)$/, ({ params, body }) => {
    const b = body as { value: unknown; expectedVersion?: string }
    const current = server.revisions[params.key!] ?? '0'
    if (b.expectedVersion !== undefined && String(b.expectedVersion) !== current) return conflict
    server.config[params.key!] = b.value
    server.revisions[params.key!] = String(BigInt(current) + 1n)
    return { updated: [{ key: params.key, value: b.value, version: server.revisions[params.key!] }] }
  })
  setRoute('PATCH', /^\/v1\/admin\/config$/, ({ body }) => {
    const changes = (body as { changes: Array<{ key: string; value: unknown; expectedVersion?: string }> }).changes
    for (const change of changes) {
      const current = server.revisions[change.key] ?? '0'
      if (change.expectedVersion !== undefined && String(change.expectedVersion) !== current) return conflict
    }
    const updated = changes.map((change) => {
      const current = server.revisions[change.key] ?? '0'
      server.config[change.key] = change.value
      server.revisions[change.key] = String(BigInt(current) + 1n)
      return { key: change.key, value: change.value, version: server.revisions[change.key] }
    })
    return { updated }
  })
  setRoute('POST', /^\/v1\/admin\/feature-flags\/(?<key>[^/]+)$/, ({ params, body }) => {
    const b = body as { enabled: boolean; expectedVersion?: string }
    const current = server.flagRevisions[params.key!] ?? '0'
    if (b.expectedVersion !== undefined && String(b.expectedVersion) !== current) return conflict
    server.flags[params.key!] = b.enabled
    server.flagRevisions[params.key!] = String(BigInt(current) + 1n)
    return {}
  })
  return server
}

function rowFor(label: string): HTMLElement {
  const row = screen.getByText(label).closest('div.flex')
  if (!row) throw new Error(`row not found for ${label}`)
  return row as HTMLElement
}

async function openConfigTab(user: ReturnType<typeof userEvent.setup>) {
  renderWithProviders(<Settings />, { authenticated: true })
  await user.click(await screen.findByRole('tab', { name: 'Configuration' }))
  await screen.findByLabelText('Cash on delivery limit')
}

async function setInput(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } })
}

async function saveRow(label: string, user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(rowFor(label)).getByRole('button', { name: 'Save' }))
}

describe('portal config registry editors (Settings → Configuration)', () => {
  it('checkout group: exact paise money, COD eligibility object, promo cap, enum, fee slabs and tax rules save + reload', async () => {
    const user = userEvent.setup()
    const server = installConfigServer({
      freeDeliveryThresholdPaise: '59900',
      codEligibility: { minCompletedPrepaidOrders: 2 },
      refundDestinationPolicy: 'original_then_wallet',
      promoSpendCapBps: 10000,
    })
    await openConfigTab(user)

    // exact paise: ₹649.50 → '64950', sent with the loaded revision, then reloaded from GET
    const free = screen.getByLabelText('Free delivery from')
    expect(free).toHaveValue('599.00')
    await setInput(free, '649.50')
    await saveRow('Free delivery from', user)
    await waitFor(() => expect(server.config.freeDeliveryThresholdPaise).toBe('64950'))
    const posted = requests.find((r) => r.method === 'POST' && r.path === '/v1/admin/config/freeDeliveryThresholdPaise')
    expect(posted?.body).toEqual({ value: '64950', expectedVersion: '1' })
    await waitFor(() => expect(screen.getByLabelText('Free delivery from')).toHaveValue('649.50'))
    expect(server.revisions.freeDeliveryThresholdPaise).toBe('2')

    // COD eligibility inner count
    const cod = screen.getByLabelText('COD eligibility: completed prepaid orders')
    expect(cod).toHaveValue('2')
    await setInput(cod, '3')
    await saveRow('COD eligibility: completed prepaid orders', user)
    await waitFor(() => expect(server.config.codEligibility).toEqual({ minCompletedPrepaidOrders: 3 }))
    await waitFor(() => expect(screen.getByLabelText('COD eligibility: completed prepaid orders')).toHaveValue('3'))

    // promo cap integer (seeded at the server maximum, lowered into range)
    await setInput(screen.getByLabelText('Promo spend cap'), '9000')
    await saveRow('Promo spend cap', user)
    await waitFor(() => expect(server.config.promoSpendCapBps).toBe(9000))

    // refund destination enum
    const refundRow = rowFor('Refund destination')
    await user.click(within(refundRow).getByRole('combobox'))
    await user.click(await screen.findByRole('option', { name: 'wallet' }))
    await saveRow('Refund destination', user)
    await waitFor(() => expect(server.config.refundDestinationPolicy).toBe('wallet'))

    // delivery fee slabs: exact paise on both ceiling and fee
    await setInput(screen.getByLabelText('Delivery fee 1'), '45.00')
    await user.click(screen.getByRole('button', { name: 'Save fees' }))
    await waitFor(() => expect(server.config.deliveryFeeSlabs).toEqual([
      { maxOrderValuePaise: '20000', feePaise: '4500' },
      { maxOrderValuePaise: null, feePaise: '2000' },
    ]))
    await waitFor(() => expect(screen.getByLabelText('Delivery fee 1')).toHaveValue('45.00'))

    // fee tax rules
    await setInput(screen.getByLabelText('Tax rate 1'), '1200')
    await user.click(screen.getByRole('button', { name: 'Save tax rules' }))
    await waitFor(() => expect(server.config.feeTaxRules).toEqual([{ appliesTo: 'DELIVERY', taxBps: 1200, split: 'CGST_SGST' }]))
  }, 30000)

  it('catalog and dispatch groups: import approval count, GST list, dispatch enum, document list, widening steps, pay money and terms text save + reload', async () => {
    const user = userEvent.setup()
    const server = installConfigServer({
      catalogPriceApprovalCount: 20,
      catalogAllowedGstBps: [0, 500, 1200, 1800, 2800],
      pickingSlaMinutes: 30,
      dispatchTrigger: 'ON_PICK_START',
      requiredRiderDocuments: ['licence', 'vehicle_rc'],
      dispatchRadiusWideningStepsM: [1500, 3000, 5000],
      earningsBasePaise: '3000',
      termsVersion: '1',
    })
    await openConfigTab(user)

    await setInput(screen.getByLabelText('Import rows needing approval'), '25')
    await saveRow('Import rows needing approval', user)
    await waitFor(() => expect(server.config.catalogPriceApprovalCount).toBe(25))

    await setInput(screen.getByLabelText('Allowed GST rates'), '0, 500, 1200, 1800, 2800, 500')
    await saveRow('Allowed GST rates', user)
    await waitFor(() => expect(server.config.catalogAllowedGstBps).toEqual([0, 500, 1200, 1800, 2800, 500]))
    await waitFor(() => expect(screen.getByLabelText('Allowed GST rates')).toHaveValue('0, 500, 1200, 1800, 2800, 500'))

    await setInput(screen.getByLabelText('Picking SLA'), '45')
    await saveRow('Picking SLA', user)
    await waitFor(() => expect(server.config.pickingSlaMinutes).toBe(45))

    const triggerRow = rowFor('Dispatch trigger')
    await user.click(within(triggerRow).getByRole('combobox'))
    await user.click(await screen.findByRole('option', { name: 'ON_PACKED' }))
    await saveRow('Dispatch trigger', user)
    await waitFor(() => expect(server.config.dispatchTrigger).toBe('ON_PACKED'))

    await setInput(screen.getByLabelText('Required rider documents'), 'licence, vehicle_rc, id_proof')
    await saveRow('Required rider documents', user)
    await waitFor(() => expect(server.config.requiredRiderDocuments).toEqual(['licence', 'vehicle_rc', 'id_proof']))

    await setInput(screen.getByLabelText('Radius widening steps'), '1500, 3000, 5000, 8000')
    await saveRow('Radius widening steps', user)
    await waitFor(() => expect(server.config.dispatchRadiusWideningStepsM).toEqual([1500, 3000, 5000, 8000]))

    await setInput(screen.getByLabelText('Base delivery pay'), '32.50')
    await saveRow('Base delivery pay', user)
    await waitFor(() => expect(server.config.earningsBasePaise).toBe('3250'))
    await waitFor(() => expect(screen.getByLabelText('Base delivery pay')).toHaveValue('32.50'))

    // text versions are not integers: 'v2.1' must save (registry regression)
    await setInput(screen.getByLabelText('Terms version'), 'v2.1')
    await saveRow('Terms version', user)
    await waitFor(() => expect(server.config.termsVersion).toBe('v2.1'))
    await waitFor(() => expect(screen.getByLabelText('Terms version')).toHaveValue('v2.1'))
  }, 30000)

  it('support and referrals groups: quiet hours, boolean switches, support refund money, referral reward/expiry save + reload', async () => {
    const user = userEvent.setup()
    const server = installConfigServer({
      notificationQuietHoursStart: 1260,
      agent_proactive_nudges_enabled: false,
      supportDirectRefundLimitPaise: '0',
      referralRewardPaise: '1000',
      referralIssuanceEnabled: true,
      referralCreditExpiryMonths: 1,
    })
    await openConfigTab(user)

    const quiet = screen.getByLabelText('Quiet hours start')
    expect(quiet).toHaveValue('21:00')
    await setInput(quiet, '22:30')
    await saveRow('Quiet hours start', user)
    await waitFor(() => expect(server.config.notificationQuietHoursStart).toBe(1350))
    await waitFor(() => expect(screen.getByLabelText('Quiet hours start')).toHaveValue('22:30'))

    const nudgeRow = rowFor('Reorder reminders')
    await user.click(within(nudgeRow).getByRole('switch'))
    await saveRow('Reorder reminders', user)
    await waitFor(() => expect(server.config.agent_proactive_nudges_enabled).toBe(true))

    await setInput(screen.getByLabelText('Direct refund limit'), '100.00')
    await saveRow('Direct refund limit', user)
    await waitFor(() => expect(server.config.supportDirectRefundLimitPaise).toBe('10000'))

    await setInput(screen.getByLabelText('Referral reward'), '12.50')
    await saveRow('Referral reward', user)
    await waitFor(() => expect(server.config.referralRewardPaise).toBe('1250'))
    await waitFor(() => expect(screen.getByLabelText('Referral reward')).toHaveValue('12.50'))

    await setInput(screen.getByLabelText('Referral credit expiry'), '6')
    await saveRow('Referral credit expiry', user)
    await waitFor(() => expect(server.config.referralCreditExpiryMonths).toBe(6))

    const issuanceRow = rowFor('Referral issuance')
    await user.click(within(issuanceRow).getByRole('switch'))
    await saveRow('Referral issuance', user)
    await waitFor(() => expect(server.config.referralIssuanceEnabled).toBe(false))
  }, 30000)

  it('paired ranges: inverted ETA is rejected with no request; valid SLA pair saves atomically with both revisions', async () => {
    const user = userEvent.setup()
    const server = installConfigServer({
      etaMinMinutes: 10, etaMaxMinutes: 60,
      supportFirstResponseSlaHours: 4, supportResolutionSlaHours: 24,
    })
    await openConfigTab(user)

    const etaRow = rowFor('Minimum ETA / Maximum ETA')
    await setInput(screen.getByLabelText('Minimum ETA'), '90')
    await user.click(within(etaRow).getByRole('button', { name: 'Save' }))
    expect(await within(etaRow).findByText('The minimum ETA cannot exceed the maximum ETA.')).toBeInTheDocument()
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(0)
    expect(server.config.etaMinMinutes).toBe(10)

    const slaRow = rowFor('First support response target / Support resolution target')
    await setInput(screen.getByLabelText('First support response target'), '6')
    await setInput(screen.getByLabelText('Support resolution target'), '48')
    await user.click(within(slaRow).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(server.config.supportFirstResponseSlaHours).toBe(6))
    expect(server.config.supportResolutionSlaHours).toBe(48)
    const patch = requests.find((r) => r.method === 'PATCH' && r.path === '/v1/admin/config')
    expect(patch?.body).toEqual({
      changes: [
        { key: 'supportFirstResponseSlaHours', value: 6, expectedVersion: '1' },
        { key: 'supportResolutionSlaHours', value: 48, expectedVersion: '1' },
      ],
    })
    await waitFor(() => expect(screen.getByLabelText('Support resolution target')).toHaveValue('48'))
  }, 30000)

  it('concurrent admin edit: stale revision surfaces a conflict offer and Refresh reloads the other admin value', async () => {
    const user = userEvent.setup()
    const server = installConfigServer({ handlingFeePaise: '500' })
    await openConfigTab(user)

    // another admin saves ₹7.00 (revision 1 → 2) after this page loaded
    server.config.handlingFeePaise = '700'
    server.revisions.handlingFeePaise = '2'

    const handling = screen.getByLabelText('Handling fee')
    expect(handling).toHaveValue('5.00')
    await setInput(handling, '6.00')
    await saveRow('Handling fee', user)

    const alert = await screen.findByText(/Another admin changed this setting/)
    await user.click(within(alert).getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(screen.getByLabelText('Handling fee')).toHaveValue('7.00'))
    // our stale write never landed
    expect(server.config.handlingFeePaise).toBe('700')
  }, 30000)

  it('feature flags: online payments toggle sends its flag revision and reloads on', async () => {
    const user = userEvent.setup()
    const server = installConfigServer()
    renderWithProviders(<Settings />, { authenticated: true })
    await screen.findByText('Online payments')
    const row = rowFor('Online payments')
    const toggle = await within(row).findByRole('switch')
    await user.click(toggle)
    await waitFor(() => expect(server.flags.online_payments_enabled).toBe(true))
    const posted = requests.find((r) => r.method === 'POST' && r.path === '/v1/admin/feature-flags/online_payments_enabled')
    expect(posted?.body).toEqual({ enabled: true, expectedVersion: '1' })
    await waitFor(() => expect(within(rowFor('Online payments')).getByRole('switch')).toHaveAttribute('aria-checked', 'true'))
  }, 30000)
})
