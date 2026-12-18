import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Screen } from '@/components/ui/Screen';
import { PageHeader } from '@/components/connected/PageHeader';
import { Card, ErrorBanner, formatPaise, shared } from '@/components/connected/Shared';
import { useProductPhoto } from '@/components/connected/useProductPhoto';
import { CardListSkeleton } from '@/components/animations/Skeleton';
import { colors, fonts } from '@/constants/theme';
import { customerApi, type CatalogItem } from '@/src/api/customer';
import { accessToken } from '@/src/auth/session';
import { useCustomer } from '@/src/store/customer';
import { useRefresh } from '@/hooks/useRefresh';
import { UUID_RE } from '@/src/utils/order-groups';

// REWORK-1 (detail page): same normalisation as Catalog — live data puts the
// weight in the product NAME ("Apple 400 g") with variantName "Standard pack",
// while real products invert it ("A2 milk" / "500 ml").
const SIZE_SUFFIX = /\s*(\d+(?:\.\d+)?\s*(?:g|kg|ml|l|litre|litres|liter|liters))\s*$/i;
const GENERIC_VARIANT = /^(standard pack|pack|piece|pc|unit|item)$/i;
function splitSize(name: string): { base: string; size?: string } {
  const match = SIZE_SUFFIX.exec(name.trim());
  if (!match) return { base: name.trim() };
  const base = name.trim().slice(0, match.index).trim();
  return base ? { base, size: match[1]!.replace(/\s+/g, ' ').trim() } : { base: name.trim() };
}
function quantityLabelOf(v: CatalogItem): string {
  const fromName = splitSize(v.name).size;
  if (fromName) return fromName;
  return GENERIC_VARIANT.test(v.variantName.trim()) ? '' : v.variantName.trim();
}
function baseNameOf(v: CatalogItem): string {
  return splitSize(v.name).base || v.name.trim();
}

import { measureNode, useAgentTarget } from '@/store/agentUiStore';

function DetailVariantButton({ variantId, label, active, onChoose }: { variantId: string; label: string; active: boolean; onChoose: () => void }) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  useAgentTarget(`product-detail.variant:${variantId}`, { measure: () => measureNode(ref.current), activate: onChoose, meta: { label: `Choose ${label}`, kind: 'button' } });
  return <View ref={ref}><Button label={label} size="sm" variant={active ? 'primary' : 'soft'} onPress={onChoose} /></View>;
}

export default function ProductDetailPage() {
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ id?: string; variantId?: string }>();
  const productId = typeof params.id === 'string' && UUID_RE.test(params.id) ? params.id : null;
  const variantId = typeof params.variantId === 'string' && UUID_RE.test(params.variantId) ? params.variantId : null;
  const selectedAddress = useCustomer(s => s.selectedAddress);
  const favorites = useCustomer(s => s.favorites);
  const favoritesLoaded = useCustomer(s => s.favoritesLoaded);
  const toggleFavorite = useCustomer(s => s.toggleFavorite);
  const updateCart = useCustomer(s => s.updateCart);
  const detailAddRef = useRef<ComponentRef<typeof View>>(null);
  const detailFavRef = useRef<ComponentRef<typeof Pressable>>(null);
  const detailChooseRef = useRef<ComponentRef<typeof View>>(null);
  useAgentTarget('product-detail.add', { measure: () => measureNode(detailAddRef.current), activate: () => { if (!item || pendingPlacement || (selectedAddress && outOfStock)) return; void updateCart(item.variantId, 1, item); }, meta: { label: 'Add to cart button', kind: 'button' } });
  useAgentTarget('product-detail.favorite', { measure: () => measureNode(detailFavRef.current), activate: () => { if (favoritesLoaded) onToggleFavorite(); }, meta: { label: 'Favorite button', kind: 'button' } });
  useAgentTarget('product-detail.choose-address', { measure: () => measureNode(detailChooseRef.current), activate: () => router.push('/addresses'), meta: { label: 'Choose address button', kind: 'button' } });
  const pendingPlacement = useCustomer(s => s.pendingPlacement);

  const [item, setItem] = useState<CatalogItem | null>(null);
  const [allVariants, setAllVariants] = useState<CatalogItem[]>([]);
  // REWORK-3A: variantIds sourced ONLY from preview (no availability field)
  // must never claim "In stock at this address".
  const [previewOnlyIds, setPreviewOnlyIds] = useState<ReadonlySet<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  // Hooks must run before early returns; photo is derived after item is available via separate component.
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

  // Hook order: must be before any early return; fallback when item is null.
  const photo = useProductPhoto(item?.images[0] ?? null, item?.name ?? '');

  if (!productId) {
    return (
      <Screen><ScrollView contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12 }]} showsVerticalScrollIndicator={false}>
        <PageHeader title="Product" onBack={() => router.canGoBack() ? router.back() : router.replace('/products')} />
        <Card><AppText style={shared.body}>This product could not be opened.</AppText></Card>
      </ScrollView></Screen>
    );
  }

  if (loading && !item) {
    return (
      <Screen><ScrollView contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12 }]} showsVerticalScrollIndicator={false}>
        <PageHeader title="Product" fallbackHref="/products" />
        <CardListSkeleton count={2} label="Loading product" />
      </ScrollView></Screen>
    );
  }

  if (error && !item) {
    return (
      <Screen><ScrollView contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12 }]} showsVerticalScrollIndicator={false}>
        <PageHeader title="Product" fallbackHref="/products" />
        <Card><AppText style={shared.body}>Couldn’t load this product.</AppText><Button label="Try again" variant="soft" size="sm" onPress={() => setRetryCount(c => c + 1)} /></Card>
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
    : outOfStock ? 'Out of stock at this address.' : 'In stock at this address.';

  const onSelectVariant = (v: CatalogItem) => {
    if (v.variantId === item.variantId) return;
    router.setParams({ variantId: v.variantId });
    setItem(v);
  };

  return (
    <Screen>
      <ScrollView contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12, flexGrow: 1 }]} showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.green} />}>
        <PageHeader title={baseNameOf(item)} sub={quantityLabelOf(item)} onBack={() => router.canGoBack() ? router.back() : router.replace('/products')} />
        <ErrorBanner />
        <Card style={styles.hero}>
          <View style={styles.imageBox}>
            {photo.source ? <Image source={photo.source} placeholder={photo.placeholder} cachePolicy="memory-disk" onError={photo.onError} style={StyleSheet.absoluteFill} contentFit="contain" accessibilityLabel={photo.illustrative ? `${item.name}, illustration` : item.name} /> : <Ionicons name="leaf-outline" size={48} color={colors.green} />}
            {photo.illustrative && <AppText style={styles.illustration}>Illustration</AppText>}
          </View>
          <Pressable ref={detailFavRef} style={styles.favorite} disabled={!favoritesLoaded} onPress={onToggleFavorite} accessibilityRole="button" accessibilityLabel={`${isFavorite ? 'Remove' : 'Add'} ${item.name} ${isFavorite ? 'from' : 'to'} favorites`} accessibilityState={{ selected: isFavorite, disabled: !favoritesLoaded }}>
            <Ionicons name={isFavorite ? 'heart' : 'heart-outline'} size={24} color={isFavorite ? colors.danger : colors.textSecondary} />
          </Pressable>
          <View>
            <AppText style={styles.name}>{baseNameOf(item)}</AppText>
            <AppText style={shared.muted}>{quantityLabelOf(item)}</AppText>
            <View style={styles.prices}><AppText style={styles.price}>{formatPaise(item.sellingPaise)}</AppText>{Number(item.mrpPaise) > Number(item.sellingPaise) && <AppText style={styles.mrp}>{formatPaise(item.mrpPaise)}</AppText>}{item.discountPercent > 0 && <AppText style={styles.discount}>{item.discountPercent}% off</AppText>}</View>
            <AppText style={shared.body}>{item.description || 'Product details are not available.'}</AppText>
            {/* Ingredients only when supplied by catalog data — no hardcoded ingredients */}
          </View>
        </Card>

        {!selectedAddress ? (
          <Card>
            <AppText style={shared.label}>Quantity</AppText>
            <View style={shared.row}>
              {allVariants.map(v => (
                <DetailVariantButton key={v.variantId} variantId={v.variantId} label={`${quantityLabelOf(v) || v.variantName} · ${formatPaise(v.sellingPaise)}`} active={v.variantId === item.variantId} onChoose={() => onSelectVariant(v)} />
              ))}
            </View>
            <AppText style={shared.muted}>Select a delivery address to see accurate availability.</AppText>
            <View ref={detailChooseRef}><Button label="Choose address" variant="soft" size="sm" onPress={() => router.push('/addresses')} /></View>
            <View style={shared.row}>
              <View ref={detailAddRef}><Button label="Add to cart" fullWidth disabled={!!pendingPlacement} onPress={() => void updateCart(item.variantId, 1, item)} /></View>
            </View>
          </Card>
        ) : (
          <Card>
            <AppText style={shared.label}>Quantity</AppText>
            <View style={shared.row}>
              {allVariants.map(v => (
                <DetailVariantButton key={v.variantId} variantId={v.variantId} label={`${quantityLabelOf(v) || v.variantName} · ${formatPaise(v.sellingPaise)}`} active={v.variantId === item.variantId} onChoose={() => onSelectVariant(v)} />
              ))}
            </View>
            <AppText style={shared.muted}>{stockText}</AppText>
            <View style={shared.row}>
              <View ref={detailAddRef}><Button label="Add to cart" fullWidth disabled={outOfStock || !!pendingPlacement} onPress={() => void updateCart(item.variantId, 1, item)} /></View>
            </View>
          </Card>
        )}

        {error && <AppText accessibilityLiveRegion="polite" style={shared.muted}>Couldn’t refresh this product.</AppText>}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  hero: { gap: 12 },
  imageBox: { height: 220, alignItems: 'center', justifyContent: 'center', borderRadius: 18, overflow: 'hidden', backgroundColor: colors.greenIce, position: 'relative' },
  illustration: { position: 'absolute', bottom: 6, right: 6, fontSize: 9, color: colors.textSecondary, backgroundColor: 'rgba(255,255,255,0.9)', paddingHorizontal: 4, borderRadius: 4 },
  favorite: { position: 'absolute', right: 12, top: 12, width: 38, height: 38, borderRadius: 19, backgroundColor: colors.surfaceRaised, alignItems: 'center', justifyContent: 'center' },
  name: { fontFamily: fonts.bold, fontSize: 18, color: colors.brownDark },
  prices: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  price: { fontFamily: fonts.bold, fontSize: 18, color: colors.brownDark },
  mrp: { color: colors.muted, textDecorationLine: 'line-through', fontSize: 13 },
  discount: { color: colors.green, fontSize: 12, fontFamily: fonts.semibold },
});
