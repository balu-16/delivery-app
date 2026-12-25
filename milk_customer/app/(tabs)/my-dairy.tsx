import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Screen } from '@/components/ui/Screen';
import { Card, ErrorBanner, formatPaise, Heading, shared } from '@/components/connected/Shared';
import { CardListSkeleton } from '@/components/animations/Skeleton';
import { colors, fonts } from '@/constants/theme';
import { useCustomer } from '@/src/store/customer';
import { measureNode, useAgentList, useAgentScroller, useAgentTarget } from '@/store/agentUiStore';
import { flatListScrollToKey } from '@/src/agent/use-agent-scroll';
import { useRefresh } from '@/hooks/useRefresh';
import { belongsToGroup, statusLabel, type OrderGroup } from '@/src/utils/order-groups';
import { MiloTypeButton } from '@/components/connected/MiloTypeButton';
import { AgentInfo } from '@/components/ui/AgentInfo';

const date = (value: string) => {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : dateFormatter.format(d);
};
const dateFormatter = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });

type FilterKey = OrderGroup;

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'active', label: 'In progress' },
  { key: 'delivered', label: 'Delivered' },
  { key: 'cancelled', label: 'Cancelled' },
];

// Client-side fallback grouping: when server ignores ?group=, we already filtered in store.
// This component also defensively filters by status to keep UI correct on old servers.
function OrderCard({ orderId, orderNumber, status, placedAt, totalPaise, agentTargetId }: { orderId: string; orderNumber: string; status: string; placedAt: string; totalPaise: string; agentTargetId?: string }) {
  const orderRef = useRef<ComponentRef<typeof View>>(null);
  useAgentTarget(`orders:${orderId}`, { measure: () => measureNode(orderRef.current), activate: () => router.push({ pathname: '/orders/[orderId]', params: { orderId } }), meta: { label: `Order ${orderNumber}, ${statusLabel(status)}, ${date(placedAt)}, ${formatPaise(totalPaise)}`, kind: 'card' } });
  useAgentTarget(agentTargetId ?? '', { measure: () => measureNode(orderRef.current), activate: () => router.push({ pathname: '/orders/[orderId]', params: { orderId } }), meta: { label: `Latest order ${orderNumber}, ${statusLabel(status)}, ${formatPaise(totalPaise)}`, kind: 'card' } });
  return (
    <Card>
      <View ref={orderRef} style={shared.row}>
        <View style={{ flex: 1 }}>
          <AppText style={shared.label}>Order {orderNumber}</AppText>
          <AppText style={shared.muted}>{date(placedAt)} · {statusLabel(status)}</AppText>
        </View>
        <AppText style={styles.total}>{formatPaise(totalPaise)}</AppText>
      </View>
      {/* agent-exempt: same action as the registered orders:<id> card above */}
      <Button label="View details" variant="soft" size="sm" onPress={() => router.push({ pathname: '/orders/[orderId]', params: { orderId } })} />
    </Card>
  );
}

/** Order-group filter chip: registers as a screen-agent target while listed. */
function GroupChip({ filterKey, label, selected, onPress }: { filterKey: FilterKey; label: string; selected: boolean; onPress: () => void }) {
  const ref = useRef<ComponentRef<typeof Pressable>>(null);
  useAgentTarget(`my-dairy.filter:${filterKey}`, { measure: () => measureNode(ref.current), activate: onPress, meta: { label: `${label} filter`, kind: 'button', state: { selected } } });
  return (
    <Pressable
      ref={ref}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${label} filter`}
      accessibilityState={{ selected }}
      style={[styles.chip, selected && styles.chipActive]}
    >
      <AppText style={[styles.chipText, selected && styles.chipTextActive]}>{label}</AppText>
    </Pressable>
  );
}

export default function MyDairy() {
  const insets = useSafeAreaInsets();
  const orders = useCustomer(s => s.orders);
  const ordersGroup = useCustomer(s => s.ordersGroup);
  const ordersCursor = useCustomer(s => s.ordersCursor);
  const ordersLoad = useCustomer(s => s.ordersLoad);
  const activityLoad = useCustomer(s => s.activityLoad);
  const loadActivity = useCustomer(s => s.loadActivity);
  const [localGroup, setLocalGroup] = useState<FilterKey>(ordersGroup ?? 'all');
  const [cursorByGroup, setCursorByGroup] = useState<Partial<Record<FilterKey, string | null>>>({});
  const listRef = useRef<FlatList>(null);
  const exploreRef = useRef<ComponentRef<typeof View>>(null);
  const retryRef = useRef<ComponentRef<typeof View>>(null);
  const previewRef = useRef<ComponentRef<typeof View>>(null);
  const loadMoreRef = useRef<ComponentRef<typeof View>>(null);
  useAgentTarget('my-dairy.explore', { measure: () => measureNode(exploreRef.current), activate: () => router.push('/products'), meta: { label: 'Explore products button', kind: 'button' } });
  useAgentTarget('my-dairy.retry', { measure: () => measureNode(retryRef.current), activate: () => { void loadActivity({ group: localGroup }); }, meta: { label: 'Try again button', kind: 'button' } });
  useAgentTarget('my-dairy.preview-view-order', { measure: () => measureNode(previewRef.current), activate: () => { if (preview) router.push({ pathname: '/orders/[orderId]', params: { orderId: preview.orderId } }); }, meta: { label: 'View order button', kind: 'button' } });
  useAgentTarget('my-dairy.load-more', { measure: () => measureNode(loadMoreRef.current), activate: () => { if (loading || !ordersCursor) return; void loadActivity({ group: localGroup, cursor: ordersCursor }).then(() => { const c = useCustomer.getState().ordersCursor; if (c) setCursorByGroup(prev => ({ ...prev, [localGroup]: c })); }); }, meta: { label: 'Load more orders button', kind: 'button' } });

  // Preserve filter across navigation; sync store group when user switches chips.
  useEffect(() => {
    if (ordersGroup !== localGroup) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLocalGroup(ordersGroup ?? 'all');
    }
  }, [ordersGroup]); // eslint-disable-line

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadActivity({ group: localGroup, silent: false, cursor: cursorByGroup[localGroup] ?? undefined });
  }, [localGroup]); // eslint-disable-line

  const { refreshing, onRefresh } = useRefresh(async () => {
    await loadActivity({ group: localGroup, silent: true, cursor: cursorByGroup[localGroup] ?? undefined });
  });

  // Revalidate on return, deduped so rapid focus events don't refetch.
  const lastFocusRef = useRef(0);
  useFocusEffect(useCallback(() => {
    const now = Date.now();
    if (now - lastFocusRef.current < 15_000) return;
    lastFocusRef.current = now;
    void loadActivity({ group: localGroup, silent: true });
  }, [loadActivity, localGroup]));

  // Client-side defensive re-filter for tab correctness when server is old.
  const filtered = useMemo(() => {
    if (localGroup === 'all') return orders;
    // Store already filtered; re-apply for safety if needed.
    return orders.filter(o => belongsToGroup(o.status, localGroup));
  }, [orders, localGroup]);

  // Most recent trackable active order (server order is not guaranteed; pick newest placedAt).
  const previewActive = localGroup === 'delivered' || localGroup === 'cancelled' ? [] : filtered.filter(o => belongsToGroup(o.status, 'active'));
  const preview = previewActive.length
    ? [...previewActive].sort((a, b) => new Date(b.placedAt).getTime() - new Date(a.placedAt).getTime())[0] ?? null
    : null;

  const loadState = ordersLoad ?? activityLoad.orders;
  const loading = loadState === 'idle' || loadState === 'loading';
  const error = loadState === 'error';

  const onGroup = (g: FilterKey) => {
    setLocalGroup(g);
    // Preserve scroll position per group is handled by FlatList remount via key; we keep previous list instance per group via separate FlatLists? Use key prop.
    setTimeout(() => listRef.current?.scrollToOffset({ offset: 0, animated: false }), 0);
  };

  const renderItem = ({ item, index }: { item: (typeof filtered)[number]; index: number }) => (
    <OrderCard orderId={item.orderId} orderNumber={item.orderNumber} status={item.status} placedAt={item.placedAt} totalPaise={item.totalPaise} agentTargetId={index === 0 ? 'orders.latest' : undefined} />
  );

  // Agent: scroll the order list and reach any order, including ones
  // scrolled off screen (scroll-to-item by order id).
  const listOffsetRef = useRef(0);
  const scrollListBy = useCallback((dy: number) => {
    listRef.current?.scrollToOffset({ offset: Math.max(0, listOffsetRef.current + dy), animated: true });
  }, []);
  useAgentScroller(true, scrollListBy);
  useAgentList('orders', true, {
    items: filtered.map(item => ({ key: item.orderId, label: `Order ${item.orderNumber}, ${statusLabel(item.status)}, ${date(item.placedAt)}, ${formatPaise(item.totalPaise)}` })),
    ...(ordersCursor ? { total: filtered.length + 1 } : {}),
    scrollToKey: (key) => flatListScrollToKey(listRef.current, filtered, item => item.orderId, key),
  });
  const emptyText = localGroup === 'all' ? 'No orders yet' : localGroup === 'active' ? 'No orders in progress' : localGroup === 'delivered' ? 'No delivered orders yet' : 'No cancelled orders';

  return (
    <Screen>
      <FlatList
        ref={listRef}
        key={localGroup}
        onScroll={(event) => { listOffsetRef.current = event.nativeEvent.contentOffset.y; }}
        scrollEventThrottle={16}
        onScrollToIndexFailed={(info) => listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: true })}
        data={filtered}
        renderItem={renderItem}
        keyExtractor={item => item.orderId}
        contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12, flexGrow: 1 }]}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.green} />}
        ListHeaderComponent={
          <View style={{ gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}><View style={{ flex: 1 }}><Heading title="My Dairy" sub="Your orders in one place" /></View><MiloTypeButton /></View>
            <ErrorBanner />
            {/* Group chips */}
            <View style={styles.chips}>
              {FILTERS.map(f => (
                <GroupChip key={f.key} filterKey={f.key} label={f.label} selected={localGroup === f.key} onPress={() => onGroup(f.key)} />
              ))}
            </View>
            <AppText style={styles.section}>Orders</AppText>
            {/* Lightweight live preview above list in All and In progress */}
            {preview && (
              <Card style={styles.preview}>
                <AppText style={shared.label}>Live update</AppText>
                <AppText style={shared.muted}>Order {preview.orderNumber} · {statusLabel(preview.status)}</AppText>
                <View style={shared.row}>
                  <View ref={previewRef}><Button label="View order" variant="soft" size="sm" onPress={() => router.push({ pathname: '/orders/[orderId]', params: { orderId: preview.orderId } })} /></View>
                  <AppText style={styles.total}>{formatPaise(preview.totalPaise)}</AppText>
                </View>
              </Card>
            )}
            {loading ? <CardListSkeleton label="Loading orders" /> : error ? (
              <Card><AppText style={shared.body}>Couldn’t load orders.</AppText><View ref={retryRef}><Button label="Try again" variant="soft" size="sm" onPress={() => void loadActivity({ group: localGroup })} /></View></Card>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          !loading && !error ? (
            <Card>
              <AgentInfo agentId="my-dairy.empty" label={emptyText}><AppText style={shared.label}>{emptyText}</AppText></AgentInfo>
              <AppText style={shared.muted}>Your fresh deliveries will appear here.</AppText>
              <View ref={exploreRef}><Button label="Explore products" variant="soft" size="sm" onPress={() => router.push('/products')} /></View>
            </Card>
          ) : undefined
        }
        ListFooterComponent={ordersCursor ? (
          <View ref={loadMoreRef}><Button
            label="Load more"
            variant="soft"
            size="sm"
            loading={loading}
            onPress={() =>
              void loadActivity({ group: localGroup, cursor: ordersCursor }).then(() => {
                const c = useCustomer.getState().ordersCursor;
                if (c) setCursorByGroup(prev => ({ ...prev, [localGroup]: c }));
              })
            }
          /></View>
        ) : undefined}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  section: { fontFamily: fonts.semibold, fontSize: 17, color: colors.brownDark },
  total: { fontFamily: fonts.semibold, color: colors.green },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 20, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  chipActive: { backgroundColor: colors.green, borderColor: colors.green },
  chipText: { fontSize: 12, fontFamily: fonts.semibold, color: colors.textSecondary },
  chipTextActive: { color: colors.inverse },
  preview: { borderColor: colors.green, borderWidth: 1 },
});
