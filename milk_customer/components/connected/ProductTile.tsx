import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { memo, useRef, type ComponentRef } from 'react';
import { Pressable, StyleSheet, View, type GestureResponderEvent, type PressableInstance, type StyleProp, type ViewStyle } from 'react-native';
import { PressableScale } from '@/components/animations/PressableScale';
import { useFlyToCart } from '@/components/animations/FlyToCart';
import { AppText } from '@/components/ui/AppText';
import { images } from '@/constants/assets';
import { colors, fonts } from '@/constants/theme';
import type { CatalogItem, CatalogPreviewItem } from '@/src/api/customer';
import { useCustomer } from '@/src/store/customer';
import { measureNode, useAgentTargets } from '@/store/agentUiStore';
import { formatPaise, shared } from './Shared';
import { useProductPhoto } from './useProductPhoto';
import { quantityLabelOf } from './productNames';

export type DisplayItem = CatalogItem | CatalogPreviewItem;

export function isDiscounted(item: DisplayItem): boolean {
  if (!/^\d+$/.test(item.mrpPaise) || !/^\d+$/.test(item.sellingPaise)) return false;
  const mrp = item.mrpPaise.replace(/^0+(?=\d)/, '');
  const price = item.sellingPaise.replace(/^0+(?=\d)/, '');
  return mrp.length > price.length || (mrp.length === price.length && mrp > price);
}

export function Price({ item }: { item: DisplayItem }) {
  return <View><View style={styles.prices}><AppText style={styles.price}>{formatPaise(item.sellingPaise)}</AppText>{isDiscounted(item) && <AppText style={styles.mrp}>{formatPaise(item.mrpPaise)}</AppText>}</View>{isDiscounted(item) && item.discountPercent > 0 && <AppText style={styles.discount}>{item.discountPercent}% off</AppText>}</View>;
}

export const ProductTile = memo(function ProductTile({ item, select, variantCount = 1, baseName, groupProductIds, agentVariantIds, agentVariantItems, agentActive, style }: { item: DisplayItem; select: (item: DisplayItem) => void; variantCount?: number; baseName?: string; groupProductIds?: string[]; agentVariantIds?: string[]; agentVariantItems?: DisplayItem[]; agentActive?: boolean; style?: StyleProp<ViewStyle> }) {
  const ref = useRef<PressableInstance>(null);
  const tileRef = useRef<ComponentRef<typeof View>>(null);
  const tileAgentIds = agentActive ? [...new Set([item.variantId, ...(agentVariantIds ?? [])])] : [];
  // Labels carry what the tile SHOWS (size, price, stock) so the agent can
  // compare and answer without a screenshot.
  const facts = (value: DisplayItem) => {
    const size = quantityLabelOf(value);
    const stock = 'availability' in value && value.availability === 'OUT_OF_STOCK' ? ', out of stock' : '';
    return `${size ? `, ${size}` : ''}, ${formatPaise(value.sellingPaise)}${stock}`;
  };
  useAgentTargets(tileAgentIds.map(id => `product:${id}`), { measure: () => measureNode(tileRef.current), activate: () => select(item), meta: { label: `${baseName ?? item.name}${facts(item)}${variantCount > 1 ? `, ${variantCount} sizes` : ''}`, kind: 'product' } });
  const { fly } = useFlyToCart();
  const quantity = useCustomer(s => Number(s.cart?.lines.find(l => l.variantId === item.variantId)?.quantity ?? 0));
  const add = useCustomer(s => s.updateCart);
  // REWORK-2D: a merged tile is favorited if ANY sibling productId is.
  const favoriteIds = groupProductIds?.length ? groupProductIds : [item.productId];
  const favorite = useCustomer(s => favoriteIds.some(id => s.favorites.includes(id)));
  const favoritesReady = useCustomer(s => s.favoritesLoaded);
  const toggleFavorite = useCustomer(s => s.toggleFavorite);
  const onToggleFavorite = () => {
    const state = useCustomer.getState();
    const activeId = favoriteIds.find(id => state.favorites.includes(id));
    // Favoriting toggles the representative; unfavoriting clears whichever
    // sibling productId currently holds the favorite.
    void toggleFavorite(activeId ?? item.productId);
  };
  const favRef = useRef<PressableInstance>(null);
  useAgentTargets(tileAgentIds.map(id => `product:${id}.favorite`), { measure: () => measureNode(favRef.current), activate: () => { if (favoritesReady) onToggleFavorite(); }, meta: { label: `${favorite ? 'Remove' : 'Add'} ${baseName ?? item.name} ${favorite ? 'from' : 'to'} favorites`, kind: 'button' } });
  const blocked = useCustomer(s => !!s.pendingPlacement);
  const outOfStock = 'availability' in item && item.availability === 'OUT_OF_STOCK';
  const disabled = outOfStock || blocked;
  useAgentTargets(tileAgentIds.map(id => `product:${id}.add`), (id) => { const vid = id.slice('product:'.length, -'.add'.length); const targetItem = agentVariantItems?.find(v => v.variantId === vid) ?? item; const inCart = Number(useCustomer.getState().cart?.lines.find(l => l.variantId === vid)?.quantity ?? 0); return { measure: () => measureNode(ref.current), activate: () => { if (!disabled && !('availability' in targetItem && targetItem.availability === 'OUT_OF_STOCK')) void add(targetItem.variantId, 1, targetItem); }, meta: { label: `Add ${targetItem.name}${facts(targetItem)} to cart${inCart > 0 ? `, ${inCart} already in cart` : ''}`, kind: 'add-button', state: { disabled: disabled || ('availability' in targetItem && targetItem.availability === 'OUT_OF_STOCK') } } }; });
  const photo = useProductPhoto(item.images[0], item.name);
  const onAdd = (event: GestureResponderEvent) => { const line=useCustomer.getState().cart?.lines.find(value => value.variantId === item.variantId); if (!line || line.unitPricePaise === item.sellingPaise) fly(photo.source ?? images.logoEmblem, ref, event); void add(item.variantId, 1, item); };
  return <View ref={tileRef} style={[styles.tile, style]}>
    <Pressable onPress={() => select(item)} accessibilityRole="button" accessibilityLabel={`View ${item.name}`}>
      <View style={styles.imageBox}>{photo.source ? <Image source={photo.source} placeholder={photo.placeholder} cachePolicy="memory-disk" onError={photo.onError} style={styles.productImage} contentFit="contain" placeholderContentFit="contain" /> : <Ionicons name="leaf-outline" size={30} color={colors.green} />}{photo.illustrative && <AppText style={styles.illustration}>Illustration</AppText>}</View>
      <AppText style={styles.productName} numberOfLines={2}>{baseName ?? item.name}</AppText>
      <AppText style={shared.muted}>{quantityLabelOf(item) || 'Select quantity'}{variantCount > 1 ? ` · +${variantCount - 1} sizes` : ''}</AppText>
    </Pressable>
    <Pressable ref={favRef} style={styles.favorite} disabled={!favoritesReady} onPress={onToggleFavorite} accessibilityRole="button" accessibilityLabel={`${favorite ? 'Remove' : 'Add'} ${baseName ?? item.name} ${favorite ? 'from' : 'to'} favorites`} accessibilityState={{selected:favorite,disabled:!favoritesReady}}><Ionicons name={favorite ? 'heart' : 'heart-outline'} size={20} color={favorite ? colors.danger : colors.textSecondary} /></Pressable>
    <View style={styles.tileFooter}><View><Price item={item} />{outOfStock && <AppText style={shared.muted}>Out of stock</AppText>}</View>
      <PressableScale ref={ref} style={[styles.add, disabled ? { opacity: 0.4 } : null]} onPress={onAdd} disabled={disabled} accessibilityRole="button" accessibilityLabel={`Add ${item.name} to cart${quantity > 0 ? `, ${quantity} already in cart` : ''}`}><Ionicons name="add" size={22} color={colors.inverse} />{quantity > 0 && <View style={styles.count}><AppText style={styles.countText}>{quantity}</AppText></View>}</PressableScale>
    </View>
  </View>;
});

const styles = StyleSheet.create({
  tile: { width: '48%', flexGrow: 1, maxWidth: '50%', backgroundColor: colors.surfaceRaised, borderColor: colors.line, borderWidth: 1, borderRadius: 18, padding: 12, gap: 8 },
  imageBox: { height: 120, alignItems: 'center', justifyContent: 'center' }, productImage: { width: '100%', height: '100%' }, illustration: {position:'absolute', bottom:2, right:2, fontSize:9, color:colors.textSecondary, backgroundColor:'rgba(255,255,255,0.9)', paddingHorizontal:4, borderRadius:4}, productName: { fontFamily: fonts.semibold, color: colors.text, fontSize: 13, lineHeight: 18, minHeight: 36 },
  favorite: {position:'absolute', right:10, top:10, width:32, height:32, borderRadius:16, backgroundColor:colors.surfaceRaised, alignItems:'center', justifyContent:'center'},
  tileFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, price: { fontFamily: fonts.bold, fontSize: 15, color: colors.brownDark },
  prices: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 5 }, mrp: { color: colors.muted, textDecorationLine: 'line-through', fontSize: 11 }, discount: { color: colors.green, fontSize: 10, fontFamily: fonts.semibold },
  add: { width: 38, height: 38, borderRadius: 19, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center' }, count: { position: 'absolute', right: -3, top: -4, backgroundColor: colors.brown, borderRadius: 10, minWidth: 16, alignItems: 'center' }, countText: { fontSize: 9, color: colors.inverse },
});
