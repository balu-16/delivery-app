import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Screen } from '@/components/ui/Screen';
import { PageHeader } from '@/components/connected/PageHeader';
import { Card, ErrorBanner, formatPaise, shared } from '@/components/connected/Shared';
import DeliveryMap from '@/components/connected/DeliveryMap';
import { CardListSkeleton, SkeletonBlock } from '@/components/animations/Skeleton';
import { colors } from '@/constants/theme';
import { customerDetailsApi, type CustomerOrder } from '@/src/api/customer';
import { measureNode, useAgentTarget } from '@/store/agentUiStore';
import { accessToken } from '@/src/auth/session';
import { startOrderRealtime } from '@/src/orderRealtime';
import { useCustomer } from '@/src/store/customer';
import { useRefresh } from '@/hooks/useRefresh';
import { UUID_RE, isCancellable, isTrackable, statusLabel } from '@/src/utils/order-groups';
import { useAgentScrollView } from '@/src/agent/use-agent-scroll';
import { AgentInfo } from '@/components/ui/AgentInfo';

const dateFormatter = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
const formatDate = (v: string) => {
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : dateFormatter.format(d);
};

export default function OrderDetailPage() {
  const insets = useSafeAreaInsets();
  const agentScroll = useAgentScrollView();
  const params = useLocalSearchParams<{ orderId?: string }>();
  const rawId = typeof params.orderId === 'string' ? params.orderId : '';
  const valid = UUID_RE.test(rawId);
  const orderId = valid ? rawId : null;

  const cached = useCustomer(s => (orderId ? s.orders.find(o => o.orderId === orderId) : undefined));
  const loadActivity = useCustomer(s => s.loadActivity);
  const cancelOrder = useCustomer(s => s.cancelOrder);
  const reorder = useCustomer(s => s.reorder);
  const busy = useCustomer(s => s.orderBusyId !== null);
  const orderBusyId = useCustomer(s => s.orderBusyId);
  const codeBtnRef = useRef<ComponentRef<typeof View>>(null);
  const cancelBtnRef = useRef<ComponentRef<typeof View>>(null);
  const cancelConfirmRef = useRef<ComponentRef<typeof View>>(null);
  const reorderBtnRef = useRef<ComponentRef<typeof View>>(null);
  const keepBtnRef = useRef<ComponentRef<typeof View>>(null);
  const supportHelpRef = useRef<ComponentRef<typeof View>>(null);
  const contactSupportRef = useRef<ComponentRef<typeof View>>(null);
  const retryRef = useRef<ComponentRef<typeof View>>(null);
  const backListRef = useRef<ComponentRef<typeof View>>(null);
  const justPlaced = useCustomer(s => s.lastOrder);

  const [order, setOrder] = useState<CustomerOrder | null>(cached ?? null);
  const [tracking, setTracking] = useState('');
  const [riderLocation, setRiderLocation] = useState<{ lat: number; lng: number; at: string } | null>(null);
  const [destination, setDestination] = useState<{ lat: number; lng: number } | null>(null);
  const [trackingRoute, setTrackingRoute] = useState<{ lat: number; lng: number }[] | null>(null);
  const [trackingLoading, setTrackingLoading] = useState(false);
  const [code, setCode] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const requestId = useRef(0);
  const trackingRequest = useRef(0);

  // Keep cached identity immediately; hydrate detail separately.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (cached) setOrder(prev => (prev?.orderId === cached.orderId ? prev : cached));
  }, [cached?.orderId, cached?.status]); // eslint-disable-line

  const fetchOrder = useCallback(async () => {
    if (!orderId) return;
    const id = ++requestId.current;
    setLoading(true);
    setLoadError(false);
    try {
      const detail = await customerDetailsApi.order(await accessToken(), orderId);
      if (requestId.current === id) setOrder(detail);
    } catch {
      if (requestId.current === id) {
        if (!order) setLoadError(true);
      }
    } finally {
      if (requestId.current === id) setLoading(false);
    }
  }, [orderId, order?.orderId]); // eslint-disable-line

  useEffect(() => {
    if (!orderId) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchOrder();
  }, [orderId]);

  // Tracking: fetch independently; preserve last snapshot on failure.
  const fetchTracking = useCallback(async () => {
    if (!orderId) return;
    const id = ++trackingRequest.current;
    setTrackingLoading(true);
    try {
      const data = await customerDetailsApi.tracking(await accessToken(), orderId);
      if (trackingRequest.current !== id) return;
      // Keep the live GPS snapshot (server revokes it outside ASSIGNED..ARRIVED).
      setRiderLocation(data.riderLocation ?? null);
      setDestination(data.destination ?? null);
      setTrackingRoute(data.route ?? null);
      if (data.eta) setTracking(`${statusLabel(data.taskStatus)} · ${data.eta.minMinutes}–${data.eta.maxMinutes} min`);
      else setTracking(statusLabel(data.taskStatus));
    } catch {
      if (trackingRequest.current !== id) return;
      // Availability message while GPS/assignment unavailable — keep prior order usable.
      setTracking(prev => prev || 'Tracking will appear when a delivery partner is assigned.');
    } finally {
      if (trackingRequest.current === id) setTrackingLoading(false);
    }
  }, [orderId]);

  // Subscribe only while visible active order needs updates.
  const needsTracking = !!order && isTrackable(order.status);
  useEffect(() => {
    if (!orderId || !needsTracking) return;
    let active = true;
    let last = 0;
    const refresh = () => {
      const now = Date.now();
      if (now - last < 10000) return;
      last = now;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      void fetchTracking();
    };
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchTracking();
    let stop: (() => void) | undefined;
    try {
      stop = startOrderRealtime(orderId, refresh, () => {
        void fetchTracking();
        void loadActivity({ silent: true }).catch(() => undefined);
        void accessToken().then(t => customerDetailsApi.order(t, orderId)).then(o => { if (active) setOrder(o); }).catch(() => undefined);
      });
    } catch { /* polling fallback */ }
    const timer = setInterval(() => void fetchTracking(), 30000);
    return () => { active = false; clearInterval(timer); stop?.(); };
  }, [orderId, needsTracking, fetchTracking, loadActivity]);

  const { refreshing, onRefresh } = useRefresh(async () => {
    if (!orderId) return;
    await Promise.allSettled([fetchOrder(), fetchTracking()]);
    void loadActivity({ silent: true }).catch(() => undefined);
  });

  // Live rider map pins: rider only (server owns custody-window revocation).
  // Stale snapshots (>2 min) stay visible but labelled — never hidden silently.
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const riderStale = riderLocation ? clock - new Date(riderLocation.at).getTime() > 120_000 : false;
  const mapPins = useMemo(() => {
    const pins = riderLocation ? [{ id: 'rider', lat: riderLocation.lat, lng: riderLocation.lng, label: 'R', color: '#3d6d15' }] : [];
    if (destination) pins.push({ id: 'destination', lat: destination.lat, lng: destination.lng, label: 'H', color: '#b3540e' });
    return pins;
  }, [riderLocation, destination]);
  // AF6: prefer the server road route (maps directions polyline); fall back
  // to a straight rider->destination connector when directions unavailable.
  const mapRoute = useMemo(
    () => {
      if (trackingRoute && trackingRoute.length >= 2) return trackingRoute;
      return riderLocation && destination ? [{ lat: riderLocation.lat, lng: riderLocation.lng }, { lat: destination.lat, lng: destination.lng }] : undefined;
    },
    [trackingRoute, riderLocation, destination],
  );

  const showCode = async () => {
    if (!orderId) return;
    try {
      const r = await customerDetailsApi.deliveryCode(await accessToken(), orderId);
      setCode(r.code);
    } catch {
      setCode('A delivery code is not available yet.');
    }
  };

  const handleCancel = async () => {
    if (!order) return;
    const ok = await cancelOrder(order.orderId);
    if (ok) {
      setConfirmCancel(false);
      // Update order cache snapshot locally.
      const updated = await customerDetailsApi.order(await accessToken(), order.orderId).catch(() => null);
      if (updated) setOrder(updated);
      else setOrder(prev => (prev ? { ...prev, status: 'CANCELLED' } : prev));
    }
  };

  const handleReorder = async () => {
    if (!order) return;
    const ok = await reorder(order.orderId);
    if (ok) router.push('/cart');
  };

  useAgentTarget('orders.delivery-code', { measure: () => measureNode(codeBtnRef.current), activate: () => { void showCode(); }, meta: { label: 'Show delivery code button', kind: 'button' } });
  useAgentTarget('orders.cancel', { measure: () => measureNode(cancelBtnRef.current), meta: { label: 'Cancel order button', kind: 'sensitive' } });
  useAgentTarget('orders.cancel-confirm', { measure: () => measureNode(cancelConfirmRef.current), meta: { label: 'Yes cancel order button', kind: 'sensitive' } });
  useAgentTarget('orders.reorder', { measure: () => measureNode(reorderBtnRef.current), activate: () => { if (busy && orderBusyId !== order?.orderId) return; void handleReorder(); }, meta: { label: 'Add items to cart again (reorder) button', kind: 'button' } });
  useAgentTarget('orders.keep-order', { measure: () => measureNode(keepBtnRef.current), activate: () => setConfirmCancel(false), meta: { label: 'Keep order button', kind: 'button' } });
  useAgentTarget('orders.support-help', { measure: () => measureNode(supportHelpRef.current), activate: () => { if (order?.orderId) router.push({ pathname: '/support', params: { orderId: order.orderId } } as never); }, meta: { label: 'Need help with this order button', kind: 'button' } });
  useAgentTarget('orders.contact-support', { measure: () => measureNode(contactSupportRef.current), activate: () => { if (order?.orderId) router.push({ pathname: '/support', params: { orderId: order.orderId } } as never); }, meta: { label: 'Contact support button', kind: 'button' } });
  useAgentTarget('orders.retry', { measure: () => measureNode(retryRef.current), activate: () => { void fetchOrder(); }, meta: { label: 'Try again button', kind: 'button' } });
  useAgentTarget('orders.back-to-my-dairy', { measure: () => measureNode(backListRef.current), activate: () => router.replace('/my-dairy'), meta: { label: 'Back to My Dairy button', kind: 'button' } });

  if (!valid || !orderId) {
    return (
      <Screen><ScrollView {...agentScroll.props} contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12 }]} showsVerticalScrollIndicator={false}>
        <PageHeader title="Order" onBack={() => router.canGoBack() ? router.back() : router.replace('/my-dairy')} />
        <Card><AppText style={shared.body}>This order could not be opened.</AppText><View ref={backListRef}><Button label="Back to My Dairy" variant="soft" size="sm" onPress={() => router.replace('/my-dairy')} /></View></Card>
      </ScrollView></Screen>
    );
  }

  // Cold-start: cached may be missing, but we still have orderId; fetch will fill.
  if (loading && !order) {
    return (
      <Screen><ScrollView {...agentScroll.props} contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12 }]} showsVerticalScrollIndicator={false}>
        <PageHeader title="Order" onBack={() => router.canGoBack() ? router.back() : router.replace('/my-dairy')} />
        <CardListSkeleton label="Loading order" count={3} />
      </ScrollView></Screen>
    );
  }

  if (loadError && !order) {
    return (
      <Screen><ScrollView {...agentScroll.props} contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12 }]} showsVerticalScrollIndicator={false}>
        <PageHeader title="Order" onBack={() => router.canGoBack() ? router.back() : router.replace('/my-dairy')} />
        <Card><AppText style={shared.body}>Couldn’t load this order.</AppText><View ref={retryRef}><Button label="Try again" variant="soft" size="sm" onPress={() => void fetchOrder()} /></View></Card>
      </ScrollView></Screen>
    );
  }

  if (!order) {
    return (
      <Screen><ScrollView {...agentScroll.props} contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12 }]} showsVerticalScrollIndicator={false}>
        <PageHeader title="Order" onBack={() => router.canGoBack() ? router.back() : router.replace('/my-dairy')} />
        <CardListSkeleton label="Loading order" count={3} />
      </ScrollView></Screen>
    );
  }

  const isActive = isTrackable(order.status) || ['PENDING_PAYMENT', 'CONFIRMED'].includes(order.status);
  const isDelivered = order.status === 'DELIVERED';
  const isCancelledLike = ['CANCELLED', 'EXPIRED', 'PAYMENT_FAILED', 'DELIVERY_FAILED', 'RETURNED_TO_STORE'].includes(order.status);
  const cancellable = isCancellable(order.status) || (order.status === 'CONFIRMED' || order.status === 'PENDING_PAYMENT');

  return (
    <Screen>
      <ScrollView {...agentScroll.props}
        contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12, flexGrow: 1 }]}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.green} />}
      >
        {/* Header paints immediately from cached identity; detail hydrates below. */}
        <PageHeader title={`Order ${order.orderNumber}`} sub={`${formatDate(order.placedAt)} · ${statusLabel(order.status)}`} onBack={() => router.canGoBack() ? router.back() : router.replace('/my-dairy')} />
        <ErrorBanner />

        {/* Map area — top when tracking available. Mock geometry reflects plan2 freshness rules. */}
        {/* Live rider map — GPS from tracking API / realtime; text ETA below it. */}
        {isTrackable(order.status) && (
          <Card style={styles.mapCard}>
            <AppText style={shared.label}>Delivery map</AppText>
            {(riderLocation || destination) ? (
              <>
                <DeliveryMap pins={mapPins} route={mapRoute} height={220} style={{ marginVertical: 10 }} testID="order-rider-map" />
                <AppText style={shared.muted}>
                  {riderStale ? 'Last location update a few minutes ago — rider may be in a low-signal area.' : riderLocation ? 'Live location updates while your order is on the way.' : 'Your delivery destination — live rider location will appear when assigned.'}
                </AppText>
              </>
            ) : trackingLoading ? (
              <View accessibilityLabel="Loading tracking" accessibilityState={{ busy: true }}><SkeletonBlock width="90%" height={18} /></View>
            ) : (
              <AgentInfo agentId="orders.tracking" label={`Delivery progress: ${tracking || 'Preparing delivery'}`}><AppText style={shared.body}>{tracking || 'Preparing delivery…'}</AppText></AgentInfo>
            )}
            {/* When geometry/assignment/GPS unavailable we show the last confirmed stage + short message. */}
            {!riderLocation && !destination && !trackingLoading && <AgentInfo agentId="orders.map-status" label="Delivery map: live location will appear when the rider is assigned."><AppText style={shared.muted}>Live location will appear when the rider is assigned.</AppText></AgentInfo>}
            {/* Rider marker is removed by the tracking API itself when assignment ends; we never render a stale marker client-side. */}
          </Card>
        )}

        {/* Items and amount */}
        <Card>
          <AgentInfo agentId="orders.summary" label={`Items: ${order.items.map(item => `${item.name} × ${item.orderedQty} at ${formatPaise(item.unitPricePaise)} each`).join(', ')}; total ${formatPaise(order.totalPaise)}; payment ${statusLabel(order.paymentStatus)}`}><AppText style={shared.label}>Items</AppText></AgentInfo>
          {order.items.map(item => (
            <View key={item.id} style={styles.moneyRow}>
              <AppText style={[shared.body, { flex: 1 }]}>{item.name} × {item.orderedQty}</AppText>
              <AppText style={shared.body}>{formatPaise(item.unitPricePaise)} each</AppText>
            </View>
          ))}
          <View style={styles.moneyRow}><AppText style={shared.label}>Total</AppText><AppText style={shared.label}>{formatPaise(order.totalPaise)}</AppText></View>
          <AppText style={shared.muted}>Payment: {statusLabel(order.paymentStatus)}</AppText>
        </Card>

        {/* Action area — one per state */}
        <Card>
          {isActive && (
            <>
              <AppText style={shared.label}>Delivery progress</AppText>
              {tracking ? <AgentInfo agentId="orders.progress" label={`Delivery progress: ${tracking}`}><AppText style={shared.body}>{tracking}</AppText></AgentInfo> : <View accessibilityLabel="Loading delivery progress" accessibilityState={{ busy: true }}><SkeletonBlock width="75%" height={14} /></View>}
              <View ref={codeBtnRef} style={{ alignSelf: 'flex-start' }}><Button label="Show delivery code" variant="soft" size="sm" onPress={() => void showCode()} /></View>
              {!!code && <AppText style={shared.label}>{code}</AppText>}
              {cancellable && (
                confirmCancel ? (
                  <><AppText style={shared.body}>Cancel this order?</AppText>
                    <View style={shared.row}>
                      <View ref={cancelConfirmRef}><Button label="Yes, cancel" size="sm" loading={busy && orderBusyId === order.orderId} disabled={busy && orderBusyId !== order.orderId} onPress={() => void handleCancel()} /></View>
                      <View ref={keepBtnRef}><Button label="Keep order" variant="ghost" size="sm" onPress={() => setConfirmCancel(false)} /></View>
                    </View></>
                ) : (
                  <View ref={cancelBtnRef}><Button label="Cancel order" variant="outline" size="sm" onPress={() => setConfirmCancel(true)} /></View>
                )
              )}
            </>
          )}
          {isDelivered && (
            <>
              <AppText style={shared.label}>Delivered</AppText>
              <AppText style={shared.body}>Your order is complete. Totals are shown above.</AppText>
              <View ref={reorderBtnRef}><Button label="Add items to cart again" variant="soft" fullWidth loading={busy && orderBusyId === order.orderId} disabled={busy && orderBusyId !== order.orderId} onPress={() => void handleReorder()} /></View>
              {/* RECEIPT HOOK — plan2 approval is PENDING. Do not build preview/PDF here.
                  Integration point: after approval, render receipt summary + download with
                  separate download loading state. Keep this page’s totals authoritative. */}
              <AppText style={shared.muted}>Receipt PDF coming soon.</AppText>
            </>
          )}
          {isCancelledLike && (
            <>
              <AppText style={shared.label}>Status: {statusLabel(order.status)}</AppText>
              <AppText style={shared.body}>
                {order.status === 'CANCELLED' ? 'This order was cancelled. Any eligible refund will follow the usual timeline.'
                  : order.status === 'PAYMENT_FAILED' ? 'Payment did not complete. Please place a new order if you still want these items.'
                  : order.status === 'EXPIRED' ? 'This order expired before payment could be completed. Place a new order to continue.'
                  : order.status === 'DELIVERY_FAILED' ? 'Delivery could not be completed for this order. Eligible refunds are processed automatically.'
                  : order.status === 'RETURNED_TO_STORE' ? 'This order has been returned to the store. Any eligible refund will follow the usual timeline.'
                  : 'This order is no longer active.'}
              </AppText>
              <View ref={supportHelpRef}><Button label="Need help with this order" variant="soft" size="sm" onPress={() => router.push({ pathname: '/support', params: { orderId: order.orderId } } as never)} /></View>
            </>
          )}
        </Card>

        {/* Order-linked Help */}
        <Card>
          <AppText style={shared.label}>Need help?</AppText>
          <AppText style={shared.muted}>Our team can help with this order.</AppText>
          <View ref={contactSupportRef}><Button label="Contact support" variant="soft" size="sm" onPress={() => router.push({ pathname: '/support', params: { orderId: order.orderId } } as never)} /></View>
        </Card>

        {justPlaced && justPlaced.orderId === orderId && (
          <Card><AppText style={shared.body}>This order was just placed. If anything looks unexpected, you can keep the snapshot above.</AppText></Card>
        )}
      </ScrollView>
    </Screen>
  );
}
const styles = StyleSheet.create({
  moneyRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  mapCard: { minHeight: 80 },
});
