import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/api/http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/http')>()
  let n = 0
  return { ...actual, newIdempotencyKey: () => `key-${++n}` }
})

import { ApiError } from '../src/api/http'
import { settleMutationKey, stableMutationKey } from '../src/api/mutation-key'

const mem = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
})

beforeEach(() => mem.clear())

describe('WC1 store mutation idempotency slot', () => {
  it('reuses the same key for the same payload while unsettled', () => {
    const a = stableMutationKey('cod-deposit:r1', { amountPaise: '500' })
    const b = stableMutationKey('cod-deposit:r1', { amountPaise: '500' })
    expect(b).toBe(a)
  })

  it('rotates when the payload changed', () => {
    const a = stableMutationKey('cod-deposit:r1', { amountPaise: '500' })
    expect(stableMutationKey('cod-deposit:r1', { amountPaise: '600' })).not.toBe(a)
  })

  it('clears on success so the next identical operation is new', () => {
    const a = stableMutationKey('cod-deposit:r1', { amountPaise: '500' })
    settleMutationKey('cod-deposit:r1')
    expect(stableMutationKey('cod-deposit:r1', { amountPaise: '500' })).not.toBe(a)
  })

  it('clears on definitive 4xx but keeps on uncertain failures', () => {
    const first = stableMutationKey('cod-deposit:r1', { amountPaise: '500' })
    settleMutationKey('cod-deposit:r1', new ApiError(409, 'CONFLICT'))
    const second = stableMutationKey('cod-deposit:r1', { amountPaise: '500' })
    expect(second).not.toBe(first)

    settleMutationKey('cod-deposit:r1', new TypeError('network'))
    expect(stableMutationKey('cod-deposit:r1', { amountPaise: '500' })).toBe(second)

    settleMutationKey('cod-deposit:r1', new ApiError(503, 'UPSTREAM'))
    expect(stableMutationKey('cod-deposit:r1', { amountPaise: '500' })).toBe(second)

    settleMutationKey('cod-deposit:r1', new ApiError(429, 'RATE_LIMITED'))
    expect(stableMutationKey('cod-deposit:r1', { amountPaise: '500' })).toBe(second)
  })

  it('rotates on a corrupt slot instead of trapping', () => {
    mem.set('@dairydirect/mutation:cod-deposit:r1', 'not-json')
    const a = stableMutationKey('cod-deposit:r1', { amountPaise: '500' })
    expect(stableMutationKey('cod-deposit:r1', { amountPaise: '500' })).toBe(a)
  })
})
