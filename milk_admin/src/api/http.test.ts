import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  get,
  post,
  sendIdempotent,
  setCsrfToken,
  setSessionExpiredHandler,
} from './http'

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

interface RecordedCall {
  path: string
  method: string
  headers: Record<string, string>
  body: unknown
}

const SESSION_PATH = '/v1/admin/auth/session'

describe('admin HTTP wrapper CSRF recovery', () => {
  let calls: RecordedCall[] = []
  let expiredHandler: ReturnType<typeof vi.fn>

  beforeEach(() => {
    calls = []
    expiredHandler = vi.fn()
    setCsrfToken('stale-token')
    setSessionExpiredHandler(expiredHandler)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    setCsrfToken(null)
    setSessionExpiredHandler(null)
  })

  function stubFetch(handler: (call: RecordedCall) => Response | Promise<Response>) {
    const fetchMock = vi.fn(async (path: unknown, init?: RequestInit) => {
      const call: RecordedCall = {
        path: String(path),
        method: init?.method ?? 'GET',
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      }
      calls.push(call)
      return handler(call)
    })
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  const sessionCalls = () => calls.filter((c) => c.path === SESSION_PATH)
  const mutationCalls = () => calls.filter((c) => c.path !== SESSION_PATH)

  it('refreshes the session once on a stale CSRF token and retries with the original body and idempotency key', async () => {
    stubFetch((call) => {
      if (call.path === SESSION_PATH) return jsonResponse(200, { csrfToken: 'fresh-token' })
      if (call.headers['x-admin-csrf'] === 'fresh-token') return jsonResponse(200, { ok: true })
      return jsonResponse(403, { code: 'CSRF_TOKEN_INVALID', detail: 'stale' })
    })

    const result = await sendIdempotent(
      'POST',
      '/v1/admin/approvals/approval-1/reject',
      { reason: 'no' },
      'idem-1',
    )

    expect(result).toEqual({ ok: true })
    expect(sessionCalls()).toHaveLength(1)
    expect(sessionCalls()[0]?.method).toBe('GET')
    const [first, retry] = mutationCalls()
    expect(mutationCalls()).toHaveLength(2)
    expect(first?.headers['x-admin-csrf']).toBe('stale-token')
    expect(retry?.headers['x-admin-csrf']).toBe('fresh-token')
    expect(first?.headers['Idempotency-Key']).toBe('idem-1')
    expect(retry?.headers['Idempotency-Key']).toBe('idem-1')
    expect(first?.body).toEqual({ reason: 'no' })
    expect(retry?.body).toEqual({ reason: 'no' })
    expect(expiredHandler).not.toHaveBeenCalled()
  })

  it('shares one session refresh across concurrent stale-CSRF callers', async () => {
    let resolveSession: ((res: Response) => void) | null = null
    stubFetch((call) => {
      if (call.path === SESSION_PATH) {
        return new Promise<Response>((resolve) => {
          resolveSession = resolve
        })
      }
      if (call.headers['x-admin-csrf'] === 'fresh-token') return jsonResponse(200, { ok: call.path })
      return jsonResponse(403, { code: 'CSRF_TOKEN_INVALID', detail: 'stale' })
    })

    const a = post<{ ok: string }>('/v1/admin/things/a', { n: 1 })
    const b = post<{ ok: string }>('/v1/admin/things/b', { n: 2 })
    // Let both mutations fail and both callers reach the refresh.
    await vi.waitFor(() => expect(sessionCalls()).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 0))
    expect(sessionCalls()).toHaveLength(1)

    resolveSession!(jsonResponse(200, { csrfToken: 'fresh-token' }))
    await expect(a).resolves.toEqual({ ok: '/v1/admin/things/a' })
    await expect(b).resolves.toEqual({ ok: '/v1/admin/things/b' })
    expect(sessionCalls()).toHaveLength(1)
    expect(mutationCalls()).toHaveLength(4)
  })

  it('retries only once when the refreshed token is still rejected', async () => {
    stubFetch((call) => {
      if (call.path === SESSION_PATH) return jsonResponse(200, { csrfToken: 'fresh-token' })
      return jsonResponse(403, { code: 'CSRF_TOKEN_INVALID', detail: 'still stale' })
    })

    await expect(post('/v1/admin/things', {})).rejects.toMatchObject({
      name: 'ApiError',
      status: 403,
      code: 'CSRF_TOKEN_INVALID',
    })
    expect(sessionCalls()).toHaveLength(1)
    expect(mutationCalls()).toHaveLength(2)
  })

  it('does not refresh or retry a GET that answers CSRF_TOKEN_INVALID', async () => {
    stubFetch(() => jsonResponse(403, { code: 'CSRF_TOKEN_INVALID', detail: 'stale' }))

    await expect(get('/v1/admin/search')).rejects.toBeInstanceOf(ApiError)
    expect(sessionCalls()).toHaveLength(0)
    expect(calls).toHaveLength(1)
  })

  it('does not refresh on a non-CSRF 403 and treats FORBIDDEN as a gone session', async () => {
    stubFetch(() => jsonResponse(403, { code: 'FORBIDDEN', detail: 'role revoked' }))

    await expect(post('/v1/admin/things', {})).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(sessionCalls()).toHaveLength(0)
    expect(mutationCalls()).toHaveLength(1)
    expect(expiredHandler).toHaveBeenCalledOnce()
  })

  it('routes an expired session found during refresh through the sign-in flow', async () => {
    stubFetch((call) => {
      if (call.path === SESSION_PATH) return jsonResponse(401, { code: 'SESSION_EXPIRED', detail: 'gone' })
      return jsonResponse(403, { code: 'CSRF_TOKEN_INVALID', detail: 'stale' })
    })

    await expect(post('/v1/admin/things', {})).rejects.toMatchObject({
      status: 401,
      code: 'SESSION_EXPIRED',
    })
    expect(expiredHandler).toHaveBeenCalledOnce()
    expect(sessionCalls()).toHaveLength(1)
    expect(mutationCalls()).toHaveLength(1)
  })

  it('routes an ordinary expired-session response through the sign-in flow without refreshing', async () => {
    stubFetch(() => jsonResponse(401, { code: 'SESSION_EXPIRED', detail: 'gone' }))

    await expect(post('/v1/admin/things', {})).rejects.toMatchObject({ code: 'SESSION_EXPIRED' })
    expect(expiredHandler).toHaveBeenCalledOnce()
    expect(calls).toHaveLength(1)
  })
})
