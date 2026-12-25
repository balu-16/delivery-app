import { Ionicons } from '@expo/vector-icons';
import type { MaterialTopTabBarProps } from 'expo-router/js-top-tabs';
import { Image } from 'expo-image';
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { Animated as NativeAnimated, Easing, StyleSheet, useWindowDimensions, type PressableInstance, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

import { GrassBand } from '@/components/layout/GrassBand';
import type { SharedValue } from 'react-native-reanimated';
import { PressableScale } from '@/components/animations/PressableScale';
import { AppText } from '@/components/ui/AppText';
import { images } from '@/constants/assets';
import { colors, fonts, shadows } from '@/constants/theme';
import { useMotionEnabled } from '@/hooks/useMotionEnabled';
import { useCustomer } from '@/src/store/customer';
import { useCartTargetStore } from '@/store/cartTargetStore';
import { cowRingFor, isVoiceConversationActive, useVoiceSessionStore, type VoiceState } from '@/store/voiceSessionStore';
import { measureNode, useAgentTarget, useAgentUiStore } from '@/store/agentUiStore';
import { selectionFeedback } from '@/utils/haptics';
import { measureInWindow } from '@/utils/layout';

type TabKey = 'home' | 'products' | 'my-dairy' | 'cart' | 'profile';

const tabConfig: Record<
  TabKey,
  { label: string; icon: ComponentProps<typeof Ionicons>['name']; activeIcon: ComponentProps<typeof Ionicons>['name'] }
> = {
  home: { label: 'Home', icon: 'home-outline', activeIcon: 'home' },
  products: { label: 'Products', icon: 'grid-outline', activeIcon: 'grid' },
  'my-dairy': { label: 'My Dairy', icon: 'grid-outline', activeIcon: 'grid' },
  cart: { label: 'Cart', icon: 'cart-outline', activeIcon: 'cart' },
  profile: { label: 'Profile', icon: 'person-outline', activeIcon: 'person' },
};

/** The tab bar is visible on every tab screen. */
const TAB_ROUTES = ['/home', '/products', '/my-dairy', '/cart', '/profile'] as const;

export function TabBar({ state, position, navigateToTab, brushX, brushStrength }: MaterialTopTabBarProps & { brushX: SharedValue<number>; brushStrength: SharedValue<number> }) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const enabled = useMotionEnabled();
  const barWidth = Math.min(width - 28, 460);
  const itemWidth = (barWidth - 12) / 5;
  const mascotY = useSharedValue(0);
  const cartRef = useRef<PressableInstance>(null);
  // Screen-agent targets: every tab registers its live position + real
  // press handler so the snapshot loop can navigate tabs visibly. The
  // centre cow IS the My Dairy tab: for the agent it registers as
  // tab.my-dairy with a plain tab switch (never the cow's stop/interrupt
  // handler — the agent must not stop itself by "tapping" the cow).
  const tabNodeRefs = useRef(new Map<TabKey, unknown>());
  const tabPressRefs = useRef(new Map<TabKey, () => void>());
  useAgentTarget('tab.home', { measure: () => measureNode(tabNodeRefs.current.get('home')), activate: () => tabPressRefs.current.get('home')?.(), meta: { label: 'Home tab', kind: 'tab' }, routes: TAB_ROUTES });
  useAgentTarget('tab.products', { measure: () => measureNode(tabNodeRefs.current.get('products')), activate: () => tabPressRefs.current.get('products')?.(), meta: { label: 'Products tab', kind: 'tab' }, routes: TAB_ROUTES });
  useAgentTarget('tab.cart', { measure: () => measureNode(tabNodeRefs.current.get('cart')), activate: () => tabPressRefs.current.get('cart')?.(), meta: { label: 'Cart tab', kind: 'tab' }, routes: TAB_ROUTES });
  useAgentTarget('tab.profile', { measure: () => measureNode(tabNodeRefs.current.get('profile')), activate: () => tabPressRefs.current.get('profile')?.(), meta: { label: 'Profile tab', kind: 'tab' }, routes: TAB_ROUTES });
  const tabNavigateRefs = useRef(new Map<TabKey, () => void>());
  useAgentTarget('tab.my-dairy', { measure: () => measureNode(tabNodeRefs.current.get('my-dairy')), activate: () => tabNavigateRefs.current.get('my-dairy')?.(), meta: { label: 'My Dairy tab', kind: 'tab' }, routes: TAB_ROUTES });
  const setTarget = useCartTargetStore((store) => store.setTarget);
  const count = useCustomer((store) =>
    store.cart?.lines.reduce((total, line) => total + Number(line.quantity), 0) ?? 0,
  );
  // VX8-4: live voice session (published by VoiceOverlay / agent screen).
  // The ring around the centre cow mirrors it on every tab screen; tapping
  // the cow while a conversation is active interrupts instead of navigating.
  const voiceState = useVoiceSessionStore((store) => store.voiceState);
  const interruptVoice = useVoiceSessionStore((store) => store.interrupt);
  const wakeVoice = useVoiceSessionStore((store) => store.wake);
  const voiceActive = isVoiceConversationActive(voiceState);
  const agentRunning = useAgentUiStore((store) => store.running);
  const stopAgent = useAgentUiStore((store) => store.stop);
  const activeIndex = state.index;

  const updateTarget = () => {
    measureInWindow(cartRef).then((box) => { if (box) setTarget(box); });
  };
  useEffect(() => {
    const timer = setTimeout(updateTarget, 200);
    return () => clearTimeout(timer);
    // Re-measure after a window or safe-area change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setTarget, width, height, insets.bottom]);

  const pillStyle = {
    transform: [{ translateX: position.interpolate({
      inputRange: [0, 1, 2, 3, 4],
      outputRange: [0, 1, 2, 3, 4].map((i) => 6 + itemWidth * i + itemWidth / 2 - 30),
      extrapolate: 'clamp',
    }) }],
    opacity: position.interpolate({ inputRange: [0, 1, 2, 3, 4], outputRange: [1, 1, 0, 1, 1], extrapolate: 'clamp' }),
  };

  const mascotStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: mascotY.value }],
  }));

  const hop = () => {
    if (!enabled) return;
    mascotY.set(
      withSequence(
        withTiming(-9, { duration: 120 }),
        withSpring(0, { damping: 7, stiffness: 180 }),
      ),
    );
  };

  /** Human press: the cow (My Dairy) stops/interrupts Milo when active. */
  const pressFor = (index: number) => () => {
    const route = state.routes[index]!;
    const isCenter = route.name === 'my-dairy';
    selectionFeedback();
    // VX8-4: cow tap while Milo is mid-conversation = interrupt
    // (the registered owner handler barge-in/stops it); no tab
    // switch, no hop. Inactive/idle/error/standby keeps the tab.
    // A visible agent run takes priority: cow tap stops Milo's
    // on-screen work instead of navigating.
    if (isCenter && agentRunning) {
      stopAgent();
      return;
    }
    if (isCenter && voiceActive && interruptVoice) {
      interruptVoice();
      return;
    }
    if (isCenter) hop();
    if (index !== activeIndex) navigateToTab(route.key);
  };
  // Latest handlers for the screen-agent tab targets, refreshed after
  // every commit (never written during render).
  useEffect(() => {
    tabPressRefs.current = new Map(state.routes.map((route, index) => [route.name as TabKey, pressFor(index)]));
    tabNavigateRefs.current = new Map(state.routes.map((route, index) => [route.name as TabKey, () => { if (index !== state.index) navigateToTab(route.key); }]));
  });

  return (
    <View
      pointerEvents="box-none"
      style={[styles.outer, { bottom: Math.max(insets.bottom, 10) }]}
    >
      <GrassBand brushX={brushX} brushStrength={brushStrength} />
      <View style={[styles.bar, { width: barWidth }]}>
        <LinearGradient
          colors={['#FFFCF6', '#FAF0E0']}
          start={{ x: 0.2, y: 0 }}
          end={{ x: 0.8, y: 1 }}
          style={[StyleSheet.absoluteFill, styles.barSurface]}
        />
        <NativeAnimated.View
          pointerEvents="none"
          style={[styles.pill, { width: 60, left: 0 }, pillStyle]}
        />
        {state.routes.map((route, index) => {
          const key = route.name as TabKey;
          const config = tabConfig[key] ?? tabConfig.home;
          const isActive = index === activeIndex;
          const isCenter = key === 'my-dairy';
          const emphasis = position.interpolate({ inputRange: [index - 1, index, index + 1], outputRange: [0, 1, 0], extrapolate: 'clamp' });

          const onPress = pressFor(index);

          if (isCenter) {
            return (
              // agent-exempt: registered as tab.my-dairy (its child node is measured via tabNodeRefs)
              <PressableScale
                key={route.key}
                onPress={onPress}
                onLongPress={() => {
                  // Hold cow 3s = "Hey Milo": start listening exactly like
                  // the wake word (no-op while a task/conversation runs).
                  if (!agentRunning && !voiceActive) {
                    selectionFeedback();
                    wakeVoice?.();
                  }
                }}
                delayLongPress={3000}
                haptic="none"
                style={styles.tab}
                testID="center-cow-tab"
                accessibilityLabel={agentRunning ? 'Stop Milo' : voiceActive ? 'Interrupt Milo' : 'My Dairy'}
                accessibilityHint={agentRunning || voiceActive ? undefined : 'Hold for 3 seconds to talk to Milo'}
                accessibilityRole="tab"
                accessibilityState={{ selected: isActive }}
              >
                <Animated.View
                  ref={(node: unknown) => {
                    if (node) tabNodeRefs.current.set(key, node);
                    else tabNodeRefs.current.delete(key);
                  }}
                  style={[
                    styles.mascotBubble,
                    isActive ? styles.mascotBubbleActive : null,
                    mascotStyle,
                  ]}
                >
                  <CowRing state={voiceState} motionEnabled={enabled} />
                  <Image source={images.navCow} style={styles.mascot} contentFit="contain" />
                </Animated.View>
                <View>
                  <AppText style={[styles.centerLabel, { color: colors.textSecondary }]}>{config.label}</AppText>
                  <NativeAnimated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: emphasis }]}>
                    <AppText style={[styles.centerLabel, { color: colors.green }]}>{config.label}</AppText>
                  </NativeAnimated.View>
                </View>
              </PressableScale>
            );
          }

          return (
            // agent-exempt: registered as tab.<name> (its child node is measured via tabNodeRefs)
            <PressableScale
              key={route.key}
              onPress={onPress}
              haptic="none"
              style={styles.tab}
              accessibilityLabel={config.label}
              accessibilityRole="tab"
              accessibilityState={{ selected: isActive }}
            >
              <View
                ref={(node) => {
                  if (key === 'cart') cartRef.current = node as PressableInstance | null;
                  if (node) tabNodeRefs.current.set(key, node);
                  else tabNodeRefs.current.delete(key);
                }}
                collapsable={false}
                style={styles.iconWrap}
                onLayout={key === 'cart' ? updateTarget : undefined}
              >
                <Ionicons name={config.icon} size={22} color={colors.textSecondary} />
                <NativeAnimated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: emphasis, alignItems: 'center', justifyContent: 'center' }]}>
                  <Ionicons name={config.activeIcon} size={22} color={colors.green} />
                </NativeAnimated.View>
                {key === 'cart' && count > 0 ? <CartBadge count={count} /> : null}
              </View>
              <View>
                <AppText style={[styles.label, { color: colors.textSecondary }]}>{config.label}</AppText>
                <NativeAnimated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: emphasis }]}>
                  <AppText style={[styles.label, styles.labelActive, { color: colors.green }]}>{config.label}</AppText>
                </NativeAnimated.View>
              </View>
            </PressableScale>
          );
        })}
      </View>
    </View>
  );
}

/**
 * VX8-4: ring around the centre cow mirroring the live voice state.
 * Motion comes from cowRingFor (orbVisualFor underneath — same mapping as
 * the chat MiloOrb, which is unchanged): listening breathes + pulses
 * slowly, thinking orbits fast, waking/speaking pulse fast, standby is a
 * faint still ring, error stays dimmed/still, idle renders nothing.
 * Reduced-motion users get a static ring (no loops).
 */
function CowRing({ state, motionEnabled }: { state: VoiceState; motionEnabled: boolean }) {
  const ring = cowRingFor(state);
  const [rotate] = useState(() => new NativeAnimated.Value(0));
  const [pulse] = useState(() => new NativeAnimated.Value(0));
  const [breathe] = useState(() => new NativeAnimated.Value(1));

  useEffect(() => {
    rotate.setValue(0);
    if (!motionEnabled || ring.orbitDurationMs === null) return undefined;
    const loop = NativeAnimated.loop(
      NativeAnimated.timing(rotate, { toValue: 1, duration: ring.orbitDurationMs, easing: Easing.linear, useNativeDriver: false }),
    );
    loop.start();
    return () => { loop.stop(); rotate.setValue(0); };
  }, [state, motionEnabled, ring.orbitDurationMs, rotate]);

  useEffect(() => {
    pulse.setValue(0);
    if (!motionEnabled || ring.pulseDurationMs === null) return undefined;
    const loop = NativeAnimated.loop(
      NativeAnimated.timing(pulse, { toValue: 1, duration: ring.pulseDurationMs, easing: Easing.out(Easing.quad), useNativeDriver: false }),
    );
    loop.start();
    return () => { loop.stop(); pulse.setValue(0); };
  }, [state, motionEnabled, ring.pulseDurationMs, pulse]);

  useEffect(() => {
    if (!motionEnabled || ring.breatheDurationMs === null) {
      breathe.setValue(1);
      return undefined;
    }
    const duration = ring.breatheDurationMs;
    const loop = NativeAnimated.loop(
      NativeAnimated.sequence([
        NativeAnimated.timing(breathe, { toValue: ring.breatheScale, duration, easing: Easing.inOut(Easing.ease), useNativeDriver: false }),
        NativeAnimated.timing(breathe, { toValue: 1, duration, easing: Easing.inOut(Easing.ease), useNativeDriver: false }),
      ]),
    );
    loop.start();
    return () => { loop.stop(); breathe.setValue(1); };
  }, [state, motionEnabled, ring.breatheDurationMs, ring.breatheScale, breathe]);

  if (!ring.visible) return null;

  const borderColor = state === 'error' ? colors.danger : '#EE7B52';
  const baseOpacity = ring.dimmed ? 0.5 : 1;
  const rotateStyle = rotate.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const pulseScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.35] });
  const pulseOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.5, 0] });

  return (
    <View pointerEvents="none" testID="cow-voice-ring" style={styles.cowRingWrap}>
      {ring.pulseDurationMs !== null && motionEnabled ? (
        <NativeAnimated.View style={[styles.cowRing, { borderColor, transform: [{ scale: pulseScale }], opacity: pulseOpacity }]} />
      ) : null}
      <NativeAnimated.View style={[styles.cowRing, { borderColor, opacity: baseOpacity, transform: [{ scale: breathe }] }]} />
      {ring.orbitDurationMs !== null ? (
        <NativeAnimated.View style={[styles.cowOrbitRing, { borderColor, opacity: baseOpacity, transform: [{ rotate: rotateStyle }] }]}>
          <View style={styles.cowOrbitDot} />
        </NativeAnimated.View>
      ) : null}
    </View>
  );
}

function CartBadge({ count }: { count: number }) {
  const enabled = useMotionEnabled();
  const scale = useSharedValue(1);
  const previous = useRef(count);

  useEffect(() => {
    if (previous.current === count) return;
    previous.current = count;
    if (!enabled) return;
    scale.value = withSequence(
      withTiming(1.35, { duration: 120 }),
      withSpring(1, { damping: 8, stiffness: 220 }),
    );
  }, [count, enabled, scale]);

  const style = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));

  return (
    <Animated.View style={[styles.cartBadge, style]}>
      <AppText style={styles.cartBadgeText}>{count > 9 ? '9+' : count}</AppText>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  outer: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 20,
  },
  bar: {
    zIndex: 1,
    height: 66,
    borderRadius: 24,
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 6,
    paddingBottom: 2,
    ...shadows.tab,
    overflow: 'visible',
  },
  barSurface: { borderRadius: 24, overflow: 'hidden' },
  pill: {
    position: 'absolute',
    bottom: 6,
    height: 54,
    borderRadius: 27,
    backgroundColor: colors.tabIndicator,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.72)',
  },
  tab: {
    flex: 1,
    height: 64,
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingBottom: 7,
    zIndex: 2,
  },
  iconWrap: {
    height: 26,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 1,
  },
  label: {
    fontFamily: fonts.medium,
    fontSize: 9.5,
    lineHeight: 13,
    letterSpacing: 0.05,
  },
  labelActive: {
    fontFamily: fonts.semibold,
  },
  mascotBubble: {
    position: 'absolute',
    top: -33,
    width: 66,
    height: 66,
    borderRadius: 33,
    backgroundColor: colors.surfaceStrong,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
    borderColor: '#FFF8EC',
    ...shadows.float,
  },
  mascotBubbleActive: {
    borderColor: colors.greenSoft,
    backgroundColor: '#FFFCF4',
  },
  mascot: {
    width: 50,
    height: 66,
    marginTop: -2,
  },
  cowRingWrap: {
    position: 'absolute',
    inset: -7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cowRing: {
    position: 'absolute',
    inset: 0,
    borderRadius: 999,
    borderWidth: 2.5,
  },
  cowOrbitRing: {
    position: 'absolute',
    inset: 0,
    borderRadius: 999,
    borderWidth: 1.2,
    borderColor: 'rgba(238,123,82,0.35)',
  },
  cowOrbitDot: {
    position: 'absolute',
    top: -4,
    left: '50%',
    marginLeft: -4,
    width: 8,
    height: 8,
    borderRadius: 999,
    backgroundColor: '#F28C5A',
    shadowColor: '#E8764B',
    shadowOpacity: 0.8,
    shadowRadius: 6,
  },
  centerLabel: {
    fontFamily: fonts.semibold,
    fontSize: 9.5,
    lineHeight: 13,
  },
  cartBadge: {
    position: 'absolute',
    top: -5,
    right: -9,
    minWidth: 17,
    height: 17,
    borderRadius: 9,
    backgroundColor: colors.green,
    borderWidth: 1.5,
    borderColor: 'rgba(255,252,246,0.95)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  cartBadgeText: {
    fontFamily: fonts.bold,
    fontSize: 8,
    lineHeight: 10,
    color: colors.inverse,
  },
});
