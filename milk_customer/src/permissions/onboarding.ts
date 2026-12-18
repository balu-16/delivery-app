import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import { Linking } from 'react-native';
import { enablePushNotifications, pushPermissionGranted, pushPermissionState, usePushStatus } from '@/src/notifications/push';
import { confirmPermission } from '@/src/permissions/permission-prompt';
import { requestVoiceAccess, voiceAccessGranted, voiceSupported } from '@/src/agent/voice-native';

const DONE_KEY_PREFIX = '@dairydirect/permissions-onboarding-v1:';
const running = new Set<string>();

function confirm(title: string, message: string, allowLabel: string, declineLabel: string, icon?: string): Promise<boolean> {
  // VX2: themed DairyDirect prompt (registered host in root layout);
  // falls back to Alert.alert verbatim when no host is mounted.
  return confirmPermission({ title, message, allowLabel, declineLabel, icon });
}

function openSettings(): void {
  try {
    void Linking.openSettings().catch(() => undefined);
  } catch { /* native module unavailable (e.g. tests) — ignore */ }
}

/** Wait (bounded) for the push stack to leave checking/busy so the
 *  notifications step reads a settled status instead of racing startup.
 *  Resolves `null` on timeout (still unsettled) so the caller can leave
 *  the done-flag unset and retry on the next cold start (REWORK-3B). */
function waitForPushSettled(timeoutMs = 10000): Promise<string | null> {
  return new Promise(resolve => {
    const started = Date.now();
    const check = (): void => {
      const status = usePushStatus.getState().status;
      if (status !== 'checking' && status !== 'busy') { resolve(status); return; }
      if (Date.now() - started >= timeoutMs) { resolve(null); return; }
      setTimeout(check, 150);
    };
    check();
  });
}

/**
 * Sequential post-login permission onboarding (REWORK-3): notifications ->
 * location -> microphone, each with a one-line explainer before the system
 * dialog. Runs once per user (AsyncStorage flag), never blocks sign-in, and
 * every denial offers Open Settings. All failures are swallowed — a
 * permission prompt must never break the app shell.
 */
export async function runPermissionsOnboarding(userId: string): Promise<void> {
  if (!userId || running.has(userId)) return;
  running.add(userId);
  const doneKey = `${DONE_KEY_PREFIX}${userId}`;
  try {
    const alreadyDone = await AsyncStorage.getItem(doneKey).catch(() => null);
    if (alreadyDone === 'true') return;

    // 1) Notifications — only when the push stack says we may still ask.
    // (push.ts itself no-ops off-Android/Expo Go, so no platform gate here.)
    // REWORK-2B: wait for the async push status to settle first (it starts
    // at checking/busy and flips to available/enabled later), and isolate
    // this block so a failure here can never skip location/mic.
    // REWORK-3B: if it never settles in time, abort WITHOUT persisting the
    // done-flag so the ask retries on the next cold start instead of being
    // permanently consumed by a slow register round-trip.
    let notificationsResolved = false;
    try {
      // VX7-F: ground truth first — already granted at OS level means NEVER
      // ask again, whatever the registration status machine says (it can
      // lag/fail on token registration while permission itself is granted).
      // A settle timeout now skips ONLY this step (location/mic still run)
      // instead of aborting the whole onboarding without persisting done.
      const osGranted = await pushPermissionGranted().catch(() => false);
      const settled = osGranted ? 'enabled' : await waitForPushSettled();
      // A transient 'error' (network/FCM at first launch) must not consume
      // the done-flag permanently — onboarding retries next cold start.
      if (settled !== null && settled !== 'error') notificationsResolved = true;
      if (settled === 'available') {
        const wants = await confirm(
          'Delivery alerts',
          'Get alerts when your order is packed, on its way, and delivered? We only message about your orders.',
          'Allow',
          'Not now',
          'notifications-outline',
        );
        if (wants) {
          await enablePushNotifications(userId).catch(() => undefined);
          // Ground truth again: the user may have JUST granted in the
          // system dialog while token registration failed (network/FCM).
          // Permission granted must never be reported as "off" or nagged
          // toward Settings — registration retries on later launches.
          const osNow = await pushPermissionState().catch(() => ({ granted: false, canAskAgain: true }));
          // Only nag toward Settings when Android will no longer ask —
          // a just-denied dialog with canAskAgain=true is not "off forever".
          if (!osNow.granted && !osNow.canAskAgain && usePushStatus.getState().status !== 'enabled') {
            const open = await confirm(
              'Notifications are off',
              'Enable notifications in Settings so we can send delivery updates.',
              'Open Settings',
              'Later',
              'settings-outline',
            );
            if (open) openSettings();
          }
        }
      }
    } catch { /* notifications unavailable — location/mic steps still run */ }

    // 2) Location — rationale first, then the system dialog.
    try {
      const current = await Location.getForegroundPermissionsAsync().catch(() => null);
      if (!current || current.status !== 'granted') {
        const wants = await confirm(
          'Use your location',
          'DairyDirect uses your location only to confirm your delivery address. It is never sold or used for ads.',
          'Continue',
          'Not now',
          'locate-outline',
        );
        if (wants) {
          const asked = await Location.requestForegroundPermissionsAsync().catch(() => null);
          if (!asked || asked.status !== 'granted') {
            const open = await confirm(
              'Location is off',
              'Allow location in Settings so we can confirm your delivery address.',
              'Open Settings',
              'Later',
              'settings-outline',
            );
            if (open) openSettings();
          }
        }
      }
    } catch { /* location unavailable on this device — address flow still works manually */ }

    // 3) Microphone — for Hey Milo voice chat.
    try {
      if (voiceSupported() && !(await voiceAccessGranted().catch(() => false))) {
        const wants = await confirm(
          'Voice chat',
          'Milo listens for “Hey Milo” and your voice commands. Your microphone is only used while you talk to Milo.',
          'Allow',
          'Not now',
          'mic-outline',
        );
        if (wants && !(await requestVoiceAccess().catch(() => false))) {
          const open = await confirm(
            'Microphone is off',
            'Enable the microphone in Settings to talk to Milo.',
            'Open Settings',
            'Later',
            'settings-outline',
          );
          if (open) openSettings();
        }
      }
    } catch { /* voice unsupported — text chat unaffected */ }

    // Persist done only when the notifications step actually resolved
    // (REWORK-3B). Location/mic failures above are isolated and still allow
    // completion; an unsettled push status returns early before this point.
    if (notificationsResolved) {
      await AsyncStorage.setItem(doneKey, 'true').catch(() => undefined);
    }
  } catch {
    // Never let onboarding break sign-in.
  } finally {
    running.delete(userId);
  }
}
