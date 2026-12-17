import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./http')>()
  let n = 0
  return { ...actual, newIdempotencyKey: () => `key-${++n}` }
})

import { ApiError } from './http'
import { idempotentCall, settleMutationKey, stableMutationKey } from './mutation-key'

const mem = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
})

beforeEach(() => mem.clear())

describe('WC2 admin mutation idempotency slot', () => {
  it('reuses the same key for the same payload while unsettled', () => {
    const a = stableMutationKey('ticket-refund-approval:a1', { approvalId: 'a1' })
    expect(stableMutationKey('ticket-refund-approval:a1', { approvalId: 'a1' })).toBe(a)
  })

  it('rotates when the payload changed', () => {
    const a = stableMutationKey('ticket-refund:t1', { amountPaise: '500', reason: 'x' })
    expect(stableMutationKey('ticket-refund:t1', { amountPaise: '600', reason: 'x' })).not.toBe(a)
  })

  it('idempotentCall settles on success and keeps on uncertain failure', async () => {
    const seen: string[] = []
    const ok = await idempotentCall('ticket-refund-approval:a1', { approvalId: 'a1' }, async (key) => {
      seen.push(key)
      return 'done'
    })
    expect(ok).toBe('done')
    // Slot cleared after success: next identical call mints a new key.
    await idempotentCall('ticket-refund-approval:a1', { approvalId: 'a1' }, async (key) => {
      seen.push(key)
      return 'done'
    })
    expect(seen[1]).not.toBe(seen[0])

    const failing = async (key: string) => {
      seen.push(key)
      throw new ApiError(503, null, null)
    }
    await expect(idempotentCall('ticket-refund-approval:a1', { approvalId: 'a1' }, failing)).rejects.toThrow()
    await expect(idempotentCall('ticket-refund-approval:a1', { approvalId: 'a1' }, failing)).rejects.toThrow()
    expect(seen[3]).toBe(seen[2])
  })

  it('clears on definitive 4xx, keeps on 408/429/network', () => {
    const first = stableMutationKey('order-refund-request:o1', { amountPaise: '500' })
    settleMutationKey('order-refund-request:o1', new ApiError(409, null, null))
    const second = stableMutationKey('order-refund-request:o1', { amountPaise: '500' })
    expect(second).not.toBe(first)

    settleMutationKey('order-refund-request:o1', new ApiError(408, null, null))
    expect(stableMutationKey('order-refund-request:o1', { amountPaise: '500' })).toBe(second)
    settleMutationKey('order-refund-request:o1', new TypeError('network'))
    expect(stableMutationKey('order-refund-request:o1', { amountPaise: '500' })).toBe(second)
  })

  it('rotates on a corrupt slot instead of trapping', () => {
    mem.set('@dairydirect/mutation:report-export', '{broken')
    const a = stableMutationKey('report-export', { kind: 'ORDERS' })
    expect(stableMutationKey('report-export', { kind: 'ORDERS' })).toBe(a)
  })
})
