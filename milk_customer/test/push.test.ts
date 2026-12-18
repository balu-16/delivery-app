/// <reference types="jest" />
import { waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as Notifications from 'expo-notifications';
import { customerDetailsApi } from '../src/api/customer';
import { disablePushNotifications, enablePushNotifications, startPushSession, unregisterPushBeforeSignOut, usePushStatus } from '../src/notifications/push';

jest.mock('expo-constants', () => ({__esModule:true,default:{appOwnership:null}}));
jest.mock('expo-secure-store', () => ({getItemAsync:jest.fn(),setItemAsync:jest.fn(),deleteItemAsync:jest.fn()}));
jest.mock('../src/auth/session', () => ({accessToken:jest.fn(async () => 'session-token')}));
jest.mock('../src/api/customer', () => ({customerDetailsApi:{registerDevice:jest.fn(),unregisterDevice:jest.fn()}}));
jest.mock('expo-notifications', () => ({
  AndroidImportance:{HIGH:4},
  setNotificationChannelAsync:jest.fn(async () => undefined),
  getPermissionsAsync:jest.fn(async () => ({granted:true,canAskAgain:true})),
  requestPermissionsAsync:jest.fn(async () => ({granted:true,canAskAgain:true})),
  getDevicePushTokenAsync:jest.fn(async () => ({type:'android',data:'a-valid-android-fcm-device-token'})),
  setNotificationHandler:jest.fn(),
  addPushTokenListener:jest.fn(() => ({remove:jest.fn()})),
  addNotificationReceivedListener:jest.fn(() => ({remove:jest.fn()})),
  addNotificationResponseReceivedListener:jest.fn(() => ({remove:jest.fn()})),
  getLastNotificationResponseAsync:jest.fn(async () => null),
  clearLastNotificationResponseAsync:jest.fn(async () => undefined),
}));

const secure = jest.mocked(SecureStore);
const api = jest.mocked(customerDetailsApi);
const store = new Map<string, string>();
const deviceRecord = () => store.get('dairydirect.customer.push-device.v1') ?? null;
beforeEach(() => {
  Object.defineProperty(Platform,'OS',{configurable:true,value:'android'});
  store.clear(); jest.clearAllMocks();
  secure.getItemAsync.mockImplementation(async (key) => store.get(key) ?? null);
  secure.setItemAsync.mockImplementation(async (key,value) => {store.set(key,value);});
  secure.deleteItemAsync.mockImplementation(async (key) => {store.delete(key);});
  api.registerDevice.mockResolvedValue({registered:true});
  api.unregisterDevice.mockResolvedValue({removed:true});
  usePushStatus.setState({status:'checking',message:''});
});

test('registers an opted-in Android FCM token and removes it at sign-out', async () => {
  const stop = startPushSession('user-1',jest.fn(),jest.fn());
  // VX7-F: session sync checks the real OS permission first (granted in
  // mock) and registers proactively — no 'available' intermediate state.
  await waitFor(() => expect(usePushStatus.getState().status).toBe('enabled'));
  expect(Notifications.getDevicePushTokenAsync).toHaveBeenCalledTimes(1);
  expect(api.registerDevice).toHaveBeenCalledWith('session-token','a-valid-android-fcm-device-token');
  await unregisterPushBeforeSignOut('user-1');
  expect(api.unregisterDevice).toHaveBeenCalledWith('session-token','a-valid-android-fcm-device-token');
  expect(deviceRecord()).toBeNull();
  stop();
});

test('waits for an in-flight registration before unregistering on sign-out', async () => {
  let complete:(() => void) | undefined;
  api.registerDevice.mockImplementation(() => new Promise(resolve => {complete=() => resolve({registered:true});}));
  const stop = startPushSession('user-1',jest.fn(),jest.fn());
  await waitFor(() => expect(api.registerDevice).toHaveBeenCalled());
  const signingOut = unregisterPushBeforeSignOut('user-1');
  complete?.();
  await signingOut;
  expect(api.unregisterDevice).toHaveBeenCalledTimes(1);
  expect(deviceRecord()).toBeNull();
  stop();
});

test('keeps the device record when sign-out cannot revoke alerts', async () => {
  const stop = startPushSession('user-1',jest.fn(),jest.fn());
  await waitFor(() => expect(usePushStatus.getState().status).toBe('enabled'));
  api.unregisterDevice.mockRejectedValueOnce(new TypeError('offline'));
  await expect(unregisterPushBeforeSignOut('user-1')).rejects.toThrow('Connect to the internet');
  expect(deviceRecord()).not.toBeNull();
  stop();
});

test('turns off delivery alerts and preserves the record if revocation fails', async () => {
  const stop = startPushSession('user-1',jest.fn(),jest.fn());
  await waitFor(() => expect(usePushStatus.getState().status).toBe('enabled'));
  api.unregisterDevice.mockRejectedValueOnce(new TypeError('offline'));
  await disablePushNotifications('user-1');
  // Opt-out is persisted first, so locally OFF even though the server
  // revoke failed — status must not falsely claim 'enabled'.
  expect(usePushStatus.getState().status).toBe('available');
  expect(usePushStatus.getState().message).toBe('Couldn’t turn off delivery alerts.');
  expect(deviceRecord()).not.toBeNull();
  await disablePushNotifications('user-1');
  expect(usePushStatus.getState().status).toBe('available');
  expect(deviceRecord()).toBeNull();
  stop();
});

test('revokes a saved device even when the profile did not load before sign-out', async () => {
  const stop = startPushSession('user-1',jest.fn(),jest.fn());
  await waitFor(() => expect(usePushStatus.getState().status).toBe('enabled'));
  await unregisterPushBeforeSignOut(undefined);
  expect(api.unregisterDevice).toHaveBeenCalledTimes(1);
  expect(deviceRecord()).toBeNull();
  stop();
});

test('VX7-F: denied OS permission settles available without fetching a token', async () => {
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue({granted:false,canAskAgain:true} as never);
  const stop = startPushSession('user-1',jest.fn(),jest.fn());
  await waitFor(() => expect(usePushStatus.getState().status).toBe('available'));
  expect(Notifications.getDevicePushTokenAsync).not.toHaveBeenCalled();
  stop();
});

test('in-app OFF persists across sessions until explicitly turned back on', async () => {
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue({granted:true,canAskAgain:true} as never);
  const stop1 = startPushSession('user-1',jest.fn(),jest.fn());
  await waitFor(() => expect(usePushStatus.getState().status).toBe('enabled'));
  await disablePushNotifications('user-1');
  expect(usePushStatus.getState().status).toBe('available');
  expect(deviceRecord()).toBeNull();
  stop1();
  api.registerDevice.mockClear();
  jest.mocked(Notifications.getDevicePushTokenAsync).mockClear();
  const stop2 = startPushSession('user-1',jest.fn(),jest.fn());
  await waitFor(() => expect(usePushStatus.getState().message).toBe('Alerts are off on this device.'));
  expect(api.registerDevice).not.toHaveBeenCalled();
  expect(Notifications.getDevicePushTokenAsync).not.toHaveBeenCalled();
  await enablePushNotifications('user-1');
  expect(usePushStatus.getState().status).toBe('enabled');
  expect(api.registerDevice).toHaveBeenCalledTimes(1);
  stop2();
});
