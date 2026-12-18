import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { create } from 'zustand';
import { ApiError } from '@/src/api/client';
import { customerDetailsApi } from '@/src/api/customer';
import { accessToken } from '@/src/auth/session';

type PushStatus = 'checking' | 'available' | 'enabled' | 'busy' | 'expo-go' | 'unsupported' | 'error';
type DeviceRecord = { userId: string; tokens: string[]; primary: string };
type NotificationsModule = typeof import('expo-notifications');
// Keep native notification initialization out of Expo Go and web.
function notificationsModule():NotificationsModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('expo-notifications') as NotificationsModule;
}
const DEVICE_KEY = 'dairydirect.customer.push-device.v1';
/** In-app opt-out: user turned alerts off in Profile settings. Without
 *  this, the next launch's session sync re-registers (OS permission is
 *  still granted), so OFF never sticks. Stores the userId who opted out. */
const OPT_OUT_KEY = 'dairydirect.customer.push-optout.v1';
let generation = 0;
/** Last token the server confirmed registered — lets background syncs
 *  skip redundant register calls while still retrying past failures. */
let registeredTokenOk: string | null = null;
let suspended = false;
let queue: Promise<void> = Promise.resolve();

export const usePushStatus = create<{status:PushStatus; message:string}>()(() => ({status:'checking', message:''}));
const setStatus = (status:PushStatus, message = '') => usePushStatus.setState({status,message});
/** expo-notifications may report status:'granted' with granted derived
 *  differently across versions — treat either signal as granted. */
const permGranted = (p: { granted?: boolean; status?: string }) => p.granted === true || p.status === 'granted';
function supported(): PushStatus | null {
  if (Platform.OS !== 'android') return 'unsupported';
  // Unlike executionEnvironment, appOwnership distinguishes Expo Go from a development build.
  if (Constants.appOwnership === 'expo') return 'expo-go';
  return null;
}
function serial<T>(work:() => Promise<T>):Promise<T> {
  const result = queue.then(work, work);
  queue = result.then(() => undefined, () => undefined);
  return result;
}
async function readOptOut(userId: string): Promise<boolean> {
  try { return (await SecureStore.getItemAsync(OPT_OUT_KEY)) === userId; } catch { return false; }
}
async function clearOptOut(): Promise<void> {
  // Rethrows on failure so callers can retry/verify — never swallow.
  await SecureStore.deleteItemAsync(OPT_OUT_KEY);
}
async function readDevice(): Promise<DeviceRecord | null> {
  try {
    const raw = await SecureStore.getItemAsync(DEVICE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as DeviceRecord;
    if (typeof value.userId !== 'string' || !Array.isArray(value.tokens) || !value.tokens.length || value.tokens.some(token => typeof token !== 'string' || token.length < 16) || !value.tokens.includes(value.primary)) throw new Error('Invalid device record');
    return value;
  } catch {
    // Self-heal: a corrupt record can never be used or unregistered —
    // delete it so syncs recover instead of erroring forever.
    try { await SecureStore.deleteItemAsync(DEVICE_KEY); } catch { /* non-fatal */ }
    return null;
  }
}
async function unregister(token:string, sessionToken:string) {
  try { await customerDetailsApi.unregisterDevice(sessionToken,token); }
  catch (error) { if (!(error instanceof ApiError && error.status === 404)) throw error; }
}
async function register(userId:string, nativeToken:string, expected:number, force = false) {
  if (suspended || expected !== generation) return;
  if (nativeToken.length < 16 || nativeToken.length > 4096 || /\s/.test(nativeToken)) throw new Error('Invalid device token');
  const previous = await readDevice();
  if (previous && previous.userId !== userId) throw new Error('Notification settings belong to another account.');
  if (!force && previous?.primary === nativeToken && registeredTokenOk === nativeToken) {
    if (!suspended && expected === generation) setStatus('enabled');
    return;
  }
  const record:DeviceRecord = {userId,primary:nativeToken,tokens:[...new Set([...(previous?.tokens ?? []),nativeToken])]};
  // Save every potentially registered token before making the request, including ambiguous failures.
  await SecureStore.setItemAsync(DEVICE_KEY,JSON.stringify(record));
  if (suspended || expected !== generation) return;
  const sessionToken = await accessToken();
  await customerDetailsApi.registerDevice(sessionToken,nativeToken);
  const remaining = [nativeToken];
  for (const oldToken of record.tokens) {
    if (oldToken === nativeToken) continue;
    try { await unregister(oldToken,sessionToken); } catch { remaining.push(oldToken); }
  }
  await SecureStore.setItemAsync(DEVICE_KEY,JSON.stringify({...record,tokens:remaining}));
  registeredTokenOk = nativeToken;
  if (!suspended && expected === generation) setStatus('enabled');
}
async function synchronize(userId:string, expected:number, askPermission:boolean) {
  return serial(async () => {
    if (suspended || expected !== generation) return;
    const unsupported = supported();
    if (unsupported) {setStatus(unsupported);return;}
    setStatus('busy');
    try {
      const Notifications = notificationsModule();
      await Notifications.setNotificationChannelAsync('default',{name:'Delivery updates',importance:Notifications.AndroidImportance.HIGH});
      // VX7-F: ALWAYS read the real OS permission first. The previous
      // saved-record short-circuit reported 'available' forever when no
      // device record existed (e.g. token registration failing), so the
      // app kept re-asking even though the OS permission was granted.
      let permission = await Notifications.getPermissionsAsync();
      if (!permGranted(permission) && askPermission) permission = await Notifications.requestPermissionsAsync();
      if (!permGranted(permission)) {setStatus('available', permission.canAskAgain ? '' : 'Notifications are off — allow them in device Settings to receive alerts.');return;}
      // In-app opt-out (Profile settings) wins over a still-granted OS
      // permission on background syncs; an explicit Enable tap clears it.
      if (!askPermission && await readOptOut(userId)) {setStatus('available','Alerts are off on this device.');return;}
      // Always (re)register the current token: a previous record may exist
      // because register() saves locally BEFORE the server call, so a
      // failed registration would otherwise short-circuit to 'enabled'
      // forever and never reach the server. register() dedupes when the
      // status is already 'enabled'.
      const token = await Notifications.getDevicePushTokenAsync();
      if (token.type !== 'android' || typeof token.data !== 'string') throw new Error('No Android token');
      await register(userId,token.data,expected,askPermission);
      // Clear the in-app opt-out only AFTER registration succeeded — a
      // failed explicit Enable must not silently lose the user's OFF.
      if (askPermission && expected === generation) {
        let cleared = false;
        for (let attempt = 0; attempt < 2 && !cleared; attempt += 1) {
          try { await clearOptOut(); cleared = !(await readOptOut(userId)); } catch { /* retry once */ }
        }
        if (!cleared && expected === generation) setStatus('available','Alerts are off on this device.');
      }
    } catch {
      if (!suspended && expected === generation) setStatus('error','Couldn’t enable delivery alerts.');
    }
  });
}
/** VX7-F: ground-truth OS notification permission (separate from the
 *  registration status machine) so onboarding never re-asks a user who
 *  already granted. Unsupported/Expo Go report granted=false. */
export async function pushPermissionState(): Promise<{ granted: boolean; canAskAgain: boolean }> {
  if (supported()) return { granted: false, canAskAgain: false };
  try {
    const permission = await notificationsModule().getPermissionsAsync();
    return { granted: permGranted(permission), canAskAgain: permission.canAskAgain !== false };
  } catch { return { granted: false, canAskAgain: true }; }
}

export async function pushPermissionGranted(): Promise<boolean> {
  return (await pushPermissionState()).granted;
}

/** True when the user turned alerts off in Profile settings (persists
 *  across launches until they explicitly turn them back on). */
export function pushOptedOut(userId: string): Promise<boolean> { return readOptOut(userId); }

/** Re-read OS permission + re-sync registration without prompting.
 *  Used by Profile notification settings on mount/focus so the toggle
 *  always reflects ground truth (e.g. changed in device Settings). */
export function refreshPushNotifications(userId: string) { return synchronize(userId, generation, false); }

export function enablePushNotifications(userId:string) { return synchronize(userId,generation,true); }

export async function disablePushNotifications(userId:string) {
  if (Platform.OS !== 'android' || suspended) return;
  suspended = true;
  let optOutWritten = false;
  try {
    await serial(async () => {
      const saved = await readDevice();
      if (saved && saved.userId !== userId) throw new Error('Notification settings belong to another account.');
      // Persist OFF before unregistering: even if a later step fails,
      // background syncs must not silently re-register. The no-record
      // case still opts out so the toggle can never get stuck.
      await SecureStore.setItemAsync(OPT_OUT_KEY, userId);
      optOutWritten = true;
      if (!saved) return;
      const sessionToken = await accessToken();
      for (const token of saved.tokens) await unregister(token,sessionToken);
      await SecureStore.deleteItemAsync(DEVICE_KEY);
    });
    registeredTokenOk = null;
    setStatus('available','Alerts are off on this device.');
  } catch {
    if (optOutWritten) setStatus('available','Couldn’t turn off delivery alerts.');
    else setStatus('enabled','Couldn’t turn off delivery alerts.');
  } finally {suspended = false;}
}

/** Deactivate the device before the session is removed; never leave another user’s token active. */
export async function unregisterPushBeforeSignOut(userId:string | undefined) {
  if (Platform.OS !== 'android') return;
  suspended = true;
  generation++;
  try {
    await serial(async () => {
      const saved = await readDevice();
      if (!saved) return;
      if (userId && saved.userId !== userId) throw new Error('Notification settings belong to another account.');
      const sessionToken = await accessToken();
      for (const token of saved.tokens) await unregister(token,sessionToken);
      await SecureStore.deleteItemAsync(DEVICE_KEY);
      registeredTokenOk = null;
    });
  } catch {
    suspended = false;
    throw new Error('Connect to the internet to turn off this device’s alerts before signing out.');
  }
}

/** Installs foreground, tap and token-rotation listeners for the signed-in account. */
export function startPushSession(userId:string, onReceived:() => void, onOpen:(data:Record<string, unknown>) => void) {
  const current = ++generation;
  suspended = false;
  const unsupported = supported();
  if (unsupported) {setStatus(unsupported);return () => {generation++;};}
  let active = true;
  let subscriptions: {remove:() => void}[] = [];
  void (async () => {
    try {
      const Notifications = notificationsModule();
      if (!active || current !== generation) return;
      Notifications.setNotificationHandler({handleNotification:async () => ({shouldShowBanner:true,shouldShowList:true,shouldPlaySound:true,shouldSetBadge:false})});
      subscriptions = [
        Notifications.addPushTokenListener(token => {if (active && !suspended && usePushStatus.getState().status === 'enabled' && token.type === 'android' && typeof token.data === 'string') void serial(() => register(userId,token.data as string,current)).catch(() => {if (active && !suspended && current === generation) setStatus('error','Couldn’t update delivery alerts.');});}),
        Notifications.addNotificationReceivedListener(() => {if (active) onReceived();}),
        Notifications.addNotificationResponseReceivedListener(response => {if (active) onOpen(response.notification.request.content.data ?? {});}),
      ];
      // VX7-F: bound the last-response read — a hang here previously left
      // status stuck at 'checking' and onboarding retrying every launch.
      const response = await Promise.race([
        Notifications.getLastNotificationResponseAsync(),
        new Promise<null>(resolve => setTimeout(() => resolve(null), 3000)),
      ]).catch(() => null);
      if (active && response) {await Notifications.clearLastNotificationResponseAsync();onOpen(response.notification.request.content.data ?? {});}
      if (active) await synchronize(userId,current,false);
    } catch {if (active && current === generation) setStatus('error','Couldn’t prepare delivery alerts.');}
  })();
  return () => {active=false;if (generation === current) generation++;subscriptions.forEach(subscription => subscription.remove());};
}
