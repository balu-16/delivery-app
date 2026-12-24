import { router, type Href } from 'expo-router';
import { useRef, type ComponentRef } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { colors, fonts } from '@/constants/theme';
import { measureNode, useAgentTarget } from '@/store/agentUiStore';

/** Unified fallback when there is nothing to go back to (deep link / cold start). */
export const DEFAULT_BACK_FALLBACK_HREF = '/home' as Href;

export interface BackButtonProps {
  /** Explicit handler. When omitted, the unified fallback below is used. */
  onPress?: () => void;
  /** Where to land when the navigation stack is empty. Default: '/home'. */
  fallbackHref?: Href;
  accessibilityLabel?: string;
  /** Screen-agent target id when the caller wants this back button offered
   *  to the agent (Phase 2: PageHeader passes 'header.back'). */
  agentId?: string;
}

/**
 * VX8-4: the one back affordance, extracted from PageHeader. Behaviour is
 * unified everywhere it is used: pop the stack when possible, otherwise
 * replace to `fallbackHref` (previously each screen hand-rolled its own
 * ternary — or a bare router.back() that dead-ends on a deep link).
 */
export function BackButton({ onPress, fallbackHref = DEFAULT_BACK_FALLBACK_HREF, accessibilityLabel = 'Back', agentId }: BackButtonProps) {
  const handlePress = onPress ?? (() => {
    if (typeof router.canGoBack === 'function' && router.canGoBack()) router.back();
    else router.replace(fallbackHref);
  });
  const ref = useRef<ComponentRef<typeof Pressable>>(null);
  useAgentTarget(agentId ?? '', { measure: () => measureNode(ref.current), activate: handlePress, meta: { label: `${accessibilityLabel} button`, kind: 'button' } });
  return (
    <Pressable ref={ref} onPress={handlePress} accessibilityRole="button" accessibilityLabel={accessibilityLabel} hitSlop={12} style={s.btn}>
      <AppText style={s.back}>‹ Back</AppText>
    </Pressable>
  );
}

const s = StyleSheet.create({
  btn: { paddingVertical: 8, paddingRight: 4 },
  back: { fontFamily: fonts.semibold, fontSize: 14, color: colors.green },
});
