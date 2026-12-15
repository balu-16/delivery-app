/// <reference types="jest" />
import { riderApi } from '../src/api';

// The rider app offers locales the content API does not serve (kn); the api
// layer must normalize them so the server applies its English fallback
// instead of rejecting the request with a validation error.
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { hostUri: '192.168.1.20:8081' }, experienceUrl: '' },
}));
jest.mock('../src/auth/session', () => ({
  getAccessToken: jest.fn().mockResolvedValue('rider-token'),
  getIdToken: jest.fn(),
}));

const fetchMock = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => '[]',
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

test('unsupported rider locales are requested as English', async () => {
  await riderApi.appContent('kn');
  expect(String(fetchMock.mock.calls[0]![0])).toContain('/v1/rider/app-content?locale=en');
});

test('supported rider locales pass through unchanged', async () => {
  await riderApi.appContent('hi');
  expect(String(fetchMock.mock.calls[0]![0])).toContain('/v1/rider/app-content?locale=hi');
  await riderApi.appContent('te');
  expect(String(fetchMock.mock.calls[1]![0])).toContain('/v1/rider/app-content?locale=te');
});
