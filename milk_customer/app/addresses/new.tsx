import { router } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Screen } from '@/components/ui/Screen';
import { PageHeader } from '@/components/connected/PageHeader';
import { AddressForm } from '@/components/connected/AddressForm';
import { Card, shared } from '@/components/connected/Shared';
import { colors } from '@/constants/theme';
import { useCustomer } from '@/src/store/customer';
import { UUID_RE } from '@/src/utils/order-groups';
import { measureNode, useAgentTarget } from '@/store/agentUiStore';
import { useAgentScrollView } from '@/src/agent/use-agent-scroll';

export default function NewAddressPage() {
  const insets = useSafeAreaInsets();
  const agentScroll = useAgentScrollView();
  const addAddress = useCustomer(s => s.addAddress);
  const saving = useCustomer(s => s.addressBusy);
  const [notice, setNotice] = useState('');
  // VX8 audit: single-owner delayed navigation — Got-it/hardware-back
  // clears the pending timer so it cannot pop the destination screen.
  const navTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const navigateBack = () => {
    if (navTimerRef.current) { clearTimeout(navTimerRef.current); navTimerRef.current = null; }
    if (router.canGoBack()) router.back(); else router.replace('/addresses');
  };
  useEffect(() => () => { if (navTimerRef.current) clearTimeout(navTimerRef.current); }, []);

  const onSave = async (value: { line1: string; line2?: string; pincode: string; contactName: string; contactPhone: string; lat?: number; lng?: number }) => {
    const result = await addAddress({ line1: value.line1, ...(value.line2 ? { line2: value.line2 } : {}), pincode: value.pincode, contactName: value.contactName, contactPhone: value.contactPhone, ...(value.lat !== undefined && value.lng !== undefined ? { lat: value.lat, lng: value.lng } : {}) } as never);
    const warnings = [
      result.locationNeeded ? 'Address saved. When you are at this address, confirm your location to check delivery and order.' : '',
      result.needsConfirmation ? 'The entered address differs from the selected location. Check the pin and address carefully.' : result.degraded ? 'The address could not be independently verified. Check your selected location carefully.' : '',
      result.temporarilyUnavailable ? 'Delivery is temporarily unavailable at this address.' : '',
    ].filter(Boolean).join(' ');
    if (warnings) {
      // Caller consumes result via account state; still navigate back once per §3 contract.
      setNotice(warnings);
      // Navigate back after showing notice via parent; for simplicity show inline then back.
      navTimerRef.current = setTimeout(() => { navTimerRef.current = null; if (router.canGoBack()) router.back(); else router.replace('/addresses'); }, 1200);
    } else {
      navigateBack();
    }
  };

  const gotItRef = useRef<ComponentRef<typeof View>>(null);
  useAgentTarget('address-new.got-it', { measure: () => measureNode(gotItRef.current), activate: navigateBack, meta: { label: 'Got it button', kind: 'button' } });

  return (
    <Screen>
      <ScrollView {...agentScroll.props} keyboardShouldPersistTaps="handled" contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12 }]} showsVerticalScrollIndicator={false}>
        <PageHeader title="Add address" sub="Delivery address" onBack={() => router.canGoBack() ? router.back() : router.push('/addresses')} />
        {!!notice && <Card><AppText style={shared.body}>{notice}</AppText><View ref={gotItRef}><Button label="Got it" size="sm" variant="soft" onPress={navigateBack} /></View></Card>}
        <AddressForm onSave={onSave} saving={saving} saveLabel="Save address" />
        <AppText style={[shared.muted, styles.foot]}>Saved addresses are scoped to your account. Drafts stay on this phone until saved.</AppText>
      </ScrollView>
    </Screen>
  );
}
const styles = StyleSheet.create({ foot: { marginTop: 8 } });
