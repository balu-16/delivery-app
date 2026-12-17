import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import { customerDetailsApi } from '../src/api/customer';
import { sendSupportMessage, supportSendError } from '../src/support/send-message';
import { ApiError } from '../src/api/client';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-crypto', () => ({CryptoDigestAlgorithm:{SHA256:'SHA256'},digestStringAsync:jest.fn(async (_algorithm:string, value:string) => `hash:${value}`),randomUUID:jest.fn(() => 'safe-key')}));
jest.mock('../src/api/customer', () => ({customerDetailsApi:{createTicket:jest.fn(),ticketMessage:jest.fn()}}));

beforeEach(async () => {await AsyncStorage.clear();jest.clearAllMocks();let n = 0;jest.mocked(Crypto.randomUUID).mockImplementation(() => `key-${++n}`);});
test('an uncertain submission survives a restart and retries with the original key', async () => {
  const create = jest.mocked(customerDetailsApi.createTicket);
  create.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce({id:'ticket'});
  await expect(sendSupportMessage('user','token','Help',null)).rejects.toThrow();
  await expect(sendSupportMessage('user','token','Help',null)).resolves.toEqual({id:'ticket'});
  expect(create.mock.calls.map(call => call[2])).toEqual(['key-1','key-1']);
  expect(await AsyncStorage.getItem('@dairydirect/support-request:user:new')).toBeNull();
});

test('WA2: edited content rotates to a fresh key instead of trapping', async () => {
  const create = jest.mocked(customerDetailsApi.createTicket);
  create.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce({id:'ticket2'});
  await expect(sendSupportMessage('user','token','Help',null)).rejects.toThrow();
  await expect(sendSupportMessage('user','token','Different message',null)).resolves.toEqual({id:'ticket2'});
  expect(create.mock.calls.map(call => call[2])).toEqual(['key-1','key-2']);
  expect(await AsyncStorage.getItem('@dairydirect/support-request:user:new')).toBeNull();
});

test('WA2: corrupt stored slot rotates instead of trapping', async () => {
  await AsyncStorage.setItem('@dairydirect/support-request:user:new', 'not-json');
  const create = jest.mocked(customerDetailsApi.createTicket);
  create.mockResolvedValueOnce({id:'ticket3'});
  await expect(sendSupportMessage('user','token','Help',null)).resolves.toEqual({id:'ticket3'});
  expect(create.mock.calls.map(call => call[2])).toEqual(['key-1']);
});

test('uncertain submissions use the checking message without leaking references', () => {
  expect(supportSendError(new TypeError('offline'))).toBe('We’re checking if your message was sent.');
  expect(supportSendError(new ApiError(503, 'UP', 'trace-9'))).toBe('We’re checking if your message was sent.');
  expect(supportSendError(new ApiError(503, 'UP', 'trace-9'))).not.toContain('trace-9');
  expect(supportSendError(new ApiError(401, 'SESSION_EXPIRED'))).toBe('Sign in again to continue.');
});
