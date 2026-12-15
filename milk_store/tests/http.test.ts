import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  apiGet,
  apiPost,
  getCsrfToken,
  setCsrfToken,
  setReauthHook,
} from '../src/api/http'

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

describe('store HTTP wrapper CSRF recovery', () => {
  let calls: RecordedCall[] = []

  beforeEach(() => {
    calls = []
    setCsrfToken('stale-token')
    setReauthHook(null)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    setCsrfToken(null)
    setReauthHook(null)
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

  it('re-authenticates once on a stale CSRF token and retries with the original body and idempotency key', async () => {
    const hook = vi.fn(async () => {
      setCsrfToken('fresh-token')
    })
    setReauthHook(hook)
    stubFetch((call) => {
      if (call.headers['x-store-csrf'] === 'fresh-token') return jsonResponse(200, { ok: true })
      return jsonResponse(403, { code: 'CSRF_TOKEN_INVALID', detail: 'stale' })
    })

    const result = await apiPost<{ ok: boolean }>('/v1/store/status', { status: 'PAUSED' }, 'idem-store-1')

    expect(result).toEqual({ ok: true })
    expect(hook).toHaveBeenCalledOnce()
    expect(getCsrfToken()).toBe('fresh-token')
    const [first, retry] = calls
    expect(calls).toHaveLength(2)
    expect(first?.headers['x-store-csrf']).toBe('stale-token')
    expect(retry?.headers['x-store-csrf']).toBe('fresh-token')
    expect(first?.headers['idempotency-key']).toBe('idem-store-1')
    expect(retry?.headers['idempotency-key']).toBe('idem-store-1')
    expect(first?.body).toEqual({ status: 'PAUSED' })
    expect(retry?.body).toEqual({ status: 'PAUSED' })
  })

  it('shares one re-authentication across concurrent stale callers', async () => {
    let resolveHook: (() => void) | null = null
    const hook = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveHook = () => {
            setCsrfToken('fresh-token')
            resolve()
          }
        }),
    )
    setReauthHook(hook)
    stubFetch((call) => {
      if (call.headers['x-store-csrf'] === 'fresh-token') return jsonResponse(200, { ok: call.path })
      return jsonResponse(403, { code: 'CSRF_TOKEN_INVALID', detail: 'stale' })
    })

    const a = apiPost<{ ok: string }>('/v1/store/a', { n: 1 })
    const b = apiPost<{ ok: string }>('/v1/store/b', { n: 2 })
    await vi.waitFor(() => expect(hook).toHaveBeenCalledOnce())
    await new Promise((r) => setTimeout(r, 0))
    expect(hook).toHaveBeenCalledOnce()

    resolveHook!()
    await expect(a).resolves.toEqual({ ok: '/v1/store/a' })
    await expect(b).resolves.toEqual({ ok: '/v1/store/b' })
    expect(hook).toHaveBeenCalledOnce()
    expect(calls).toHaveLength(4)
  })

  it('retries only once when the refreshed token is still rejected', async () => {
    const hook = vi.fn(async () => {
      setCsrfToken('fresh-token')
    })
    setReauthHook(hook)
    stubFetch(() => jsonResponse(403, { code: 'CSRF_TOKEN_INVALID', detail: 'still stale' }))

    await expect(apiPost('/v1/store/status', {})).rejects.toMatchObject({
      name: 'ApiError',
      status: 403,
      code: 'CSRF_TOKEN_INVALID',
    })
    expect(hook).toHaveBeenCalledOnce()
    expect(calls).toHaveLength(2)
  })

  it('does not re-authenticate or retry a GET that answers CSRF_TOKEN_INVALID', async () => {
    const hook = vi.fn(async () => undefined)
    setReauthHook(hook)
    stubFetch(() => jsonResponse(403, { code: 'CSRF_TOKEN_INVALID', detail: 'stale' }))

    await expect(apiGet('/v1/store/status')).rejects.toBeInstanceOf(ApiError)
    expect(hook).not.toHaveBeenCalled()
    expect(calls).toHaveLength(1)
  })

  it('re-authenticates once on an expired session response and retries', async () => {
    const hook = vi.fn(async () => {
      setCsrfToken('fresh-token')
    })
    setReauthHook(hook)
    let attempts = 0
    stubFetch(() => {
      attempts += 1
      if (attempts === 1) return jsonResponse(401, { code: 'SESSION_EXPIRED', detail: 'gone' })
      return jsonResponse(200, { ok: true })
    })

    await expect(apiPost('/v1/store/status', {})).resolves.toEqual({ ok: true })
    expect(hook).toHaveBeenCalledOnce()
    expect(calls).toHaveLength(2)
  })

  it('does not retry when re-authentication establishes no CSRF token (expired session)', async () => {
    // Mirrors bootstrapSession on a 401: it clears the token and resolves
    // without establishing a session, so the sign-in flow must see the
    // original failure instead of a doomed retry.
    const hook = vi.fn(async () => {
      setCsrfToken(null)
    })
    setReauthHook(hook)
    stubFetch(() => jsonResponse(401, { code: 'SESSION_EXPIRED', detail: 'gone' }))

    await expect(apiPost('/v1/store/status', {})).rejects.toMatchObject({
      status: 401,
      code: 'SESSION_EXPIRED',
    })
    expect(hook).toHaveBeenCalledOnce()
    expect(calls).toHaveLength(1)
  })

  it('does not re-authenticate on a non-CSRF 403', async () => {
    const hook = vi.fn(async () => undefined)
    setReauthHook(hook)
    stubFetch(() => jsonResponse(403, { code: 'FORBIDDEN', detail: 'denied' }))

    await expect(apiPost('/v1/store/status', {})).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(hook).not.toHaveBeenCalled()
    expect(calls).toHaveLength(1)
  })
})
