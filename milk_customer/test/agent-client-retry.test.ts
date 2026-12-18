/// <reference types="jest" />

const mockFetch = jest.fn();

jest.mock('expo/fetch', () => ({ fetch: (...args: unknown[]) => mockFetch(...args) }));
jest.mock('../src/auth/session', () => ({ accessToken: jest.fn(async () => 'token-1') }));
jest.mock('../src/api/client', () => ({
  apiBaseUrl: () => 'https://example.test',
  customerRequest: jest.fn(),
  ApiError: class ApiError extends Error {
    status: number;
    code: string;
    traceId?: string;
    constructor(statusArg: number, codeArg: string, traceIdArg?: string) {
      super(codeArg);
      this.status = statusArg;
      this.code = codeArg;
      this.traceId = traceIdArg;
    }
  },
}));

// eslint-disable-next-line import/first
import { agentClient } from '../src/agent/client';
// eslint-disable-next-line import/first
import type { AgentEvent } from '../src/agent/types';

function jsonResponse(events: AgentEvent[]) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    json: async () => ({ events }),
  };
}

const endedEvent = { event: 'run.ended', data: {} } as AgentEvent;

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

test('message send retries once after a network failure with the same clientMessageId', async () => {
  mockFetch
    .mockRejectedValueOnce(new TypeError('Network request failed'))
    .mockResolvedValueOnce(jsonResponse([endedEvent]));
  const seen: string[] = [];
  const pending = agentClient.message('thread-1', 'msg-1', 'hello', 'en', new AbortController().signal, (event) => {
    seen.push(event.event);
  });
  await jest.advanceTimersByTimeAsync(2000);
  await pending;
  expect(mockFetch).toHaveBeenCalledTimes(2);
  const firstBody = JSON.parse((mockFetch.mock.calls[0][1] as { body: string }).body);
  const secondBody = JSON.parse((mockFetch.mock.calls[1][1] as { body: string }).body);
  expect(firstBody.clientMessageId).toBe('msg-1');
  expect(secondBody.clientMessageId).toBe('msg-1');
  expect(seen).toEqual(['run.ended']);
});

test('message send does not retry an HTTP error response (server answered)', async () => {
  mockFetch.mockResolvedValueOnce({
    ok: false,
    status: 503,
    headers: { get: () => 'application/json' },
    json: async () => ({ code: 'AGENT_UNAVAILABLE', traceId: 'trace-1' }),
  });
  const pending = agentClient.message('thread-1', 'msg-2', 'hello', 'en', new AbortController().signal, () => undefined);
  await expect(pending).rejects.toMatchObject({ status: 503, code: 'AGENT_UNAVAILABLE' });
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

test('message send does not retry when the signal is aborted', async () => {
  mockFetch.mockRejectedValueOnce(new TypeError('Network request failed'));
  const abort = new AbortController();
  const pending = agentClient.message('thread-1', 'msg-3', 'hello', 'en', abort.signal, () => undefined);
  abort.abort();
  await expect(pending).rejects.toBeTruthy();
  await jest.advanceTimersByTimeAsync(2000);
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

test('abort during the retry wait rejects promptly without a second fetch', async () => {
  mockFetch.mockRejectedValueOnce(new TypeError('Network request failed'));
  const abort = new AbortController();
  let settled = false;
  const pending = agentClient.message('thread-1', 'msg-4', 'hello', 'en', abort.signal, () => undefined);
  void pending.catch(() => { settled = true; });
  await jest.advanceTimersByTimeAsync(600);
  abort.abort();
  await Promise.resolve();
  await Promise.resolve();
  expect(settled).toBe(true);
  await jest.advanceTimersByTimeAsync(2000);
  expect(mockFetch).toHaveBeenCalledTimes(1);
});
