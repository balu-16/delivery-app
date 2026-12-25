import type { Href } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { BackButton } from '@/components/connected/BackButton';
import { AppText } from '@/components/ui/AppText';
import { colors, fonts } from '@/constants/theme';
import { MiloTypeButton } from '@/components/connected/MiloTypeButton';

/**
 * VX8-4: the back affordance now lives in BackButton (shared fallback:
 * pop when possible, else replace to fallbackHref). Callers may still pass
 * an explicit onBack; when they don't, BackButton's unified fallback runs.
 */
export function PageHeader({ title, sub, onBack, fallbackHref }: { title: string; sub?: string; onBack?: () => void; fallbackHref?: Href }) {
  return (
    <View style={styles.header}>
      <BackButton onPress={onBack} fallbackHref={fallbackHref} agentId="header.back" />
      <View style={{ flex: 1 }}>
        <AppText style={styles.title}>{title}</AppText>
        {sub ? <AppText style={styles.sub}>{sub}</AppText> : null}
      </View>
      <MiloTypeButton />
    </View>
  );
}
const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { fontFamily: fonts.bold, fontSize: 20, lineHeight: 26, color: colors.brownDark },
  sub: { fontSize: 12, color: colors.textSecondary },
});
