import { router, useLocalSearchParams } from 'expo-router';
import { useRef, useState, type ComponentRef } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Screen } from '@/components/ui/Screen';
import { PageHeader } from '@/components/connected/PageHeader';
import { AddressForm } from '@/components/connected/AddressForm';
import { Card, shared } from '@/components/connected/Shared';
import { CardListSkeleton } from '@/components/animations/Skeleton';
import { useCustomer } from '@/src/store/customer';
import { UUID_RE } from '@/src/utils/order-groups';
import { measureNode, useAgentTarget } from '@/store/agentUiStore';
import { useAgentScrollView } from '@/src/agent/use-agent-scroll';

export default function EditAddressPage() {
  const insets = useSafeAreaInsets();
  const agentScroll = useAgentScrollView();
  const params = useLocalSearchParams<{ addressId?: string }>();
  const id = typeof params.addressId === 'string' && UUID_RE.test(params.addressId) ? params.addressId : null;
  const addresses = useCustomer(s => s.addresses);
  const editAddress = useCustomer(s => s.editAddress);
  const saving = useCustomer(s => s.addressBusy);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const backRef = useRef<ComponentRef<typeof View>>(null);
  const reviewRef = useRef<ComponentRef<typeof View>>(null);
  useAgentTarget('address-edit.back', { measure: () => measureNode(backRef.current), activate: () => router.replace('/addresses'), meta: { label: 'Back to Addresses button', kind: 'button' } });
  useAgentTarget('address-edit.review-addresses', { measure: () => measureNode(reviewRef.current), activate: () => router.push('/addresses'), meta: { label: 'Review addresses button', kind: 'button' } });

  if (!id) return (
    <Screen><ScrollView {...agentScroll.props} contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12 }]} showsVerticalScrollIndicator={false}>
      <PageHeader title="Edit address" />
      <Card><AppText style={shared.body}>Address not found.</AppText><View ref={backRef}><Button label="Back to Addresses" variant="soft" size="sm" onPress={() => router.replace('/addresses')} /></View></Card>
    </ScrollView></Screen>
  );

  const existing = addresses.find(a => a.id === id);
  if (!existing) return (
    <Screen><ScrollView {...agentScroll.props} contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12 }]} showsVerticalScrollIndicator={false}>
      <PageHeader title="Edit address" />
      <CardListSkeleton count={1} label="Loading address" />
    </ScrollView></Screen>
  );

  const onSave = async (value: { line1: string; line2?: string; pincode: string; contactName: string; contactPhone: string; lat?: number; lng?: number }) => {
    setError('');
    try {
      const result = await editAddress(id, { line1: value.line1, ...(value.line2 !== undefined ? { line2: value.line2 } : {}), pincode: value.pincode, contactName: value.contactName, contactPhone: value.contactPhone, ...(value.lat !== undefined ? { lat: value.lat, lng: value.lng! } : {}), version: existing.version } as never);
      const warn = result.needsConfirmation ? 'The entered address differs from the saved location. Check carefully before ordering.' : result.degraded ? 'Map verification is not available yet. Check your address before ordering.' : '';
      if (warn) setNotice(warn);
      // Account state updated via store; navigate back once.
      setTimeout(() => { if (router.canGoBack()) router.back(); else router.replace('/addresses'); }, warn ? 1200 : 0);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Couldn’t save this address.';
      // Version conflict: keep draft, let customer review current address before retrying.
      if ((e as { code?: string })?.code === 'VERSION_CONFLICT' || msg.includes('conflict') || msg.includes('version')) {
        setError('This address changed on the server. Review the current address on the list and try again. Your draft is kept here.');
      } else {
        setError(msg);
        throw e;
      }
    }
  };

  return (
    <Screen>
      <ScrollView {...agentScroll.props} keyboardShouldPersistTaps="handled" contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12 }]} showsVerticalScrollIndicator={false}>
        <PageHeader title="Edit address" sub={existing.line1} />
        {!!notice && <Card><AppText style={shared.body}>{notice}</AppText></Card>}
        {!!error && <Card><AppText style={shared.body}>{error}</AppText><View ref={reviewRef}><Button label="Review addresses" variant="soft" size="sm" onPress={() => router.push('/addresses')} /></View></Card>}
        <AddressForm
          initial={{ line1: existing.line1, line2: existing.line2 ?? '', pincode: existing.pincode, contact: existing.contactName, phone: existing.contactPhone.replace(/^\+91/, '') }}
          onSave={onSave}
          saving={saving}
          saveLabel="Save changes"
        />
        <AppText style={[shared.muted, styles.foot]}>Editing keeps the same address record. Use Confirm location if the pin still needs validation.</AppText>
      </ScrollView>
    </Screen>
  );
}
const styles = StyleSheet.create({ foot: { marginTop: 8 } });
