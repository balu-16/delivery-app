import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { AppState, FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { router, usePathname, type Href } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CardListSkeleton, ProductGridSkeleton } from '@/components/animations/Skeleton';
import { PressableScale } from '@/components/animations/PressableScale';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { Screen } from '@/components/ui/Screen';
import { images } from '@/constants/assets';
import { colors, fonts } from '@/constants/theme';
import { customerApi, type AppContentItem, type CatalogItem, type CatalogPreviewItem } from '@/src/api/customer';
import { apiBaseUrl } from '@/src/api/client';
import { accessToken } from '@/src/auth/session';
import { useCustomer } from '@/src/store/customer';
import { measureNode, useAgentList, useAgentScroller, useAgentTarget, useAgentTargets } from '@/store/agentUiStore';
import { flatListScrollToKey } from '@/src/agent/use-agent-scroll';
import { fetchCatalogPage, getCachedCatalogPage, isCatalogPageFresh, sameCatalogItems, type CatalogKind } from '@/src/store/catalog-cache';
import { AddressPanel } from './AddressPanel';
import { ProductTile, Price, type DisplayItem } from './ProductTile';
import { baseNameOf, quantityLabelOf } from './productNames';
import { Card, ErrorBanner, Heading, formatPaise, shared } from './Shared';
import { agentClient } from '@/src/agent/client';
import { agentStrings } from '@/src/agent/strings';
import { useRefresh } from '@/hooks/useRefresh';
import { MiloTypeButton } from '@/components/connected/MiloTypeButton';
import { AgentInfo } from '@/components/ui/AgentInfo';

type ProductSelection = { item: DisplayItem; userId?: string; addressId: string | null; unavailable?: boolean; error?: string };
/** One tile per product family: Apple 100 g / Apple 1 kg merge into "Apple". */
type ProductGroup = { key: string; productId: string; baseName: string; representative: DisplayItem; variants: DisplayItem[] };
function groupByProduct(items: DisplayItem[]): ProductGroup[] {
  const groups = new Map<string, ProductGroup>();
  for (const item of items) {
    const baseName = baseNameOf(item);
    // Same productId always belongs together; distinct products merge only
    // when their names differ solely by the trailing size (seed shape).
    const key = `${item.categoryId ?? ''}|${baseName.toLowerCase()}`;
    const existing = groups.get(key);
    if (existing) {
      if (!existing.variants.some(v => v.variantId === item.variantId)) existing.variants.push(item);
    } else {
      groups.set(key, { key, productId: item.productId, baseName, representative: item, variants: [item] });
    }
  }
  // Representative: cheapest in-stock member so the tile price is honest.
  for (const group of groups.values()) {
    const inStock = group.variants.filter(v => !('availability' in v) || v.availability !== 'OUT_OF_STOCK');
    const pool = inStock.length ? inStock : group.variants;
    group.representative = [...pool].sort((a, b) => Number(a.sellingPaise) - Number(b.sellingPaise))[0] ?? group.representative;
  }
  return [...groups.values()];
}
const INITIAL_GROUPS = 8;
/** Product-sheet size chip: registers as a screen-agent target while the sheet is open. */
function SheetVariantChip({ variantId, text, chooseLabel, price, active, disabled, onChoose }: { variantId: string; text: string; chooseLabel: string; price: string; active: boolean; disabled: boolean; onChoose: () => void }) {
  const ref = useRef<ComponentRef<typeof Pressable>>(null);
  useAgentTarget(`sheet.variant:${variantId}`, { measure: () => measureNode(ref.current), activate: () => { if (!disabled) onChoose(); }, meta: { label: `Choose ${chooseLabel}, ${price}${active ? ', selected' : ''}`, kind: 'button', state: { selected: active, disabled } } });
  return <Pressable ref={ref} disabled={disabled} accessibilityRole="button" accessibilityState={{ selected: active, disabled }} accessibilityLabel={`Choose ${chooseLabel}`} onPress={onChoose} style={[styles.variantChip, active ? styles.variantChipActive : null, disabled ? { opacity: 0.45 } : null]}><AppText style={[styles.variantChipText, active ? { color: colors.inverse } : null]}>{text}</AppText></Pressable>;
}

/** Catalog filter chip (All / Favorites / category): registers as a screen-agent target while its scene is active. */
function CatalogFilterChip({ agentId, label, variant, icon, onPress }: { agentId: string; label: string; variant: React.ComponentProps<typeof Button>['variant']; icon?: React.ComponentProps<typeof Ionicons>['name']; onPress: () => void }) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  useAgentTarget(agentId, { measure: () => measureNode(ref.current), activate: onPress, meta: { label: `${label} filter`, kind: 'button', state: { selected: variant === 'primary' } } });
  return <View ref={ref}><Button label={label} icon={icon} size="sm" variant={variant} onPress={onPress} /></View>;
}

export function Catalog({ home = false }: { home?: boolean }) {
  const pathname = usePathname();
  // Only the ACTIVE screen's instance registers agent targets/tiles, so
  // Home products are tappable on Home and Products tiles on Products —
  // the retained pager sibling never overwrites the visible instance.
  const screenActive = !pathname ? true : home ? (pathname === '/' || pathname === '/home') : pathname.startsWith('/products');
  const insets = useSafeAreaInsets();
  const profile = useCustomer(s => s.profile);
  const addresses = useCustomer(s => s.addresses);
  const savedAddressId = useCustomer(s => s.selectedAddress);
  const products = useCustomer(s => s.products);
  const cursor = useCustomer(s => s.cursor);
  const loadCatalog = useCustomer(s => s.loadCatalog);
  const pendingPlacement = useCustomer(s => s.pendingPlacement);
  const loadNotifications = useCustomer(s => s.loadNotifications);
  const favorites = useCustomer(s => s.favorites);
  const favoriteError = useCustomer(s => s.favoriteError);
  const retryFavorites = useCustomer(s => s.retryFavorites);
  const catalogLoad = useCustomer(s => s.catalogLoad);
  const error = useCustomer(s => s.error);
  const selectedAddressValue = addresses.find(x => x.id === savedAddressId);
  const selectedAddress = selectedAddressValue ? savedAddressId : null;
  // Inbox is a full page (/notifications); no duplicate sheet per plan3 §4.
  const [assistantAvailability, setAssistantAvailability] = useState<{ userId: string; enabled: boolean } | null>(null);
  const assistantEnabled = !!profile?.userId && assistantAvailability?.userId === profile.userId && assistantAvailability.enabled;
  const [addressOpen, setAddressOpen] = useState(false), [selection, setSelection] = useState<ProductSelection | null>(null), [query, setQuery] = useState(''), [results, setResults] = useState<{addressId: string; items: CatalogItem[]; kind:'search' | 'category' | 'favorites'; key:string; nextCursor:string | null} | null>(null), [searchError, setSearchError] = useState(''), [searching, setSearching] = useState(false);
  const selectionInScope = selection?.userId === profile?.userId && selection?.addressId === savedAddressId;
  const selected = selectionInScope ? selection?.item : undefined;
  if (selection && !selectionInScope) setSelection(null);
  const [categories, setCategories] = useState<{addressId:string; items:{id:string;name:string}[]} | null>(null);
  const [browseContext, setBrowseContext] = useState<{addressId:string; fresh:boolean} | null>(null);
  const [previewState, setPreviewState] = useState<{items: CatalogPreviewItem[]; error: boolean; attempt: number} | null>(null), [previewSearch, setPreviewSearch] = useState(''), [previewAttempt, setPreviewAttempt] = useState(0);
  const [previewFilter, setPreviewFilter] = useState('all');
  const [browseFailedKind, setBrowseFailedKind] = useState<CatalogKind | null>(null);
  const preview = previewState?.items ?? [];
  const previewLoading = previewState?.attempt !== previewAttempt;
  const previewError = !previewLoading && !!previewState?.error;
  const requestNumber = useRef(0);
  // App content (customize2 §3E): entry + foreground + pull-to-refresh.
  // Prior view is kept during refresh; first-load failure keeps bundled copy.
  const [content, setContent] = useState<AppContentItem[] | null>(null);
  const contentLocale = profile?.locale === 'hi' || profile?.locale === 'te' ? profile.locale : 'en';
  const fetchContent = useCallback(async () => {
    if (!home) return;
    try {
      const token = await accessToken();
      const items = await customerApi.appContent(token, contentLocale);
      setContent(items);
    } catch { /* keep prior view / bundled defaults */ }
  }, [home, contentLocale]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchContent();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') void fetchContent(); });
    return () => { subscription.remove(); };
  }, [fetchContent]);
  const bannerItem = content?.find(item => item.slot === 'CUSTOMER_HOME_BANNER');
  const offerItem = content?.find(item => item.slot === 'CUSTOMER_OFFERS_CARD');
  const mapDestination = (destination: string | null): Href | null => {
    if (!destination) return null;
    if (destination.startsWith('/cart')) return '/cart' as Href;
    if (destination.startsWith('/support')) return '/support' as Href;
    if (destination.startsWith('/offers')) return '/cart' as Href;
    if (destination.startsWith('/products')) return null;
    return null;
  };
  useEffect(() => {
    if (!home || !profile?.userId) return;
    let active = true;
    const userId = profile.userId;
    const refresh = () => { void agentClient.config(profile.locale === 'hi' || profile.locale === 'te' ? profile.locale : 'en').then(result => { if (active) setAssistantAvailability({ userId, enabled: result.enabled }); }).catch(() => { if (active) setAssistantAvailability({ userId, enabled: false }); }); };
    refresh();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => { active = false; subscription.remove(); };
  }, [home, profile?.userId, profile?.locale]);
  useEffect(() => {
    let active = true;
    void accessToken().then(token => customerApi.catalogPreview(token)).then(value => { if (active) setPreviewState({items:value.items,error:false,attempt:previewAttempt}); }).catch(() => { if (active) setPreviewState({items:[],error:true,attempt:previewAttempt}); });
    return () => { active = false; };
  }, [previewAttempt]);
  useEffect(() => {
    if (!selectedAddress) return;
    let active = true;
    void accessToken().then(token => customerApi.categories(token,selectedAddress)).then(value => { if (active) setCategories({addressId:selectedAddress,items:value.items}); }).catch(() => {});
    return () => {active=false;};
  }, [selectedAddress]);
  const currentResults = results?.addressId === selectedAddress ? results : null;
  const previewShown = preview.filter(item => (!!selectedAddress || !previewSearch || `${item.name} ${item.variantName}`.toLowerCase().includes(previewSearch.toLowerCase())) && (!!selectedAddress || previewFilter === 'all' || (previewFilter === 'favorites' ? favorites.includes(item.productId) : item.categoryId === previewFilter)));
  const favoriteMerged = currentResults?.kind === 'favorites'
    ? [...currentResults.items, ...products.filter(item => favorites.includes(item.productId) && !currentResults.items.some(base => base.variantId === item.variantId))]
    : undefined;
  const addressItems = currentResults?.kind === 'favorites' ? favoriteMerged!.filter(item => favorites.includes(item.productId)) : currentResults?.items ?? products;
  const usePreview = !selectedAddress || (!currentResults && products.length === 0);
  const shown: DisplayItem[] = usePreview ? previewShown : addressItems;
  const previewCategories = [...new Map(preview.map(item => [item.categoryId,{id:item.categoryId,name:item.categoryName}])).values()];
  const catalogPending = !!selectedAddress && !currentResults && (catalogLoad?.addressId !== selectedAddress || catalogLoad?.state === 'idle' || catalogLoad?.state === 'loading');
  const catalogFailed = !!selectedAddress && !currentResults && catalogLoad?.addressId === selectedAddress && catalogLoad.state === 'error';
  const addressedFallback = usePreview && !!selectedAddress && catalogFailed && previewShown.length > 0;
  const freshBrowsePending = searching && browseContext?.addressId === selectedAddress && browseContext.fresh;
  const browse = async (kind: CatalogKind & ('search' | 'category' | 'favorites'), key:string, nextCursor?:string, options?: { force?: boolean }) => {
    if (!selectedAddress) return;
    const userId = profile?.userId;
    if (!userId) return;
    const request = ++requestNumber.current;
    const session = userId, address = selectedAddress;
    setSearching(true); setBrowseContext({addressId:address, fresh:!nextCursor}); setSearchError('');
    const current = () => request === requestNumber.current && useCustomer.getState().profile?.userId === session && useCustomer.getState().selectedAddress === address;
    try {
      if (!nextCursor && !options?.force) {
        const cached = getCachedCatalogPage({ userId: session, addressId: address, kind, key, cursor: null });
        if (cached && isCatalogPageFresh(cached)) {
          if (current()) setResults(previous => ({ addressId: address, kind, key, nextCursor: cached.nextCursor, items: previous && previous.addressId === address && previous.kind === kind && previous.key === key && sameCatalogItems(previous.items, cached.items) ? previous.items : cached.items }));
          return;
        }
      }
      const token = await accessToken();
      if (!current()) return;
      const page = await fetchCatalogPage({ userId: session, addressId: address, kind, key, cursor: nextCursor ?? null }, token);
      if (!current()) return;
      setBrowseFailedKind(null);
      setResults(previous => ({
        addressId: address, kind, key, nextCursor: page.nextCursor,
        items: nextCursor && previous?.addressId === address && previous.kind === kind && previous.key === key
          ? [...previous.items, ...page.items.filter(item => !previous.items.some(old => old.variantId === item.variantId))]
          : (previous && previous.addressId === address && previous.kind === kind && previous.key === key && sameCatalogItems(previous.items, page.items) ? previous.items : page.items),
      }));
    } catch { if (current()) { setBrowseFailedKind(kind); setSearchError('Couldn’t load products.'); } }
    finally { if (current()) setSearching(false); }
  };
  /** Switch the chip locally: show cached products for this account immediately, fetch the rest behind. */
  const activate = (kind:'search' | 'category' | 'favorites', key:string) => {
    if (kind !== 'search') setQuery('');
    setPreviewSearch('');
    if (!selectedAddress) { setPreviewFilter(kind === 'favorites' ? 'favorites' : key); return; }
    const userId = profile?.userId;
    const cached = userId ? getCachedCatalogPage({ userId, addressId: selectedAddress, kind, key, cursor: null }) : undefined;
    requestNumber.current++;
    setSearchError(''); setBrowseFailedKind(null);
    setResults(cached
      ? { addressId: selectedAddress, kind, key, nextCursor: cached.nextCursor, items: cached.items }
      : { addressId: selectedAddress, kind, key, nextCursor: null, items: [] });
    void browse(kind, key);
  };
  const showAll = () => { requestNumber.current++; setResults(null); setQuery(''); setPreviewSearch(''); setPreviewFilter('all'); setSearching(false); setBrowseFailedKind(null); };
  const search = () => { const key = query.trim(); if (!selectedAddress) { setPreviewSearch(key); return; } if (!key) { showAll(); return; } activate('search', key); };
  const searchInputRef = useRef<ComponentRef<typeof TextInput>>(null);
  // Screen-agent real scroll (Phase 3): register this list's scroller
  // only while this Catalog scene is the active one; offset tracks onScroll.
  const listRef = useRef<FlatList<ProductGroup>>(null);
  const listOffsetRef = useRef(0);
  const scrollListBy = useCallback((dy: number) => {
    const list = listRef.current as { scrollToOffset?: (args: { offset: number; animated?: boolean }) => void } | null;
    if (!list?.scrollToOffset) throw new Error('list unavailable');
    list.scrollToOffset({ offset: Math.max(0, listOffsetRef.current + dy), animated: true });
  }, []);
  useAgentScroller(screenActive, scrollListBy);
  const offersRef = useRef<ComponentRef<typeof Pressable>>(null);
  const sheetAddRef = useRef<ComponentRef<typeof View>>(null);
  const sheetDetailsRef = useRef<ComponentRef<typeof View>>(null);
  const headerChatRef = useRef<ComponentRef<typeof Pressable>>(null);
  const headerBellRef = useRef<ComponentRef<typeof Pressable>>(null);
  const headerProfileRef = useRef<ComponentRef<typeof Pressable>>(null);
  const headerLocationRef = useRef<ComponentRef<typeof PressableScale>>(null);
  useAgentTarget(screenActive && !home ? 'catalog.search' : '', {
    measure: () => measureNode(searchInputRef.current),
    focus: () => searchInputRef.current?.focus(),
    setText: (value) => { setQuery(value); if (!value) { showAll(); setPreviewSearch(''); } },
    submit: () => { if (!searching) search(); },
    meta: { label: 'Search products box', kind: 'input', value: query },
  });
  const searchButtonRef = useRef<ComponentRef<typeof View>>(null);
  useAgentTarget(screenActive && !home ? 'catalog.search-button' : '', { measure: () => measureNode(searchButtonRef.current), activate: () => { if (!searching) search(); }, meta: { label: 'Search button', kind: 'button', state: { disabled: searching, busy: searching } } });
  const showMoreRef = useRef<ComponentRef<typeof View>>(null);
  const loadMoreRef = useRef<ComponentRef<typeof View>>(null);
  const goCartRef = useRef<ComponentRef<typeof View>>(null);
  const goCartPendingRef = useRef<ComponentRef<typeof View>>(null);
  const refreshProductsRef = useRef<ComponentRef<typeof View>>(null);
  const retryFavoritesRef = useRef<ComponentRef<typeof View>>(null);
  const retryLoadingRef = useRef<ComponentRef<typeof View>>(null);
  const retryAddressedRef = useRef<ComponentRef<typeof View>>(null);
  const retryGridRef = useRef<ComponentRef<typeof View>>(null);
  const retryBrowseRef = useRef<ComponentRef<typeof View>>(null);
  const announcementRef = useRef<ComponentRef<typeof Pressable>>(null);
  useAgentTarget(screenActive && !home ? 'catalog.show-more' : '', { measure: () => measureNode(showMoreRef.current), activate: () => { if (!expanded && groups.length > INITIAL_GROUPS) setExpanded(true); }, meta: { label: 'Show more products button', kind: 'button' } });
  useAgentTarget(screenActive && !home ? 'catalog.load-more' : '', { measure: () => measureNode(loadMoreRef.current), activate: () => { if (searching) return; if (selectedAddress && currentResults?.nextCursor) void browse(currentResults.kind, currentResults.key, currentResults.nextCursor ?? undefined); else if (!currentResults && cursor) void loadCatalog(cursor); }, meta: { label: 'Load more products button', kind: 'button' } });
  useAgentTarget(home && screenActive ? 'home.offers' : '', { measure: () => measureNode(offersRef.current), activate: () => { const href = offerItem?.state === 'VISIBLE' ? (mapDestination(offerItem.destination) ?? '/cart' as Href) : '/cart' as Href; router.push(href); }, meta: { label: 'Offers for your cart banner', kind: 'button' } });
  useAgentTarget(selected ? 'sheet.add' : '', { measure: () => measureNode(sheetAddRef.current), activate: () => { if (!selected || ('availability' in selected && selected.availability === 'OUT_OF_STOCK') || pendingPlacement) return; void useCustomer.getState().updateCart(selected.variantId, 1, selected); setSelection(null); }, meta: { label: 'Add to cart button', kind: 'button', state: { disabled: !selected || ('availability' in selected && selected.availability === 'OUT_OF_STOCK') || !!pendingPlacement } }, overlay: true });
  useAgentTarget(selected ? 'sheet.details' : '', { measure: () => measureNode(sheetDetailsRef.current), activate: () => { if (!selected) return; const prodId = selected.productId; const varId = selected.variantId; setSelection(null); router.push({ pathname: '/product/[id]', params: { id: prodId, variantId: varId } }); }, meta: { label: 'View product details button', kind: 'button' }, overlay: true });
  useAgentTarget(screenActive ? 'header.chat' : '', { measure: () => measureNode(headerChatRef.current), activate: () => router.push('/agent' as Href), meta: { label: 'Chat with Milo button', kind: 'button' } });
  useAgentTarget(screenActive ? 'header.notifications' : '', { measure: () => measureNode(headerBellRef.current), activate: () => { void loadNotifications(); router.push('/notifications'); }, meta: { label: 'Notifications button', kind: 'button' } });
  useAgentTarget(screenActive ? 'header.profile' : '', { measure: () => measureNode(headerProfileRef.current), activate: () => router.push('/profile'), meta: { label: 'Profile button', kind: 'button' } });
  useAgentTarget(screenActive ? 'header.location' : '', { measure: () => measureNode(headerLocationRef.current), activate: () => setAddressOpen(true), meta: { label: 'Delivery address selector', kind: 'button' } });
  // Pull-to-refresh revalidates the current view only: the active browse filter
  // with a forced network read, the addressed catalogue, or the preview.
  // Existing content stays visible and duplicate pulls share one refresh.
  const { refreshing: catalogRefreshing, onRefresh: onCatalogRefresh } = useRefresh(async () => {
    await fetchContent();
    if (currentResults) await browse(currentResults.kind, currentResults.key, undefined, { force: true });
    else if (selectedAddress) await loadCatalog(undefined, { force: true });
    else setPreviewAttempt(value => value + 1);
  });
  // Notifications now have a dedicated page; no sheet refresh needed.
  const productRefresh = useRefresh(async () => {
    if (!selection) return;
    const { productId, variantId } = selection.item;
    const userId = profile?.userId;
    const stillCurrent = () => {
      const state = useCustomer.getState();
      return state.profile?.userId === userId && state.selectedAddress === savedAddressId;
    };
    try {
      const token = await accessToken();
      if (!stillCurrent()) return;
      let page: { items: DisplayItem[]; nextCursor?: string | null } = selectedAddress
        ? await customerApi.product(token, selectedAddress, productId)
        : await customerApi.catalogPreview(token);
      let item = page.items.find(item => item.variantId === variantId);
      while (!item && page.nextCursor && selectedAddress && stillCurrent()) {
        page = await customerApi.product(token, selectedAddress, productId, page.nextCursor);
        item = page.items.find(item => item.variantId === variantId);
      }
      if (stillCurrent()) setSelection(current => current !== selection ? current
        : item ? { ...selection, item, unavailable: false, error: undefined } : { ...selection, unavailable: true, error: undefined });
    } catch {
      if (stillCurrent()) setSelection(current => current === selection
        ? { ...current, error: 'Couldn’t refresh this product.' } : current);
    }
  });
  const selectProduct = useCallback((item: DisplayItem) => setSelection({ item, userId: profile?.userId, addressId: savedAddressId }), [profile?.userId, savedAddressId]);
  // One tile per product (grouped by productId) + 8 at a time with Show more.
  // The server cursor Load more stays below for beyond-page results.
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { setExpanded(false); }, [selectedAddress, currentResults?.kind, currentResults?.key, previewFilter, previewSearch, query]);
  const groups = groupByProduct(shown);
  const visibleGroups = expanded ? groups : groups.slice(0, INITIAL_GROUPS);
  // Every product (also the ones below the fold or behind "Show more") is
  // summarised for the agent; scroll-to-item expands the grid first.
  useAgentList('products', screenActive, {
    items: groups.map(group => ({ key: group.representative.variantId, label: `${group.baseName || group.representative.name}, ${formatPaise(group.representative.sellingPaise)}${group.variants.length > 1 ? `, ${group.variants.length} sizes` : ''}${group.variants.every(variant => 'availability' in variant && variant.availability === 'OUT_OF_STOCK') ? ', out of stock' : ''}` })),
    total: groups.length,
    scrollToKey: async (key) => {
      const index = groups.findIndex(group => group.variants.some(variant => variant.variantId === key));
      if (index < 0) return false;
      if (index >= visibleGroups.length) {
        setExpanded(true);
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      return flatListScrollToKey(listRef.current, groups, group => group.representative.variantId, groups[index]!.representative.variantId, 2);
    },
  });
  // Audit-5 Area 2 fix: the sheet must not depend on which cursor page is
  // loaded. Merge same-family siblings from the full preview (already
  // fetched for this component, server LIMIT 500) into the selected group;
  // addressed/store rows keep their availability, preview-only rows have
  // none and are labelled as check-at-address (same honesty rule as
  // REWORK-3A on the detail page). View-details already merges server-side.
  const selectedGroup = useMemo(() => {
    if (!selected) return undefined;
    const base = groups.find(group => group.variants.some(v => v.variantId === selected.variantId) || group.key === `${selected.categoryId ?? ''}|${baseNameOf(selected).toLowerCase()}`);
    if (!base) return undefined;
    const byVariant = new Map(base.variants.map(v => [v.variantId, v]));
    for (const candidate of preview) {
      if (byVariant.has(candidate.variantId)) continue;
      if ((candidate.categoryId ?? '') === (base.key.split('|')[0] ?? '') && baseNameOf(candidate).toLowerCase() === base.baseName.toLowerCase()) {
        byVariant.set(candidate.variantId, candidate);
      }
    }
    return { ...base, variants: [...byVariant.values()] };
  }, [selected, groups, preview]);
  const renderTile = useCallback(({ item: group }: { item: ProductGroup }) => <ProductTile item={group.representative} select={selectProduct} variantCount={group.variants.length} baseName={group.baseName} groupProductIds={group.variants.map(v => v.productId)} agentVariantIds={group.variants.map(v => v.variantId)} agentVariantItems={group.variants} agentActive={screenActive} />, [selectProduct, home, screenActive]);
  const gridLoading = freshBrowsePending || (shown.length === 0 && (catalogPending || (usePreview && previewLoading)));
  const gridFailed = !gridLoading && shown.length === 0 && catalogFailed;
  const emptyMessage = !selectedAddress && previewError ? 'Couldn’t load the product preview.' : !selectedAddress && previewSearch ? 'No matching products in the preview.' : currentResults?.kind === 'favorites' ? 'No favorites available at this address yet.' : 'No products available here right now.';
  // Error/recovery cluster: same screenActive gating and exact handlers as the buttons below.
  // The two Go-to-cart buttons are separate && branches (price-changed error vs pending
  // placement) and can mount together, so the pending one gets a suffixed id.
  useAgentTarget(screenActive && error?.includes('Price changed. Review your cart.') ? 'catalog.go-cart' : '', { measure: () => measureNode(goCartRef.current), activate: () => router.push('/cart'), meta: { label: 'Go to cart button', kind: 'button' } });
  useAgentTarget(screenActive && !!pendingPlacement ? 'catalog.go-cart-pending' : '', { measure: () => measureNode(goCartPendingRef.current), activate: () => router.push('/cart'), meta: { label: 'Go to cart pending button', kind: 'button' } });
  useAgentTarget(screenActive && error?.includes('Price changed. Review your cart.') ? 'catalog.refresh-products' : '', { measure: () => measureNode(refreshProductsRef.current), activate: () => { showAll(); setPreviewAttempt(value => value + 1); if (selectedAddress) void loadCatalog(); }, meta: { label: 'Refresh products button', kind: 'button' } });
  useAgentTarget(screenActive && !!favoriteError ? 'catalog.retry-favorites' : '', { measure: () => measureNode(retryFavoritesRef.current), activate: () => void retryFavorites?.(), meta: { label: 'Retry favorites button', kind: 'button' } });
  useAgentTarget(screenActive && usePreview && previewError ? 'catalog.retry-loading' : '', { measure: () => measureNode(retryLoadingRef.current), activate: () => setPreviewAttempt(value => value + 1), meta: { label: 'Retry loading products button', kind: 'button' } });
  useAgentTarget(screenActive && addressedFallback ? 'catalog.retry-addressed' : '', { measure: () => measureNode(retryAddressedRef.current), activate: () => { void loadCatalog(); setPreviewAttempt(value => value + 1); }, meta: { label: 'Try again loading products for your address button', kind: 'button' } });
  useAgentTarget(screenActive && gridFailed ? 'catalog.retry-grid' : '', { measure: () => measureNode(retryGridRef.current), activate: () => { void loadCatalog(); setPreviewAttempt(value => value + 1); }, meta: { label: 'Try again loading products button', kind: 'button' } });
  useAgentTarget(screenActive && browseFailedKind && currentResults?.kind === browseFailedKind ? 'catalog.retry-browse' : '', { measure: () => measureNode(retryBrowseRef.current), activate: () => { if (currentResults) void browse(currentResults.kind, currentResults.key); }, meta: { label: 'Try again loading browsed products button', kind: 'button' } });
  useAgentTarget(screenActive && home && bannerItem?.state === 'VISIBLE' ? 'catalog.announcement' : '', { measure: () => measureNode(announcementRef.current), activate: () => { if (!bannerItem) return; const href = mapDestination(bannerItem.destination); if (href) router.push(href); }, meta: { label: 'Announcement banner button', kind: 'button' } });
  return <Screen><FlatList ref={listRef} onScrollToIndexFailed={(info) => listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: true })} onScroll={(event) => { listOffsetRef.current = event.nativeEvent.contentOffset.y; }} scrollEventThrottle={16} style={{flex:1}} data={visibleGroups} keyExtractor={(group: ProductGroup) => group.productId} numColumns={2} columnWrapperStyle={styles.row} renderItem={renderTile}
    contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12, flexGrow: 1 }]} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled"
    refreshControl={<RefreshControl refreshing={catalogRefreshing} onRefresh={() => void onCatalogRefresh()} tintColor={colors.green} />}
    ListHeaderComponent={<View style={{gap:12}}>
    <View style={styles.header}><PressableScale ref={headerLocationRef} onPress={() => setAddressOpen(true)} style={styles.location}><Ionicons name="location" color={colors.green} size={17} /><AppText style={styles.locationText} numberOfLines={1}>{selectedAddressValue?.line1 ?? 'Select delivery address'}</AppText><Ionicons name="chevron-down" color={colors.green} size={15} /></PressableScale><View style={shared.row}>{home && assistantEnabled && <Pressable ref={headerChatRef} onPress={() => router.push('/agent' as Href)} accessibilityRole="button" accessibilityLabel={agentStrings(profile?.locale).title} hitSlop={10}><Ionicons name="chatbubble-ellipses-outline" size={24} color={colors.brownDark} /></Pressable>}<MiloTypeButton /><Pressable ref={headerBellRef} onPress={() => {void loadNotifications(); router.push('/notifications');}} accessibilityRole="button" accessibilityLabel="Notifications"><Ionicons name="notifications-outline" size={24} color={colors.brownDark} /></Pressable><Pressable ref={headerProfileRef} onPress={() => router.push('/profile')} accessibilityRole="button" accessibilityLabel="Profile"><Ionicons name="person-circle-outline" size={27} color={colors.brownDark} /></Pressable></View></View>
    <ErrorBanner />
    {error?.includes('Price changed. Review your cart.') && <View ref={goCartRef}><Button label="Go to cart" size="sm" variant="soft" onPress={() => router.push('/cart')} /></View>}
    {error?.includes('Price changed. Review your cart.') && <View ref={refreshProductsRef}><Button label="Refresh products" size="sm" variant="soft" onPress={() => {showAll();setPreviewAttempt(value => value+1);if (selectedAddress) void loadCatalog();}} /></View>}
    {pendingPlacement && <View style={{gap:8}}><AppText style={shared.muted}>Check your pending order before adding more items.</AppText><View ref={goCartPendingRef}><Button label="Go to cart" size="sm" variant="soft" onPress={() => router.push('/cart')} /></View></View>}
    {home ? <><Heading title={`Hello${profile?.name ? `, ${profile.name.split(' ')[0]}` : ''}`} sub="Fresh dairy for your day" />
    {bannerItem?.state === 'VISIBLE' ? <Pressable ref={announcementRef} onPress={() => { const href = mapDestination(bannerItem.destination); if (href) router.push(href); }} accessibilityRole="button" accessibilityLabel={bannerItem.title ?? 'Announcement'}><View style={styles.hero}>{bannerItem.imageUrl ? <Image source={{ uri: `${apiBaseUrl()}${bannerItem.imageUrl}` }} style={StyleSheet.absoluteFill} contentFit="cover" /> : <Image source={images.homeHero} style={StyleSheet.absoluteFill} contentFit="cover" />}<LinearGradient pointerEvents="none" colors={['rgba(255,248,235,0.98)','rgba(255,248,235,0.82)','rgba(255,248,235,0)']} start={{x:0,y:0.5}} end={{x:1,y:0.5}} style={StyleSheet.absoluteFill} /><View style={styles.heroText}>{bannerItem.title ? <AppText style={styles.heroTitle}>{bannerItem.title}</AppText> : null}{bannerItem.body ? <AppText style={shared.body}>{bannerItem.body}</AppText> : null}</View></View></Pressable>
    : bannerItem?.state === 'DISABLED' || bannerItem?.state === 'INACTIVE' ? null
    : <View style={styles.hero}><Image source={images.homeHero} style={StyleSheet.absoluteFill} contentFit="cover" /><LinearGradient pointerEvents="none" colors={['rgba(255,248,235,0.98)','rgba(255,248,235,0.82)','rgba(255,248,235,0)']} start={{x:0,y:0.5}} end={{x:1,y:0.5}} style={StyleSheet.absoluteFill} /><View style={styles.heroText}><AppText style={styles.heroTitle}>Freshness at your door</AppText><AppText style={shared.body}>Find fresh dairy for your cart.</AppText></View></View>}
    {offerItem?.state === 'VISIBLE' ? <Pressable ref={offersRef} onPress={() => { const href = mapDestination(offerItem.destination) ?? '/cart' as Href; router.push(href); }} accessibilityRole="button" accessibilityLabel={offerItem.title ?? 'Offers for your cart'}><LinearGradient colors={['#FBE6CC','#F5CF9E']} start={{x:0,y:0}} end={{x:1,y:1}} style={styles.offer}>{offerItem.imageUrl ? <Image source={{ uri: `${apiBaseUrl()}${offerItem.imageUrl}` }} style={styles.offerImage} contentFit="cover" /> : <Ionicons name="pricetag-outline" size={24} color={colors.brown} />}<View style={{flex:1}}>{offerItem.title ? <AppText style={shared.label}>{offerItem.title}</AppText> : null}{offerItem.body ? <AppText style={shared.muted}>{offerItem.body}</AppText> : null}</View><Ionicons name="arrow-forward" color={colors.brown} size={18} /></LinearGradient></Pressable>
    : offerItem?.state === 'DISABLED' || offerItem?.state === 'INACTIVE' ? null
    : <Pressable ref={offersRef} onPress={() => router.push('/cart')} accessibilityRole="button" accessibilityLabel="View offers for your cart"><LinearGradient colors={['#FBE6CC','#F5CF9E']} start={{x:0,y:0}} end={{x:1,y:1}} style={styles.offer}><Ionicons name="pricetag-outline" size={24} color={colors.brown} /><View style={{flex:1}}><AppText style={shared.label}>Offers for your cart</AppText><AppText style={shared.muted}>Check available savings at checkout</AppText></View><Ionicons name="arrow-forward" color={colors.brown} size={18} /></LinearGradient></Pressable>}
    </> : <Heading title="Products" sub="Fresh dairy for your cart" />}
    {!home && <View style={shared.row}><TextInput ref={searchInputRef} style={[shared.input, { flex: 1 }]} value={query} onChangeText={text => { setQuery(text); if (!text) {showAll();setPreviewSearch('');} }} placeholder="Search products" placeholderTextColor="#98866F" accessibilityLabel="Search products" onSubmitEditing={search} /><View ref={searchButtonRef}><Button label="Search" size="sm" variant="soft" onPress={search} disabled={searching} /></View></View>}
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{gap:8}}><CatalogFilterChip agentId={screenActive ? 'catalog.filter:all' : ''} label="All" variant={selectedAddress ? !currentResults ? 'primary' : 'soft' : previewFilter === 'all' ? 'primary' : 'soft'} onPress={showAll} /><CatalogFilterChip agentId={screenActive ? 'catalog.filter:favorites' : ''} label="Favorites" icon="heart-outline" variant={(selectedAddress ? currentResults?.kind === 'favorites' : previewFilter === 'favorites') ? 'primary' : 'soft'} onPress={() => activate('favorites','favorites')} />{(selectedAddress && categories?.addressId === selectedAddress ? categories.items : previewCategories).map(category => <CatalogFilterChip key={category.id} agentId={screenActive ? `catalog.filter:${category.id}` : ''} label={category.name} variant={(selectedAddress ? currentResults?.kind === 'category' && currentResults.key === category.id : previewFilter === category.id) ? 'primary' : 'soft'} onPress={() => activate('category',category.id)} />)}</ScrollView>
    {!!favoriteError && <View style={shared.row}><AppText style={[shared.muted,{flex:1}]}>{favoriteError}</AppText><View ref={retryFavoritesRef}><Button label="Retry" size="sm" variant="soft" onPress={() => void retryFavorites?.()} /></View></View>}
    {!!searchError && <AgentInfo agentId="catalog.search-error" label={searchError}><AppText style={{color: colors.danger}}>{searchError}</AppText></AgentInfo>}
    {usePreview && <><AppText style={shared.muted}>Delivery availability is checked when you review your order.</AppText>{previewError && <View ref={retryLoadingRef}><Button label="Retry loading products" variant="soft" onPress={() => setPreviewAttempt(value => value + 1)} /></View>}</>}
    {addressedFallback && <><AgentInfo agentId="catalog.address-error" label="Couldn’t load products for your address."><AppText style={shared.muted}>Couldn’t load products for your address.</AppText></AgentInfo><View ref={retryAddressedRef}><Button label="Try again" variant="soft" size="sm" onPress={() => {void loadCatalog();setPreviewAttempt(value => value+1);}} /></View></>}
    <Heading title={currentResults?.kind === 'favorites' || (!selectedAddress && previewFilter === 'favorites') ? 'Favorites' : home ? selectedAddress && !usePreview ? 'Available near you' : 'Explore our dairy' : currentResults?.kind === 'search' ? 'Search results' : 'Products'} />
    </View>}
    ListEmptyComponent={gridLoading ? <ProductGridSkeleton />
      : gridFailed ? <View style={{gap:8}}><AgentInfo agentId="catalog.status" label="Couldn’t load products."><AppText style={shared.muted}>Couldn’t load products.</AppText></AgentInfo><View ref={retryGridRef}><Button label="Try again" variant="soft" size="sm" onPress={() => {void loadCatalog();setPreviewAttempt(value => value+1);}} /></View></View>
      : browseFailedKind && currentResults?.kind === browseFailedKind ? <View style={{gap:8}}><AppText style={shared.muted}>{searchError || 'Couldn’t load products.'}</AppText><View ref={retryBrowseRef}><Button label="Try again" variant="soft" size="sm" onPress={() => void browse(currentResults.kind, currentResults.key)} /></View></View>
      : <AgentInfo agentId="catalog.status" label={emptyMessage}><AppText style={shared.muted}>{emptyMessage}</AppText></AgentInfo>}
    ListFooterComponent={<View style={{gap:10}}>{!expanded && groups.length > INITIAL_GROUPS ? <View ref={showMoreRef}><Button label={`Show more (${groups.length - INITIAL_GROUPS} more)`} variant="soft" onPress={() => setExpanded(true)} /></View> : null}{selectedAddress && (currentResults?.nextCursor ? <View ref={loadMoreRef}><Button label="Load more" variant="soft" loading={searching} onPress={() => void browse(currentResults.kind,currentResults.key,currentResults.nextCursor ?? undefined)} /></View> : !currentResults && cursor ? <View ref={loadMoreRef}><Button label="Load more" variant="soft" onPress={() => void loadCatalog(cursor)} /></View> : <></>) || <></>}</View>}
  /><AddressPanel visible={addressOpen} onClose={() => setAddressOpen(false)} /><BottomSheet visible={!!selected} onClose={() => setSelection(null)} agentCloseId={screenActive ? 'sheet.close' : undefined} title={selectedGroup?.baseName ?? selected?.name} subtitle={selected ? quantityLabelOf(selected) : undefined} refreshControl={
      <RefreshControl refreshing={productRefresh.refreshing} onRefresh={() => void productRefresh.onRefresh()} tintColor={colors.green} />
    }>{selected && <View style={{gap:12}}>
      {!!selection?.error && <AppText accessibilityLiveRegion="polite" style={shared.muted}>{selection.error}</AppText>}
      {selection?.unavailable ? <AppText style={shared.body}>This size is unavailable.</AppText> : <>
        <AppText style={shared.body}>{selected.description || 'Product details are not available.'}</AppText>
        {selectedGroup && selectedGroup.variants.length > 1 ? <View style={{gap:8}}>
          <AppText style={shared.label}>Quantity</AppText>
          <View style={styles.variantRow}>{selectedGroup.variants.map(variant => {
            const isOut = 'availability' in variant && variant.availability === 'OUT_OF_STOCK';
            const active = variant.variantId === selected.variantId;
            const qty = quantityLabelOf(variant) || variant.variantName;
            return <SheetVariantChip key={variant.variantId} variantId={variant.variantId} text={`${qty} · ${formatPaise(variant.sellingPaise)}`} chooseLabel={qty} price={formatPaise(variant.sellingPaise)} active={active} disabled={isOut} onChoose={() => setSelection(current => current ? {...current, item: variant} : current)} />;
          })}</View>
        </View> : null}
        <Price item={selected} />
        <View ref={sheetAddRef}><Button label="Add to cart" onPress={() => {
          void useCustomer.getState().updateCart(selected.variantId, 1, selected);
          setSelection(null);
        }} disabled={('availability' in selected && selected.availability === 'OUT_OF_STOCK') || !!pendingPlacement} fullWidth /></View>
        <View ref={sheetDetailsRef}><Button label="View details" variant="soft" fullWidth onPress={() => {
          const prodId = selected.productId;
          const varId = selected.variantId;
          setSelection(null);
          router.push({ pathname: '/product/[id]', params: { id: prodId, variantId: varId } });
        }} /></View>
      </>}
    </View>}</BottomSheet></Screen>;
}
const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  location: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.surfaceRaised, borderRadius: 30, paddingHorizontal: 11, paddingVertical: 9, maxWidth: '68%' },
  locationText: { fontSize: 12, fontFamily: fonts.semibold, color: colors.text, flexShrink: 1 },
  hero: { height: 180, borderRadius: 22, overflow: 'hidden', justifyContent: 'center' }, heroText: { width: '58%', gap: 8, padding: 16 }, heroTitle: { fontFamily: fonts.bold, fontSize: 22, lineHeight: 28, color: colors.brownDark },
  offer: {borderRadius:18, padding:15, flexDirection:'row', alignItems:'center', gap:12}, offerImage: {width:44, height:44, borderRadius:12},
  row: { gap: 10 }, tile: { width: '48%', flexGrow: 1, maxWidth: '50%', backgroundColor: colors.surfaceRaised, borderColor: colors.line, borderWidth: 1, borderRadius: 18, padding: 12, gap: 8 },
  imageBox: { height: 120, alignItems: 'center', justifyContent: 'center' }, productImage: { width: '100%', height: '100%' }, illustration: {position:'absolute', bottom:2, right:2, fontSize:9, color:colors.textSecondary, backgroundColor:'rgba(255,255,255,0.9)', paddingHorizontal:4, borderRadius:4}, productName: { fontFamily: fonts.semibold, color: colors.text, fontSize: 13, lineHeight: 18, minHeight: 36 },
  favorite: {position:'absolute', right:10, top:10, width:32, height:32, borderRadius:16, backgroundColor:colors.surfaceRaised, alignItems:'center', justifyContent:'center'},
  tileFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, price: { fontFamily: fonts.bold, fontSize: 15, color: colors.brownDark },
  prices: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 5 }, mrp: { color: colors.muted, textDecorationLine: 'line-through', fontSize: 11 }, discount: { color: colors.green, fontSize: 10, fontFamily: fonts.semibold },
  add: { width: 38, height: 38, borderRadius: 19, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center' }, count: { position: 'absolute', right: -3, top: -4, backgroundColor: colors.brown, borderRadius: 10, minWidth: 16, alignItems: 'center' }, countText: { fontSize: 9, color: colors.inverse },
  variantRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, variantChip: { borderWidth: 1, borderColor: colors.lineStrong, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: colors.surfaceRaised }, variantChipActive: { backgroundColor: colors.green, borderColor: colors.green }, variantChipText: { fontFamily: fonts.semibold, fontSize: 12, color: colors.text },
});
