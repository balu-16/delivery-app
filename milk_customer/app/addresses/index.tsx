import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, type ComponentRef } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { showDialog } from '@/src/ui/dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Screen } from '@/components/ui/Screen';
import { PageHeader } from '@/components/connected/PageHeader';
import { Card, ErrorBanner, shared } from '@/components/connected/Shared';
import { CardListSkeleton } from '@/components/animations/Skeleton';
import { colors } from '@/constants/theme';
import { useCustomer } from '@/src/store/customer';
import { useRefresh } from '@/hooks/useRefresh';

import { measureNode, useAgentTarget } from '@/store/agentUiStore';
import { pickLabel, useAgentScrollView } from '@/src/agent/use-agent-scroll';

function AddressesRow({ id, line1, subText, selected, locationNeeded, isDefault, onSelect, onDelete, onEdit, onConfirmLocation }: { id: string; line1: string; subText: string; selected: boolean; locationNeeded: boolean; isDefault: boolean; onSelect: () => void; onDelete: () => void; onEdit: () => void; onConfirmLocation: () => void }) {
  const rowRef = useRef<ComponentRef<typeof Pressable>>(null);
  const delRef = useRef<ComponentRef<typeof View>>(null);
  const editRef = useRef<ComponentRef<typeof View>>(null);
  const confirmRef = useRef<ComponentRef<typeof View>>(null);
  useAgentTarget(`addresses.card:${id}`, { measure: () => measureNode(rowRef.current), activate: onSelect, meta: { label: `Saved address ${line1}`, kind: 'button' } });
  useAgentTarget(`addresses.edit:${id}`, { measure: () => measureNode(editRef.current), activate: onEdit, meta: { label: 'Edit saved address button', kind: 'button' } });
  useAgentTarget(`addresses.delete:${id}`, { measure: () => measureNode(delRef.current), meta: { label: 'Delete saved address button', kind: 'sensitive' } });
  useAgentTarget(locationNeeded ? `addresses.confirm-location:${id}` : '', { measure: () => measureNode(confirmRef.current), activate: onConfirmLocation, meta: { label: 'Confirm location button', kind: 'button' } });
  return (
    <Pressable ref={rowRef} onPress={onSelect} accessibilityRole="button" accessibilityLabel={`Select address ${line1}`}>
      <Card>
        <AppText style={shared.label}>{line1} {selected ? '✓' : ''}</AppText>
        <AppText style={shared.muted}>{subText}</AppText>
        {locationNeeded && <AppText style={styles.warn}>Location needed · Tap to confirm</AppText>}
        <View style={shared.row}>
          <View ref={editRef}><Button label="Edit" variant="ghost" size="sm" onPress={onEdit} /></View>
          <View ref={delRef}><Button label="Delete" variant="ghost" size="sm" onPress={onDelete} /></View>
          {locationNeeded ? <View ref={confirmRef}><Button label="Confirm location" variant="soft" size="sm" onPress={onConfirmLocation} /></View> : <AppText style={shared.muted}>{isDefault ? 'Default' : ''}</AppText>}
        </View>
      </Card>
    </Pressable>
  );
}

export default function AddressesPage() {
  const insets = useSafeAreaInsets();
  const addresses = useCustomer(s => s.addresses);
  const selectedAddress = useCustomer(s => s.selectedAddress);
  const locationRequired = useCustomer(s => s.locationRequired);
  const chooseAddress = useCustomer(s => s.chooseAddress);
  const refreshAddresses = useCustomer(s => s.refreshAddresses);
  const removeAddress = useCustomer(s => s.removeAddress);
  const loading = useCustomer(s => s.addressBusy);
  const addNewBottomRef = useRef<ComponentRef<typeof View>>(null);
  const addNewEmptyRef = useRef<ComponentRef<typeof View>>(null);
  useAgentTarget('addresses.add-new', { measure: async () => (await measureNode(addNewBottomRef.current)) ?? measureNode(addNewEmptyRef.current), activate: () => router.push('/addresses/new'), meta: { label: 'Add address button', kind: 'button' } });

  useFocusEffect(useCallback(() => { void refreshAddresses().catch(() => undefined); }, [refreshAddresses]));
  const { refreshing, onRefresh } = useRefresh(() => refreshAddresses());

  const onSelect = async (id: string) => {
    const addr = addresses.find(a => a.id === id);
    if (!addr) return;
    if (locationRequired && !addr.point) {
      router.push({ pathname: '/addresses/[addressId]/location', params: { addressId: id } });
      return;
    }
    try { await chooseAddress(id); if (router.canGoBack()) router.back(); else router.replace('/home'); } catch { /* error shown via banner */ }
  };

  const onDelete = (id: string) => {
    // Destructive confirm: in-app dialog (agent-visible; Delete stays a human tap).
    showDialog('Delete this address?', 'This address will be removed from your saved addresses.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => { void removeAddress(id).catch(() => undefined); } },
    ]);
  };

  const agentScroll = useAgentScrollView({ listId: 'addresses', items: addresses.map(item => ({ key: item.id, label: pickLabel(item) })), targetIdFor: (key) => `addresses.card:${key}` });
  return (
    <Screen>
      <ScrollView {...agentScroll.props} contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12, flexGrow: 1 }]} showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.green} />}>
        <PageHeader title="Addresses" sub="Choose or manage your delivery addresses" onBack={() => router.canGoBack() ? router.back() : router.replace('/profile')} />
        <ErrorBanner />
        {loading && addresses.length === 0 ? <CardListSkeleton count={2} label="Loading addresses" /> : addresses.length === 0 ? (
          <Card><AppText style={shared.body}>No saved addresses yet.</AppText><AppText style={shared.muted}>Add an address to start ordering.</AppText><View ref={addNewEmptyRef}><Button label="Add address" variant="soft" size="sm" onPress={() => router.push('/addresses/new')} /></View></Card>
        ) : (
          addresses.map(addr => (
            <AddressesRow key={addr.id} id={addr.id} line1={addr.line1} subText={[addr.line2, addr.pincode].filter(Boolean).join(', ')} selected={selectedAddress === addr.id} locationNeeded={!!locationRequired && !addr.point} isDefault={!!addr.isDefault} onSelect={() => void onSelect(addr.id)} onDelete={() => onDelete(addr.id)} onEdit={() => router.push({ pathname: '/addresses/[addressId]/edit', params: { addressId: addr.id } })} onConfirmLocation={() => router.push({ pathname: '/addresses/[addressId]/location', params: { addressId: addr.id } })} />
          ))
        )}
        <View ref={addNewBottomRef}><Button label="Add address" variant="soft" fullWidth icon="add" onPress={() => router.push('/addresses/new')} /></View>
      </ScrollView>
    </Screen>
  );
}
const styles = StyleSheet.create({ warn: { color: colors.danger, fontSize: 12 } });
