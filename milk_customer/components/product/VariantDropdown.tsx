import { Ionicons } from '@expo/vector-icons';
import { useRef, useState, type ComponentRef } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { formatPaise, shared } from '@/components/connected/Shared';
import { quantityLabelOf } from '@/components/connected/productNames';
import { colors, fonts } from '@/constants/theme';
import type { CatalogItem } from '@/src/api/customer';
import { measureNode, useAgentTarget } from '@/store/agentUiStore';

function stockNote(variant: CatalogItem, previewOnlyIds?: ReadonlySet<string>): string {
  if (previewOnlyIds?.has(variant.variantId) || !('availability' in variant) || !variant.availability) {
    return 'Availability checked at your address';
  }
  if (variant.availability === 'OUT_OF_STOCK') return 'Out of stock';
  if (variant.availability === 'LOW_STOCK') {
    return variant.remaining ? `Only ${variant.remaining} left` : 'Low stock';
  }
  return 'In stock';
}

function VariantOption({
  variant,
  active,
  disabled,
  note,
  onChoose,
}: {
  variant: CatalogItem;
  active: boolean;
  disabled: boolean;
  note: string;
  onChoose: () => void;
}) {
  const ref = useRef<ComponentRef<typeof Pressable>>(null);
  const label = quantityLabelOf(variant) || variant.variantName;
  useAgentTarget(`product-detail.variant:${variant.variantId}`, {
    measure: () => measureNode(ref.current),
    activate: () => { if (!disabled) onChoose(); },
    meta: { label: `Choose ${label}, ${formatPaise(variant.sellingPaise)}${active ? ', selected' : ''}`, kind: 'button' },
  });
  return (
    <Pressable
      ref={ref}
      disabled={disabled}
      onPress={onChoose}
      accessibilityRole="button"
      accessibilityState={{ selected: active, disabled }}
      accessibilityLabel={`Choose ${label}, ${formatPaise(variant.sellingPaise)}`}
      style={[styles.option, active ? styles.optionActive : null, disabled ? styles.optionDisabled : null]}
    >
      <View style={{ flex: 1 }}>
        <AppText style={styles.optionSize}>{label}</AppText>
        <AppText style={shared.muted}>{note}</AppText>
      </View>
      <AppText style={styles.optionPrice}>{formatPaise(variant.sellingPaise)}</AppText>
      {active ? <Ionicons name="checkmark" size={20} color={colors.green} /> : null}
    </Pressable>
  );
}

/**
 * "Pack size" picker: trigger row (selected size + price + chevron)
 * opening a BottomSheet listing every variant. Options reuse the
 * existing `product-detail.variant:<variantId>` agent ids (OOS disabled).
 */
export function VariantDropdown({
  variants,
  selected,
  onSelect,
  previewOnlyIds,
}: {
  variants: CatalogItem[];
  selected: CatalogItem;
  onSelect: (variant: CatalogItem) => void;
  previewOnlyIds?: ReadonlySet<string>;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<ComponentRef<typeof Pressable>>(null);
  useAgentTarget('product-detail.variant-picker', {
    measure: () => measureNode(triggerRef.current),
    activate: () => setOpen(true),
    meta: { label: `Pack size picker, selected ${quantityLabelOf(selected) || selected.variantName} ${formatPaise(selected.sellingPaise)}`, kind: 'button' },
  });

  const selectedLabel = quantityLabelOf(selected) || selected.variantName;

  return (
    <View>
      <Pressable
        ref={triggerRef}
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`Pack size ${selectedLabel}, ${formatPaise(selected.sellingPaise)}. Change pack size`}
        style={styles.trigger}
      >
        <View style={{ flex: 1 }}>
          <AppText style={shared.muted}>Pack size</AppText>
          <AppText style={styles.triggerText}>{`${selectedLabel} · ${formatPaise(selected.sellingPaise)}`}</AppText>
        </View>
        <Ionicons name="chevron-down" size={20} color={colors.textSecondary} />
      </Pressable>

      {open ? (
        <BottomSheet visible={open} onClose={() => setOpen(false)} agentCloseId="product-detail.variant-close" title="Pack size">
          <View style={{ gap: 8 }}>
            {variants.map((variant) => {
              const disabled = 'availability' in variant && variant.availability === 'OUT_OF_STOCK';
              return (
                <VariantOption
                  key={variant.variantId}
                  variant={variant}
                  active={variant.variantId === selected.variantId}
                  disabled={disabled}
                  note={stockNote(variant, previewOnlyIds)}
                  onChoose={() => {
                    if (disabled) return;
                    setOpen(false);
                    onSelect(variant);
                  }}
                />
              );
            })}
          </View>
        </BottomSheet>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  trigger: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    borderWidth: 1, borderColor: colors.lineStrong, borderRadius: 14,
    backgroundColor: colors.surface, paddingHorizontal: 14, paddingVertical: 10,
  },
  triggerText: { fontFamily: fonts.semibold, fontSize: 14, color: colors.text },
  option: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    borderWidth: 1, borderColor: colors.line, borderRadius: 14,
    backgroundColor: colors.surface, paddingHorizontal: 14, paddingVertical: 12,
  },
  optionActive: { borderColor: colors.green, backgroundColor: colors.greenSoft },
  optionDisabled: { opacity: 0.45 },
  optionSize: { fontFamily: fonts.semibold, fontSize: 14, color: colors.text },
  optionPrice: { fontFamily: fonts.bold, fontSize: 14, color: colors.brownDark },
});
