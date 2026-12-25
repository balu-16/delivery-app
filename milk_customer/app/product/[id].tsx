import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View, type PressableInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { QuantityStepper } from '@/components/ui/QuantityStepper';
import { Screen } from '@/components/ui/Screen';
import { PageHeader } from '@/components/connected/PageHeader';
import { Card, ErrorBanner, formatPaise, shared } from '@/components/connected/Shared';
import { baseNameOf, perUnitLabelOf, quantityLabelOf } from '@/components/connected/productNames';
import { CardListSkeleton } from '@/components/animations/Skeleton';
import { ProductGallery } from '@/components/product/ProductGallery';
import { VariantDropdown } from '@/components/product/VariantDropdown';
import { RatingStars } from '@/components/product/RatingStars';
import { ReviewsSection } from '@/components/product/ReviewsSection';
import { SimilarProducts } from '@/components/product/SimilarProducts';
import { colors, fonts } from '@/constants/theme';
import { customerApi, type CatalogItem, type RatingAggregateView } from '@/src/api/customer';
import { accessToken } from '@/src/auth/session';
import { useCustomer } from '@/src/store/customer';
import { useRefresh } from '@/hooks/useRefresh';
import { UUID_RE } from '@/src/utils/order-groups';
import { measureNode, useAgentTarget } from '@/store/agentUiStore';
import { useAgentScrollView } from '@/src/agent/use-agent-scroll';

/**
 * Sticky-bar / stepper UX model (ONE coherent model, Phase 6):
 * - The quantity stepper (in the scrollable quantity card) DIRECTLY
 *   manipulates the cart quantity for the selected variant via
 *   updateCart(variantId, ±1), respecting maxPerOrder and the same
 *   pendingPlacement / out-of-stock guards as the original Add button.
 * - The sticky bottom bar is only the qty==0 entry point: when the cart
 *   qty for this variant is 0 it shows "Add to cart" (adds 1, same
 *   guards); when qty>0 it shows the in-cart count + View cart instead
 *   of ever adding again. Adjusting quantity always happens via the stepper.
 */
export default function ProductDetailPage() {
  const insets = useSafeAreaInsets();
  const agentScroll = useAgentScrollView();
  const params = useLocalSearchParams<{ id?: string; variantId?: string }>();
  const productId = typeof params.id === 'string' && UUID_RE.test(params.id) ? params.id : null;
  const variantId = typeof params.variantId === 'string' && UUID_RE.test(params.variantId) ? params.variantId : null;
  const selectedAddress = useCustomer(s => s.selectedAddress);
  const favorites = useCustomer(s => s.favorites);
  const favoritesLoaded = useCustomer(s => s.favoritesLoaded);
  const toggleFavorite = useCustomer(s => s.toggleFavorite);
  const updateCart = useCustomer(s => s.updateCart);
  const cartLines = useCustomer(s => s.cart?.lines);
  const detailAddRef = useRef<ComponentRef<typeof View>>(null);
  const detailFavRef = useRef<ComponentRef<typeof Pressable>>(null);
  const detailBackRef = useRef<ComponentRef<typeof Pressable>>(null);
  const detailChooseRef = useRef<ComponentRef<typeof View>>(null);
  const detailRetryRef = useRef<ComponentRef<typeof View>>(null);
  const qtyMinusRef = useRef<PressableInstance>(null);
  const detailPriceRef = useRef<ComponentRef<typeof View>>(null);
  const detailDescRef = useRef<ComponentRef<typeof View>>(null);
  const detailViewCartRef = useRef<ComponentRef<typeof View>>(null);
  const qtyPlusRef = useRef<PressableInstance>(null);
  const pendingPlacement = useCustomer(s => s.pendingPlacement);

  const [item, setItem] = useState<CatalogItem | null>(null);
  const [allVariants, setAllVariants] = useState<CatalogItem[]>([]);
  // REWORK-3A: variantIds sourced ONLY from preview (no availability field)
  // must never claim "In stock at this address".
  const [previewOnlyIds, setPreviewOnlyIds] = useState<ReadonlySet<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [aggregate, setAggregate] = useState<RatingAggregateView | null>(null);
  const [reviewInfo, setReviewInfo] = useState<{ count: number; hasMore: boolean } | null>(null);

  const cartQuantity = item ? Number(cartLines?.find(l => l.variantId === item.variantId)?.quantity ?? 0) : 0;
  const maxPerOrder = item && typeof item.maxPerOrder === 'number' && item.maxPerOrder > 0 ? item.maxPerOrder : Infinity;
  const outOfStockNow = item?.availability === 'OUT_OF_STOCK';
  const addBlocked = !!pendingPlacement || (!!selectedAddress && !!outOfStockNow);
  const incrementDisabled = addBlocked || cartQuantity >= maxPerOrder;
  const decrementDisabled = !!pendingPlacement || cartQuantity <= 0;

  const onIncrement = () => {
    if (!item || incrementDisabled) return;
    void updateCart(item.variantId, 1, item);
  };
  const onDecrement = () => {
    if (!item || decrementDisabled) return;
    void updateCart(item.variantId, -1, item);
  };

  useAgentTarget('product-detail.add', { measure: () => measureNode(detailAddRef.current), activate: () => { if (!item || addBlocked || cartQuantity > 0) return; void updateCart(item.variantId, 1, item); }, meta: { label: 'Add to cart button', kind: 'button' } });
  useAgentTarget('product-detail.qty-minus', { measure: () => measureNode(qtyMinusRef.current), activate: onDecrement, meta: { label: 'Decrease quantity button', kind: 'button' } });
  useAgentTarget('product-detail.qty-plus', { measure: () => measureNode(qtyPlusRef.current), activate: onIncrement, meta: { label: 'Increase quantity button', kind: 'button' } });
  useAgentTarget('product-detail.favorite', { measure: () => measureNode(detailFavRef.current), activate: () => { if (favoritesLoaded) onToggleFavorite(); }, meta: { label: 'Favorite button', kind: 'button' } });
  useAgentTarget('product-detail.back', { measure: () => measureNode(detailBackRef.current), activate: () => { if (router.canGoBack()) router.back(); else router.replace('/products'); }, meta: { label: 'Back button', kind: 'button' } });
  useAgentTarget('product-detail.choose-address', { measure: () => measureNode(detailChooseRef.current), activate: () => router.push('/addresses'), meta: { label: 'Choose address button', kind: 'button' } });
  // Measure-only INFO targets: price + description labels carry live
  // selling/MRP/per-unit and description text so the model can read the
  // latest snapshot evidence instead of guessing. Labels capped at 160.
  const priceInfoLabel = item
    ? (`Price ${formatPaise(item.sellingPaise)}${Number(item.mrpPaise) > Number(item.sellingPaise) ? `, MRP ${formatPaise(item.mrpPaise)}, ${item.discountPercent}% off` : ''}${perUnitLabelOf(item, item.sellingPaise, formatPaise) ? `, ${perUnitLabelOf(item, item.sellingPaise, formatPaise)}` : ''}`).slice(0, 160)
    : 'Price';
  const descriptionInfoLabel = item ? (item.description || 'Product details are not available.').slice(0, 140) : 'Product details are not available.';
  useAgentTarget('product-detail.price', { measure: () => measureNode(detailPriceRef.current), meta: { label: priceInfoLabel, kind: 'text' } });
  useAgentTarget('product-detail.description', { measure: () => measureNode(detailDescRef.current), meta: { label: descriptionInfoLabel, kind: 'text' } });
  useAgentTarget('product-detail.view-cart', { measure: () => measureNode(detailViewCartRef.current), activate: () => router.push('/cart'), meta: { label: 'View cart button', kind: 'button' } });
  useAgentTarget('product-detail.retry', { measure: () => measureNode(detailRetryRef.current), activate: () => setRetryCount(c => c + 1), meta: { label: 'Try again button', kind: 'button' } });

  const load = async () => {
    if (!productId) return;
    setLoading(true); setError(false);
    try {
      const token = await accessToken();
      if (!selectedAddress) {
        // No address: use preview to show product, plus every sibling that
        // shares the same base name (Apple 100 g..1000 g are separate
        // seeded products) so the Quantity selector works pre-address too.
        const page = await customerApi.catalogPreview(token);
        const items = page.items as unknown as CatalogItem[];
        const found = items.find(p => p.variantId === variantId) ?? items.find(p => p.productId === productId);
        if (!found) throw new Error('not found');
        const base = baseNameOf(found);
        const siblings = items.filter(p => p.categoryId === found.categoryId && baseNameOf(p) === base);
        setPreviewOnlyIds(new Set(siblings.map(s => s.variantId)));
        setItem(found);
        setAllVariants(siblings.length ? siblings : [found]);
        return;
      }
      // Addressed: fetch this product's variants fully (no early break),
      // then merge same-base siblings from BOTH the store's loaded catalog
      // page AND the full preview (server LIMIT 500), so cross-product
      // weights on unloaded cursor pages still appear as quantities.
      // Authoritative addressed rows (product fetch) win on variantId
      // conflicts; preview-only siblings carry preview prices.
      let cursor: string | undefined;
      let found: CatalogItem | undefined;
      const collected: CatalogItem[] = [];
      do {
        const page = await customerApi.product(token, selectedAddress, productId, cursor);
        for (const i of page.items) if (!collected.some(c => c.variantId === i.variantId)) collected.push(i);
        if (variantId) found = page.items.find(i => i.variantId === variantId) ?? found;
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
        if (collected.length > 50) break;
      } while (cursor);
      const chosen = found ?? collected[0];
      if (!chosen) throw new Error('not found');
      const base = baseNameOf(chosen);
      const merged = [...collected];
      const previewOnly = new Set<string>();
      const mergeSibling = (s: CatalogItem) => {
        if (s.categoryId === chosen.categoryId && baseNameOf(s) === base && !merged.some(m => m.variantId === s.variantId)) merged.push(s);
      };
      for (const s of (useCustomer.getState().products ?? []) as CatalogItem[]) mergeSibling(s);
      try {
        const preview = await customerApi.catalogPreview(token);
        for (const s of preview.items as unknown as CatalogItem[]) {
          const before = merged.length;
          mergeSibling(s);
          if (merged.length > before) previewOnly.add(s.variantId);
        }
      } catch { /* preview is best-effort sibling completeness */ }
      setPreviewOnlyIds(previewOnly);
      // Prefer the deep-linked variant if a merged copy is stale for it.
      const finalChosen = variantId ? merged.find(m => m.variantId === variantId) ?? chosen : chosen;
      setItem(finalChosen);
      setAllVariants(merged.length ? merged : [finalChosen]);
    } catch {
      setError(true);
    } finally { setLoading(false); }
  };

  useEffect(() => { void load(); }, [productId, variantId, selectedAddress, retryCount]); // eslint-disable-line
  const { refreshing, onRefresh } = useRefresh(async () => { await load(); });

  if (!productId) {
    return (
      <Screen><ScrollView {...agentScroll.props} contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12 }]} showsVerticalScrollIndicator={false}>
        <PageHeader title="Product" onBack={() => router.canGoBack() ? router.back() : router.replace('/products')} />
        <Card><AppText style={shared.body}>This product could not be opened.</AppText></Card>
      </ScrollView></Screen>
    );
  }

  if (loading && !item) {
    return (
      <Screen><ScrollView {...agentScroll.props} contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12 }]} showsVerticalScrollIndicator={false}>
        <PageHeader title="Product" fallbackHref="/products" />
        <CardListSkeleton count={2} label="Loading product" />
      </ScrollView></Screen>
    );
  }

  if (error && !item) {
    return (
      <Screen><ScrollView {...agentScroll.props} contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12 }]} showsVerticalScrollIndicator={false}>
        <PageHeader title="Product" fallbackHref="/products" />
        <Card><AppText style={shared.body}>Couldn’t load this product.</AppText><View ref={detailRetryRef}><Button label="Try again" variant="soft" size="sm" onPress={() => setRetryCount(c => c + 1)} /></View></Card>
      </ScrollView></Screen>
    );
  }

  if (!item) return null;

  // Audit-3 Area 2 fix: seed shape gives each weight its own productId,
  // so the heart must be group-aware (any sibling favorited), and toggling
  // clears the favorited sibling or favorites the active one — mirroring
  // Catalog.tsx tile logic. Real shape shares one productId, unaffected.
  const favoriteProductIds = allVariants.length ? allVariants.map(v => v.productId) : [item.productId];
  const isFavorite = favoriteProductIds.some(id => favorites.includes(id));
  const onToggleFavorite = () => {
    const activeId = favoriteProductIds.find(id => favorites.includes(id));
    void toggleFavorite(activeId ?? item.productId);
  };
  const outOfStock = item.availability === 'OUT_OF_STOCK';
  // REWORK-3A: preview-only rows have no availability — never claim stock.
  const stockUnknown = previewOnlyIds.has(item.variantId);
  const stockText = stockUnknown
    ? 'Availability is checked at your address.'
    : outOfStock ? 'Out of stock at this address.'
    : item.availability === 'LOW_STOCK' ? (item.remaining ? `Only ${item.remaining} left at this address.` : 'Low stock at this address.')
    : 'In stock at this address.';

  const onSelectVariant = (v: CatalogItem) => {
    if (v.variantId === item.variantId) return;
    router.setParams({ variantId: v.variantId });
    setItem(v);
  };

  const perUnit = perUnitLabelOf(item, item.sellingPaise, formatPaise);
  const familyVariantIds = allVariants.length ? allVariants.map(v => v.variantId) : [item.variantId];

  const loadSimilar = async () => {
    const token = await accessToken();
    if (selectedAddress) {
      const page = await customerApi.category(token, selectedAddress, item.categoryId);
      return page.items as unknown as CatalogItem[];
    }
    const page = await customerApi.catalogPreview(token);
    return page.items as unknown as CatalogItem[];
  };

  return (
    <Screen>
      <View style={{ flex: 1 }}>
        <ScrollView {...agentScroll.props} contentContainerStyle={[styles.scroll, { paddingBottom: 150 }]} showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.green} />}>
          <View style={styles.hero}>
            <ProductGallery images={item.images ?? []} name={item.name} height={320} />
            <Pressable ref={detailBackRef} style={[styles.circleOverlay, { top: insets.top + 12, left: 12 }]} onPress={() => router.canGoBack() ? router.back() : router.replace('/products')} accessibilityRole="button" accessibilityLabel="Go back">
              <Ionicons name="arrow-back" size={20} color={colors.brownDark} />
            </Pressable>
            <Pressable ref={detailFavRef} style={[styles.circleOverlay, styles.favorite, { top: insets.top + 12, right: 12 }]} disabled={!favoritesLoaded} onPress={onToggleFavorite} accessibilityRole="button" accessibilityLabel={`${isFavorite ? 'Remove' : 'Add'} ${item.name} ${isFavorite ? 'from' : 'to'} favorites`} accessibilityState={{ selected: isFavorite, disabled: !favoritesLoaded }}>
              <Ionicons name={isFavorite ? 'heart' : 'heart-outline'} size={22} color={isFavorite ? colors.danger : colors.textSecondary} />
            </Pressable>
          </View>

          <View style={styles.body}>
            <ErrorBanner />
            <AppText style={styles.name}>{baseNameOf(item)}</AppText>
            <View style={styles.ratingRow}>
              {aggregate ? (
                <RatingStars value={aggregate.average} count={aggregate.count} size={16} />
              ) : reviewInfo && reviewInfo.count > 0 ? (
                <AppText style={shared.muted}>{reviewInfo.count}{reviewInfo.hasMore ? '+' : ''} customer {reviewInfo.count === 1 ? 'review' : 'reviews'}</AppText>
              ) : (
                <AppText style={shared.muted}>No ratings yet</AppText>
              )}
            </View>
            <View ref={detailPriceRef} style={styles.prices}>
              <AppText style={styles.price}>{formatPaise(item.sellingPaise)}</AppText>
              {Number(item.mrpPaise) > Number(item.sellingPaise) && <AppText style={styles.mrp}>{formatPaise(item.mrpPaise)}</AppText>}
              {item.discountPercent > 0 && <AppText style={styles.discount}>{item.discountPercent}% off</AppText>}
            </View>
            {perUnit ? <AppText style={shared.muted}>{perUnit}</AppText> : null}
            <AppText style={[shared.muted, outOfStock && !stockUnknown ? styles.outOfStock : null]}>{stockText}</AppText>
            <View ref={detailDescRef}><AppText style={shared.body}>{item.description || 'Product details are not available.'}</AppText></View>
            {/* Ingredients only when supplied by catalog data — no hardcoded ingredients */}

            <Card>
              <VariantDropdown variants={allVariants.length ? allVariants : [item]} selected={item} onSelect={onSelectVariant} previewOnlyIds={previewOnlyIds} />
              <View style={styles.qtyRow}>
                <AppText style={shared.label}>Quantity</AppText>
                <QuantityStepper
                  quantity={cartQuantity}
                  max={Number.isFinite(maxPerOrder) ? maxPerOrder : 999}
                  decrementDisabled={decrementDisabled}
                  minusRef={qtyMinusRef}
                  plusRef={qtyPlusRef}
                  onIncrement={onIncrement}
                  onDecrement={onDecrement}
                />
              </View>
              {cartQuantity >= maxPerOrder && Number.isFinite(maxPerOrder) ? <AppText style={shared.muted}>Maximum {maxPerOrder} per order</AppText> : null}
              {!selectedAddress ? (
                <>
                  <AppText style={shared.muted}>Select a delivery address to see accurate availability.</AppText>
                  <View ref={detailChooseRef}><Button label="Choose address" variant="soft" size="sm" onPress={() => router.push('/addresses')} /></View>
                </>
              ) : null}
            </Card>

            <ReviewsSection variantId={item.variantId} variantIds={familyVariantIds} onAggregate={setAggregate} onReviewsLoaded={setReviewInfo} />

            <SimilarProducts
              current={item}
              familyVariantIds={familyVariantIds}
              loadItems={loadSimilar}
              reloadKey={`${selectedAddress ?? 'preview'}:${item.categoryId}:${item.productId}`}
            />

            {error && <AppText accessibilityLiveRegion="polite" style={shared.muted}>Couldn’t refresh this product.</AppText>}
          </View>
        </ScrollView>

        <View style={[styles.stickyBar, { paddingBottom: Math.max(insets.bottom, 10) }]}>
          <View style={{ flex: 1 }}>
            <AppText style={styles.stickyPrice}>{formatPaise(item.sellingPaise)}</AppText>
            <AppText style={shared.muted}>{quantityLabelOf(item) || item.variantName}</AppText>
          </View>
          {cartQuantity > 0 ? (
            <View style={styles.stickyInCart}>
              <AppText style={shared.body}>{cartQuantity} in cart</AppText>
              <View ref={detailViewCartRef}><Button label="View cart" variant="soft" size="sm" onPress={() => router.push('/cart')} /></View>
            </View>
          ) : (
            <View ref={detailAddRef} style={{ flex: 1 }}>
              <Button label="Add to cart" fullWidth disabled={addBlocked} onPress={() => { if (!addBlocked) void updateCart(item.variantId, 1, item); }} />
            </View>
          )}
        </View>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  scroll: { gap: 12, flexGrow: 1 },
  body: { paddingHorizontal: 18, gap: 12 },
  hero: { position: 'relative' },
  circleOverlay: { position: 'absolute', width: 40, height: 40, borderRadius: 20, backgroundColor: colors.surfaceRaised, alignItems: 'center', justifyContent: 'center', zIndex: 2 },
  favorite: { zIndex: 2 },
  name: { fontFamily: fonts.bold, fontSize: 22, lineHeight: 28, color: colors.brownDark },
  ratingRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: -4 },
  prices: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  price: { fontFamily: fonts.bold, fontSize: 20, color: colors.brownDark },
  mrp: { color: colors.muted, textDecorationLine: 'line-through', fontSize: 13 },
  discount: { color: colors.green, fontSize: 12, fontFamily: fonts.semibold },
  outOfStock: { color: colors.danger },
  qtyRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  stickyBar: { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.surfaceRaised, borderTopWidth: 1, borderTopColor: colors.line, paddingHorizontal: 18, paddingTop: 12 },
  stickyPrice: { fontFamily: fonts.bold, fontSize: 17, color: colors.brownDark },
  stickyInCart: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, justifyContent: 'flex-end' },
});
