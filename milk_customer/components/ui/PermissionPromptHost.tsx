import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef, useState, type ComponentProps, type ComponentRef } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { colors, fonts, shadows } from '@/constants/theme';
import { useMotionEnabled } from '@/hooks/useMotionEnabled';
import {
  registerPermissionPresenter,
  unregisterPermissionPresenter,
  type PermissionPromptRequest,
} from '@/src/permissions/permission-prompt';
import { selectionFeedback } from '@/utils/haptics';
import { measureNode, useAgentTarget } from '@/store/agentUiStore';

type Pending = PermissionPromptRequest & { resolve: (value: boolean) => void };

type IconName = ComponentProps<typeof Ionicons>['name'];

/**
 * VX2: DairyDirect-themed permission explainer host. Mirrors BottomSheet's
 * animation (spring up + backdrop fade) but as a centered card — permission
 * asks must never be swipe-dismissed ambiguously: backdrop tap and Android
 * back both mean "Not now", exactly like the previous Alert cancel button.
 * Mounted once in the root layout so it covers tabs, /agent, and flows.
 */
export function PermissionPromptHost() {
  const [req, setReq] = useState<Pending | null>(null);
  const enabled = useMotionEnabled();
  const insets = useSafeAreaInsets();
  const translateY = useSharedValue(520);
  const backdrop = useSharedValue(0);

  useEffect(() => {
    registerPermissionPresenter(
      request => new Promise<boolean>(resolve => setReq({ ...request, resolve })),
    );
    return () => unregisterPermissionPresenter();
  }, []);

  useEffect(() => {
    if (req) {
      translateY.set(enabled ? withSpring(0, { damping: 22, stiffness: 220, mass: 0.8 }) : 0);
      backdrop.set(withTiming(1, { duration: 220 }));
    }
  }, [req, enabled, backdrop, translateY]);

  const settle = (value: boolean) => {
    selectionFeedback();
    backdrop.set(withTiming(0, { duration: 180 }));
    req?.resolve(value);
    setReq(null);
  };

  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));
  const backdropStyle = useAnimatedStyle(() => ({ opacity: backdrop.value * 0.42 }));

  const allowRef = useRef<ComponentRef<typeof View>>(null);
  const declineRef = useRef<ComponentRef<typeof View>>(null);
  // SENSITIVE: permission allow/decline is a human security decision —
  // measure only, never tapped by the agent.
  const messageRef = useRef<ComponentRef<typeof View>>(null);
  // What the prompt asks, readable by the agent (it covers the screen).
  useAgentTarget(req ? 'permission.message' : '', { measure: () => measureNode(messageRef.current), meta: { label: `Permission prompt: ${req?.title ?? ''} — ${req?.message ?? ''}`.slice(0, 160), kind: 'text' }, anyRoute: true, overlay: true });
  useAgentTarget(req ? 'permission.allow' : '', { measure: () => measureNode(allowRef.current), meta: { label: `${req?.allowLabel ?? 'Allow'} button`, kind: 'sensitive' }, anyRoute: true, overlay: true });
  useAgentTarget(req ? 'permission.decline' : '', { measure: () => measureNode(declineRef.current), meta: { label: `${req?.declineLabel ?? 'Not now'} button`, kind: 'sensitive' }, anyRoute: true, overlay: true });

  if (!req) return null;
  return (
    <Modal visible transparent statusBarTranslucent animationType="none" onRequestClose={() => settle(false)}>
      <View style={styles.root}>
        <Animated.View style={[styles.backdropFill, backdropStyle]}>
          {/* agent-exempt: backdrop duplicates permission.decline (a human-only choice) */}
          <Pressable style={StyleSheet.absoluteFill} onPress={() => settle(false)} accessibilityLabel="Not now" />
        </Animated.View>
        <Animated.View
          style={[styles.card, { paddingBottom: Math.max(insets.bottom, 18) }, sheetStyle]}
          accessibilityViewIsModal
        >
          <View style={styles.iconWrap}>
            <Ionicons name={(req.icon ?? 'notifications-outline') as IconName} size={26} color={colors.green} />
          </View>
          <View ref={messageRef}><AppText style={styles.title}>{req.title}</AppText>
          <AppText style={styles.body}>{req.message}</AppText></View>
          <View ref={allowRef}><Button label={req.allowLabel} fullWidth onPress={() => settle(true)} /></View>
          <View ref={declineRef}><Button label={req.declineLabel} variant="ghost" fullWidth onPress={() => settle(false)} /></View>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  backdropFill: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: '#2B2118' },
  card: {
    marginHorizontal: 20,
    marginBottom: 20,
    padding: 24,
    paddingTop: 24,
    borderRadius: 28,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surfaceRaised,
    gap: 10,
    ...shadows.card,
  },
  iconWrap: {
    alignSelf: 'center',
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.greenSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  title: {
    fontFamily: fonts.semibold,
    fontSize: 19,
    lineHeight: 26,
    color: colors.text,
    textAlign: 'center',
  },
  body: {
    fontSize: 13.5,
    lineHeight: 20,
    color: colors.textSecondary,
    textAlign: 'center',
    marginBottom: 6,
  },
});
