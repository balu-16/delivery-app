import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect, type Href } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { Linking, View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { colors } from '@/constants/theme';
import { disablePushNotifications, enablePushNotifications, pushPermissionState, refreshPushNotifications, startPushSession, usePushStatus } from '@/src/notifications/push';
import { confirmPermission } from '@/src/permissions/permission-prompt';
import { useCustomer } from '@/src/store/customer';
import { customerDetailsApi } from '@/src/api/customer';
import { accessToken } from '@/src/auth/session';
import { assistantNotificationTarget } from '@/src/agent/notification-target';
import { resolveCustomerNotification, shouldNavigateCustomer } from '@/src/notifications/resolver';
import { Card, shared } from './Shared';
import { measureNode, useAgentTarget } from '@/store/agentUiStore';

export function PushCoordinator() {
  const userId = useCustomer(state => state.status === 'signedIn' ? state.profile?.userId : undefined);
  useEffect(() => {
    if (!userId) return;
    return startPushSession(userId, () => {void useCustomer.getState().loadNotifications();}, (data) => {
      void useCustomer.getState().loadNotifications();
      // Typed resolver: validate audience/UUID/allowlist, dedupe, warm/cold handling.
      const resolved = resolveCustomerNotification(data);
      if (resolved) {
        const route = resolved.route;
        // Deduplicated read update via existing notification ID when present.
        const notificationId = typeof data.notificationId === 'string' && /^[\da-f-]{36}$/i.test(data.notificationId)
          ? data.notificationId as string
          : null;
        if (notificationId) {
          void accessToken().then(token => customerDetailsApi.readNotification(token, notificationId)).then(() => useCustomer.getState().loadNotifications()).catch(() => undefined);
        }
        if (shouldNavigateCustomer(route)) {
          router.push(route as Href);
        }
        return;
      }
      const target = assistantNotificationTarget(data);
      if (target) {
        if (target.nudgeName && typeof data.notificationId === 'string' && /^[\da-f-]{36}$/i.test(data.notificationId)) {
          void accessToken().then(token => customerDetailsApi.readNotification(token, data.notificationId as string)).then(() => useCustomer.getState().loadNotifications()).catch(() => undefined);
        }
        router.push({ pathname: '/agent', params: target } as Href);
        return;
      }
      router.push({pathname:'/notifications'});
    });
  }, [userId]);
  return null;
}

export function PushSettings() {
  const userId = useCustomer(state => state.profile?.userId);
  const {status, message} = usePushStatus();
  const [assistantAlerts, setAssistantAlerts] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [preferenceError, setPreferenceError] = useState('');
  const [osState, setOsState] = useState<{ granted: boolean; canAskAgain: boolean } | null>(null);
  // Ground truth on mount/focus: OS permission may have been granted or
  // revoked in device Settings while away — never trust a stale status.
  const refreshOs = useCallback(async () => {
    if (!userId) return;
    setOsState(await pushPermissionState().catch(() => null));
    await refreshPushNotifications(userId).catch(() => undefined);
    setOsState(await pushPermissionState().catch(() => null));
  }, [userId]);
  useFocusEffect(useCallback(() => { void refreshOs(); }, [refreshOs]));
  useEffect(() => {
    let active = true;
    if (userId) void accessToken().then(token => customerDetailsApi.notificationPreferences(token)).then(preferences => {
      if (active) setAssistantAlerts(preferences.find(item => item.category === 'ASSISTANT_UPDATES')?.enabled ?? true);
    }).catch(() => { if (active) setPreferenceError('Couldn’t load assistant alert settings.'); });
    return () => { active = false; };
  }, [userId]);
  const enableAlerts = async () => {
    if (!userId) return;
    // Already granted at OS level (e.g. in-app OFF): the tap itself is
    // consent — just enable, no rationale/system dialog needed.
    if (!osState?.granted) {
      // AF1: themed rationale before the system notification dialog.
      const ok = await confirmPermission({ title: 'Delivery alerts', message: 'DairyDirect uses notifications to send order updates and delivery alerts to this device.', allowLabel: 'Allow alerts', declineLabel: 'Not now', icon: 'notifications-outline' });
      if (!ok) return;
    }
    await enablePushNotifications(userId).catch(() => undefined);
    void refreshOs();
  };
  const turnOffAlerts = async () => {
    if (!userId) return;
    await disablePushNotifications(userId).catch(() => undefined);
    void refreshOs();
  };
  const openOsSettings = () => { void Linking.openSettings().catch(() => undefined); };
  const toggleAssistant = async () => {
    if (assistantAlerts === null || saving) return;
    setSaving(true); setPreferenceError('');
    try {
      const preferences = await customerDetailsApi.setAssistantNotifications(await accessToken(), !assistantAlerts);
      setAssistantAlerts(preferences.find(item => item.category === 'ASSISTANT_UPDATES')?.enabled ?? !assistantAlerts);
    } catch { setPreferenceError('Couldn’t update assistant alerts.'); }
    finally { setSaving(false); }
  };
  const pushOffRef = useRef<ComponentRef<typeof View>>(null);
  const pushOnRef = useRef<ComponentRef<typeof View>>(null);
  const assistantToggleRef = useRef<ComponentRef<typeof View>>(null);
  useAgentTarget('notifications.push-disable', { measure: () => measureNode(pushOffRef.current), activate: () => { if (userId) void turnOffAlerts(); }, meta: { label: 'Turn off alerts button', kind: 'button' } });
  useAgentTarget('notifications.push-enable', { measure: () => measureNode(pushOnRef.current), activate: () => { if (osState && !osState.granted && !osState.canAskAgain) openOsSettings(); else void enableAlerts(); }, meta: { label: 'Turn on alerts button', kind: 'button' } });
  useAgentTarget('notifications.push-assistant-toggle', { measure: () => measureNode(assistantToggleRef.current), activate: () => { if (!saving) void toggleAssistant(); }, meta: { label: 'Toggle assistant alerts button', kind: 'button', state: { checked: assistantAlerts === true, busy: saving } } });
  return <Card><View style={shared.row}><Ionicons name="notifications-outline" size={21} color={colors.green} /><View style={{flex:1}}><AppText style={shared.label}>Delivery alerts</AppText><AppText style={shared.muted}>{status === 'expo-go' ? 'Push alerts need an Android development build. Your inbox is available here.' : status === 'unsupported' ? 'Push alerts are available on Android. Your inbox is available here.' : osState && !osState.granted ? 'Notifications are off — allow them in device Settings to receive alerts.' : status === 'enabled' ? message || 'Alerts are on for this device.' : status === 'busy' || status === 'checking' ? 'Checking this device…' : message || 'Get order updates on this device.'}</AppText></View></View>{status === 'enabled' && !!userId && <View ref={pushOffRef}><Button label="Turn off alerts" size="sm" variant="soft" onPress={() => void turnOffAlerts()} /></View>}{(status !== 'enabled' && status !== 'busy' && status !== 'checking' && (status === 'available' || status === 'error' || osState?.granted === true) && !!userId) && <View ref={pushOnRef}><Button label={osState && !osState.granted && !osState.canAskAgain ? 'Open notification Settings' : status === 'error' ? 'Try alerts again' : 'Turn on alerts'} size="sm" variant="soft" onPress={osState && !osState.granted && !osState.canAskAgain ? openOsSettings : () => void enableAlerts()} /></View>}{assistantAlerts !== null && <View ref={assistantToggleRef}><Button label={assistantAlerts ? 'Turn off assistant alerts' : 'Turn on assistant alerts'} size="sm" variant="soft" disabled={saving} onPress={() => void toggleAssistant()} /></View>}{!!preferenceError && <AppText style={shared.muted}>{preferenceError}</AppText>}</Card>;
}
