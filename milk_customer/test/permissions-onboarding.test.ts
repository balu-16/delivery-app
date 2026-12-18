/// <reference types="jest" />
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert, Linking } from 'react-native';
import * as Location from 'expo-location';
import { enablePushNotifications, pushPermissionGranted, usePushStatus } from '../src/notifications/push';
import { requestVoiceAccess, voiceAccessGranted, voiceSupported } from '../src/agent/voice-native';
import { runPermissionsOnboarding } from '../src/permissions/onboarding';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: jest.fn(async () => ({ status: 'undetermined' })),
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
}));
const mockPushState = { status: 'available' };
jest.mock('../src/notifications/push', () => {
  const usePushStatus = Object.assign(() => ({ status: mockPushState.status, message: '' }), {
    getState: () => ({ status: mockPushState.status }),
  });
  return { enablePushNotifications: jest.fn(async () => undefined), usePushStatus, pushPermissionGranted: jest.fn(async () => false), pushPermissionState: jest.fn(async () => ({ granted: false, canAskAgain: true })) };
});
jest.mock('../src/agent/voice-native', () => ({
  voiceSupported: jest.fn(() => true),
  voiceAccessGranted: jest.fn(async () => false),
  requestVoiceAccess: jest.fn(async () => true),
}));

const alertButtons: Array<{ text?: string; onPress?: () => void }> = [];
beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  alertButtons.length = 0;
  jest.spyOn(Alert, 'alert').mockImplementation(((_t: unknown, _m?: string, buttons?: Array<{ text?: string; onPress?: () => void }>) => {
    alertButtons.push(...(buttons ?? []));
    // Auto-accept the explainer (Allow/Continue/Open Settings), decline nothing.
    // Press EVERY button's onPress in order is wrong (decline would resolve
    // false first); pick the accept button explicitly.
    const accept = (buttons ?? []).find(b => ['Allow', 'Continue', 'Open Settings'].includes(b.text ?? ''));
    if (accept?.onPress) accept.onPress();
    else buttons?.[buttons.length - 1]?.onPress?.();
  }) as never);
  jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue({ status: 'denied', canAskAgain: true } as never);
  // clearAllMocks wipes factory implementations: re-arm granted-path mocks.
  jest.mocked(Location.requestForegroundPermissionsAsync).mockResolvedValue({ status: 'granted' } as never);
  jest.mocked(requestVoiceAccess).mockResolvedValue(true);
  jest.mocked(voiceAccessGranted).mockResolvedValue(false);
  jest.mocked(voiceSupported).mockReturnValue(true);
  jest.mocked(enablePushNotifications).mockResolvedValue(undefined);
  jest.mocked(pushPermissionGranted).mockResolvedValue(false);
  mockPushState.status = 'available';
});

test('asks notifications, location, mic in order after login, once only', async () => {
  await runPermissionsOnboarding('user-1');
  expect(enablePushNotifications).toHaveBeenCalledWith('user-1');
  expect(Location.requestForegroundPermissionsAsync).toHaveBeenCalled();
  expect(requestVoiceAccess).toHaveBeenCalled();
  // Second call is a no-op (done flag persisted).
  jest.clearAllMocks();
  await runPermissionsOnboarding('user-1');
  expect(enablePushNotifications).not.toHaveBeenCalled();
  expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
});

test('declining every explainer asks nothing system-level', async () => {
  jest.mocked(Alert.alert).mockImplementation(((_t: unknown, _m?: string, buttons?: Array<{ text?: string; onPress?: () => void }>) => {
    buttons?.find(b => b.text === 'Not now' || b.text === 'Later')?.onPress?.();
  }) as never);
  await runPermissionsOnboarding('user-2');
  expect(enablePushNotifications).not.toHaveBeenCalled();
  expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  expect(requestVoiceAccess).not.toHaveBeenCalled();
});

test('mic already granted skips the mic request', async () => {
  jest.mocked(voiceAccessGranted).mockResolvedValue(true);
  await runPermissionsOnboarding('user-3');
  expect(requestVoiceAccess).not.toHaveBeenCalled();
});

test('REWORK-2B: waits for push status to settle (checking -> available) before asking', async () => {
  mockPushState.status = 'checking';
  jest.mocked(enablePushNotifications).mockImplementation(async () => { mockPushState.status = 'enabled'; });
  const pending = runPermissionsOnboarding('user-race');
  // Flip to available shortly after onboarding starts (simulates coordinator).
  setTimeout(() => { mockPushState.status = 'available'; }, 200);
  await pending;
  expect(enablePushNotifications).toHaveBeenCalledWith('user-race');
});

test('REWORK-2B: denial after failed enable offers Open Settings', async () => {
  const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined as never);
  jest.mocked(requestVoiceAccess).mockResolvedValue(false);
  // Push enable leaves status available (denied) -> mic denial -> settings offers.
  await runPermissionsOnboarding('user-4');
  expect(openSettings).toHaveBeenCalled();
  openSettings.mockRestore();
});

test('REWORK-3B: unsettled push status does not consume the done-flag', async () => {
  mockPushState.status = 'checking';
  // waitForPushSettled polls with real timers (10s bound): use fake timers
  // only around the wait by advancing clocks, then settle + retry succeeds.
  jest.useFakeTimers();
  const first = runPermissionsOnboarding('user-stuck');
  await jest.advanceTimersByTimeAsync(10500);
  await first;
  expect(await AsyncStorage.getItem('@dairydirect/permissions-onboarding-v1:user-stuck')).toBeNull();
  jest.useRealTimers();
  mockPushState.status = 'available';
  await runPermissionsOnboarding('user-stuck');
  expect(await AsyncStorage.getItem('@dairydirect/permissions-onboarding-v1:user-stuck')).toBe('true');
});

test('VX7-F: OS permission already granted — notifications never re-asked, done persisted', async () => {
  jest.mocked(pushPermissionGranted).mockResolvedValue(true);
  await runPermissionsOnboarding('user-granted');
  expect(enablePushNotifications).not.toHaveBeenCalled();
  expect(await AsyncStorage.getItem('@dairydirect/permissions-onboarding-v1:user-granted')).toBe('true');
  // Location/mic steps still run normally.
  expect(Location.requestForegroundPermissionsAsync).toHaveBeenCalled();
  expect(requestVoiceAccess).toHaveBeenCalled();
});
