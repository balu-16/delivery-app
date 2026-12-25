import { useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { AppText } from '@/components/ui/AppText';
import { ProductTile, type DisplayItem } from '@/components/connected/ProductTile';
import { shared } from '@/components/connected/Shared';
import { baseNameOf } from '@/components/connected/productNames';
import type { CatalogItem } from '@/src/api/customer';

/**
 * Horizontal "Similar products" rail: same-category products excluding the
 * current family (any sibling variant/product/base name), one tile per
 * base name. Hidden entirely when empty. Tiles reuse the extracted
 * ProductTile registrations; this rail passes its own select
 * (router.push to the detail page) with agentActive on this route.
 */
export function SimilarProducts({
  current,
  familyVariantIds,
  loadItems,
  reloadKey,
}: {
  current: CatalogItem;
  familyVariantIds: string[];
  loadItems: () => Promise<DisplayItem[]>;
  reloadKey?: string;
}) {
  const [items, setItems] = useState<DisplayItem[]>([]);
  const currentBase = baseNameOf(current).toLowerCase();
  const familyKey = familyVariantIds.join(',');
  const family = useMemo(() => new Set(familyKey ? familyKey.split(',') : []), [familyKey]);

  useEffect(() => {
    let active = true;
    void loadItems()
      .then((loaded) => { if (active) setItems(loaded ?? []); })
      .catch(() => { if (active) setItems([]); });
    return () => { active = false; };
  }, [current.productId, current.categoryId, reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const similar = useMemo(() => {
    const byBase = new Map<string, DisplayItem[]>();
    for (const item of items) {
      if (item.categoryId !== current.categoryId) continue;
      if (family.has(item.variantId)) continue;
      if (item.productId === current.productId) continue;
      const base = baseNameOf(item).toLowerCase();
      if (base === currentBase) continue;
      const group = byBase.get(base) ?? [];
      group.push(item);
      byBase.set(base, group);
    }
    return [...byBase.values()].map((group) => {
      const inStock = group.filter((v) => !('availability' in v) || v.availability !== 'OUT_OF_STOCK');
      const pool = inStock.length ? inStock : group;
      const representative = [...pool].sort((a, b) => Number(a.sellingPaise) - Number(b.sellingPaise))[0] ?? group[0]!;
      return { representative, variants: group };
    });
  }, [items, current, family, currentBase]);

  if (!similar.length) return null;

  const select = (item: DisplayItem) => {
    router.push({ pathname: '/product/[id]', params: { id: item.productId, variantId: item.variantId } });
  };

  return (
    <View style={styles.wrap}>
      <AppText style={shared.label}>Similar products</AppText>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {similar.map(({ representative, variants }) => (
          <ProductTile
            key={representative.variantId}
            item={representative}
            select={select}
            variantCount={variants.length}
            baseName={baseNameOf(representative)}
            groupProductIds={variants.map((v) => v.productId)}
            agentVariantIds={variants.map((v) => v.variantId)}
            agentVariantItems={variants}
            agentActive
            style={styles.tile}
          />
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 10 },
  row: { gap: 10, paddingRight: 4 },
  tile: { width: 168, maxWidth: 168, flexGrow: 0 },
});
