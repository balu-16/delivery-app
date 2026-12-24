import { Ionicons } from '@expo/vector-icons';
import { useRef, type ComponentRef } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { colors } from '@/constants/theme';
import { measureNode, useAgentTarget } from '@/store/agentUiStore';

function StarButton({ value, active, onRate, size }: { value: number; active: boolean; onRate: (stars: number) => void; size: number }) {
  const ref = useRef<ComponentRef<typeof Pressable>>(null);
  useAgentTarget(`product-detail.rate:${value}`, { measure: () => measureNode(ref.current), activate: () => onRate(value), meta: { label: `Rate ${value} stars`, kind: 'button' } });
  return (
    <Pressable ref={ref} onPress={() => onRate(value)} accessibilityRole="button" accessibilityLabel={`Rate ${value} stars`} accessibilityState={{ selected: active }} hitSlop={6}>
      <Ionicons name={active ? 'star' : 'star-outline'} size={size} color={active ? colors.star : colors.mutedLight} />
    </Pressable>
  );
}

/**
 * Display mode: average + count. Input mode: tap stars 1-5 (agent
 * `product-detail.rate:<stars>` sets pending stars only — it never submits).
 */
export function RatingStars({
  value,
  count,
  interactive = false,
  onRate,
  size = 18,
  showText = true,
}: {
  value: number;
  count?: number;
  interactive?: boolean;
  onRate?: (stars: number) => void;
  size?: number;
  showText?: boolean;
}) {
  const filled = Math.round(value);
  const stars = [1, 2, 3, 4, 5].map((n) =>
    interactive && onRate ? (
      <StarButton key={n} value={n} active={n <= value} onRate={onRate} size={size} />
    ) : (
      <Ionicons key={n} name={n <= filled ? 'star' : 'star-outline'} size={size} color={n <= filled ? colors.star : colors.mutedLight} />
    ),
  );
  return (
    <View style={styles.row} accessibilityLabel={`${value.toFixed(1)} out of 5 stars${count !== undefined ? `, ${count} ratings` : ''}`}>
      <View style={styles.stars}>{stars}</View>
      {showText && !interactive ? (
        <AppText style={styles.text}>
          {count !== undefined && count > 0 ? `${value.toFixed(1)} (${count})` : value > 0 ? value.toFixed(1) : 'No ratings yet'}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  stars: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  text: { color: colors.textSecondary, fontSize: 12 },
});
