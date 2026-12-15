import { describe, expect, it } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '../utils'
import { requests, setRoute } from '../mockServer'
import { People } from '@/pages/People'

/**
 * C3 acceptance: the admin People drawer completes a whole application.
 * The mock detail is stateful — each decision mutates the document, and the
 * application flips to APPROVED/REJECTED exactly when the server rule would.
 */

const DETAIL_RE = /^\/v1\/admin\/rider-applications\/(?<id>[^/]+)$/
const REVIEW_RE = /^\/v1\/admin\/rider-documents\/(?<id>[^/]+)\/review$/

interface MockDoc {
  id: string
  type: string
  status: string
  reason: string | null
  createdAt: string
}

function seedApplication() {
  const documents: MockDoc[] = [
    { id: 'doc-licence', type: 'licence', status: 'PENDING', reason: null, createdAt: '2026-01-20T00:00:00.000Z' },
    { id: 'doc-rc', type: 'vehicle_rc', status: 'APPROVED', reason: null, createdAt: '2026-01-20T00:00:00.000Z' },
    { id: 'doc-id', type: 'id_proof', status: 'PENDING', reason: null, createdAt: '2026-01-20T00:00:00.000Z' },
    { id: 'doc-bank', type: 'bank_proof', status: 'PENDING', reason: null, createdAt: '2026-01-20T00:00:00.000Z' },
  ]
  let appStatus = 'UNDER_REVIEW'
  setRoute('GET', DETAIL_RE, () => ({
    userId: 'rd-app-1',
    status: appStatus,
    vehicleType: 'SCOOTER',
    vehicleNo: 'MH01AB1234',
    homeStoreId: 'st-11111111-1111-4111-8111-111111111111',
    requiredDocuments: ['licence', 'vehicle_rc', 'id_proof', 'bank_proof'],
    documents: documents.map((doc) => ({ ...doc })),
  }))
  setRoute('POST', REVIEW_RE, ({ params, body }) => {
    const doc = documents.find((entry) => entry.id === params.id)
    const { approved, reason } = body as { approved: boolean; reason: string }
    if (doc) {
      doc.status = approved ? 'APPROVED' : 'REJECTED'
      doc.reason = approved ? null : reason
    }
    if (!approved) appStatus = 'REJECTED'
    else if (documents.every((entry) => entry.status === 'APPROVED')) appStatus = 'APPROVED'
    return { reviewed: true }
  })
  return documents
}

async function openDrawer() {
  renderWithProviders(<People />, { authenticated: true, initialEntries: ['/?tab=riders'] })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Details' }))
  await screen.findByText('Document checklist')
  return user
}

function reviewRequests() {
  return requests.filter((r) => r.method === 'POST' && /\/rider-documents\/[^/]+\/review$/.test(r.path))
}

describe('ACCEPTANCE: People rider review completes an application', () => {
  it('approves every pending document until the application reads APPROVED with no decisions left', async () => {
    seedApplication()
    const user = await openDrawer()

    // vehicle_rc is already approved; the other three are decidable.
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Approve/ })).toHaveLength(3))

    for (let step = 0; step < 3; step += 1) {
      const approve = (await screen.findAllByRole('button', { name: /Approve/ }))[0]!
      await user.click(approve)
      // Each decision lands, then the drawer refetches the shared view.
      await waitFor(() => expect(reviewRequests()).toHaveLength(step + 1))
      await waitFor(() =>
        expect(screen.queryAllByRole('button', { name: /Approve/ })).toHaveLength(3 - step - 1),
      )
    }

    expect(reviewRequests().map((r) => r.path)).toEqual([
      '/v1/admin/rider-documents/doc-licence/review',
      '/v1/admin/rider-documents/doc-id/review',
      '/v1/admin/rider-documents/doc-bank/review',
    ])
    expect(reviewRequests().every((r) => JSON.stringify(r.body) === '{"approved":true,"reason":""}')).toBe(true)

    // Completed: no decision affordances remain and a fresh read was taken.
    expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Reject$/ })).toBeNull()
    expect(screen.getAllByText('Approved').length).toBeGreaterThan(0)
    const detailGets = requests.filter(
      (r) => r.method === 'GET' && r.path === '/v1/admin/rider-applications/rd-app-1',
    )
    expect(detailGets.length).toBeGreaterThan(3)
  })

  it('rejects with a reason and the drawer then shows the rejected state and reason', async () => {
    seedApplication()
    const user = await openDrawer()

    const rejectButtons = await screen.findAllByRole('button', { name: /Reject/ })
    await user.click(rejectButtons[0]!)
    await user.type(
      await screen.findByPlaceholderText('Why is this document being rejected?'),
      'Photo is blurry',
    )
    await user.click(await screen.findByRole('button', { name: /Reject document/ }))

    await waitFor(() => expect(reviewRequests()).toHaveLength(1))
    expect(reviewRequests()[0]?.body).toEqual({ approved: false, reason: 'Photo is blurry' })
    expect(reviewRequests()[0]?.path).toBe('/v1/admin/rider-documents/doc-licence/review')

    // After the refetch the application is rejected: the reason is visible on
    // the row and no further decisions can be taken from the admin portal.
    await waitFor(() => expect(screen.getByText('Photo is blurry')).toBeInTheDocument())
    await waitFor(() => expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull())
    expect(screen.getAllByText('Rejected').length).toBeGreaterThan(0)
  })
})
