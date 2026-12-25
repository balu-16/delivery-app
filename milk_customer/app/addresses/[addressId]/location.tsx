import { router, useLocalSearchParams } from 'expo-router';
import { useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';
import * as Location from 'expo-location';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Screen } from '@/components/ui/Screen';
import { PageHeader } from '@/components/connected/PageHeader';
import { Card, shared } from '@/components/connected/Shared';
import { CardListSkeleton } from '@/components/animations/Skeleton';
import { colors } from '@/constants/theme';
import { useCustomer } from '@/src/store/customer';
import { confirmPermission } from '@/src/permissions/permission-prompt';
import { UUID_RE } from '@/src/utils/order-groups';
import { measureNode, useAgentTarget } from '@/store/agentUiStore';
import { useAgentScrollView } from '@/src/agent/use-agent-scroll';

export default function LocationConfirmPage() {
  const insets = useSafeAreaInsets();
  const agentScroll = useAgentScrollView();
  const params = useLocalSearchParams<{ addressId?: string }>();
  const id = typeof params.addressId === 'string' && UUID_RE.test(params.addressId) ? params.addressId : null;
  const addresses = useCustomer(s => s.addresses);
  const confirmAddressLocation = useCustomer(s => s.confirmAddressLocation);
  const busy = useCustomer(s => s.addressBusy);
  const [point, setPoint] = useState<{ lat: number; lng: number } | null>(null);
  const [device, setDevice] = useState('');
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const useCurrentRef = useRef<ComponentRef<typeof View>>(null);
  const confirmRef = useRef<ComponentRef<typeof View>>(null);
  const notNowRef = useRef<ComponentRef<typeof View>>(null);

  const addr = addresses.find(a => a.id === id);

  const locate = async () => {
    setError(''); setLocating(true);
    try {
      // AF1: themed rationale before the system dialog (same pattern as
      // AddressForm locate) — never request location cold from this screen.
      const explainerOk = await confirmPermission({ title: 'Use your location', message: 'DairyDirect uses your current location only to confirm this delivery address.', allowLabel: 'Continue', declineLabel: 'Not now', icon: 'locate-outline' });
      if (!explainerOk) return;
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== 'granted') throw new Error('Allow location access in your phone settings, then try again.');
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      setPoint({ lat: pos.coords.latitude, lng: pos.coords.longitude });
      setDevice(`Current location${pos.coords.accuracy ? ` (about ${Math.round(pos.coords.accuracy)} m accuracy)` : ''}`);
    } catch (cause) {
      setPoint(null); setDevice('');
      setError(cause instanceof Error && cause.message.startsWith('Allow location') ? cause.message : 'Couldn’t get your location. Check GPS and try again.');
    } finally { setLocating(false); }
  };

  const confirm = async () => {
    if (!point) { setError('When you are at this address, tap Use current location first.'); return; }
    if (!id) return;
    setError('');
    try {
      const result = await confirmAddressLocation(id, point);
      const warnings = [
        result.temporarilyUnavailable ? 'Delivery isn’t available here.' : '',
        result.needsConfirmation ? 'Location saved, but it does not appear to match the written address. Please check both carefully before ordering.' : '',
        result.degraded ? 'Location saved. Map verification is not available yet, so please check your written address before ordering.' : '',
      ].filter(Boolean).join(' ');
      if (warnings) setNotice(warnings);
      // Account-scoped selection result consumed via store; navigate back once.
      setTimeout(() => { if (router.canGoBack()) router.back(); else router.replace('/addresses'); }, warnings ? 1200 : 0);
    } catch (cause) {
      setError(cause instanceof Error && cause.message.includes('outside') ? 'We do not deliver to this location yet. Choose another address or contact support.' : 'Couldn’t confirm this location.');
    }
  };

  useAgentTarget('location-confirm.use-current', { measure: () => measureNode(useCurrentRef.current), activate: () => { if (!locating) void locate(); }, meta: { label: 'Use current location button', kind: 'button' } });
  // SENSITIVE: confirming the location commits the address — measure only, a human taps it.
  useAgentTarget('location-confirm.confirm', { measure: () => measureNode(confirmRef.current), meta: { label: 'Confirm location button', kind: 'sensitive' } });
  useAgentTarget('location-confirm.not-now', { measure: () => measureNode(notNowRef.current), activate: () => { if (router.canGoBack()) router.back(); else router.replace('/home'); }, meta: { label: 'Not now button', kind: 'button' } });

  if (!id) return (
    <Screen><ScrollView {...agentScroll.props} contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12 }]} showsVerticalScrollIndicator={false}>
      <PageHeader title="Confirm location" />
      <Card><AppText style={shared.body}>Address not found.</AppText></Card>
    </ScrollView></Screen>
  );

  if (!addr) return (
    <Screen><ScrollView {...agentScroll.props} contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12 }]} showsVerticalScrollIndicator={false}>
      <PageHeader title="Confirm location" />
      <CardListSkeleton count={1} label="Loading address" />
    </ScrollView></Screen>
  );

  return (
    <Screen>
      <ScrollView {...agentScroll.props} contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12 }]} showsVerticalScrollIndicator={false}>
        <PageHeader title="Confirm location" sub={addr.line1} />
        <Card>
          <AppText style={shared.label}>{addr.line1}</AppText>
          <AppText style={shared.body}>When you are at this address, tap Use current location. This lets us check if we can deliver there.</AppText>
          <AppText style={shared.muted}>We use Ola Maps to check the address against your location.</AppText>
        </Card>
        <Card>
          <View ref={useCurrentRef}><Button label="Use current location" icon="locate-outline" variant="soft" loading={locating} onPress={() => void locate()} /></View>
          {!!device && <AppText style={shared.muted}>Selected: {device}</AppText>}
          {!!error && <AppText accessibilityLiveRegion="polite" style={styles.error}>{error}</AppText>}
          <View ref={confirmRef}><Button label="Confirm location" fullWidth disabled={!point || busy || locating} loading={busy} onPress={() => void confirm()} /></View>
          <View ref={notNowRef}><Button label="Not now" variant="soft" fullWidth onPress={() => { if (router.canGoBack()) router.back(); else router.replace('/home'); }} /></View>
        </Card>
        {!!notice && <Card><AppText style={shared.body}>{notice}</AppText></Card>}
      </ScrollView>
    </Screen>
  );
}
const styles = StyleSheet.create({ error: { color: colors.danger } });
