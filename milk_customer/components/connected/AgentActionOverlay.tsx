import { useEffect, useRef, useState } from 'react';
import { Animated, Modal, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { usePathname, router, type Href } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCustomer } from '@/src/store/customer';
import { setAgentBack, setAgentNavigator, useAgentUiStore } from '@/store/agentUiStore';
import { agentStrings } from '@/src/agent/strings';
import { colors, shadows } from '@/constants/theme';

/**
 * Visible agent layer: a virtual cursor + spotlight ring that show the
 * user exactly where Milo is acting, plain-language narration, and a
 * "Milo is working — double-tap anywhere to stop" pill with a Stop
 * button. A single tap does nothing (users tap the screen naturally);
 * a double tap anywhere stops the run, mirroring Skydive's override.
 * No metrics or debug text is ever rendered here.
 */
/** Horizon-lights layers: widest faintest halo → narrow bright core. */
const HORIZON_LAYERS = [
  { width: 34, opacity: 0.1 },
  { width: 22, opacity: 0.16 },
  { width: 12, opacity: 0.26 },
  { width: 6, opacity: 0.45 },
];

export function AgentActionOverlay() {
  const insets = useSafeAreaInsets();
  const localeStored = useCustomer((state) => state.profile?.locale);
  const locale = localeStored === 'hi' || localeStored === 'te' ? localeStored : 'en';
  const t = agentStrings(locale);
  const running = useAgentUiStore((state) => state.running);
  const narration = useAgentUiStore((state) => state.narration);
  const cursor = useAgentUiStore((state) => state.cursor);
  const highlight = useAgentUiStore((state) => state.highlight);
  const stop = useAgentUiStore((state) => state.stop);
  const concealed = useAgentUiStore((state) => state.concealed);
  const lastTapAt = useRef(0);
  const [cursorAnim] = useState(() => new Animated.ValueXY({ x: -100, y: -100 }));
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const [glowOpacity] = useState(() => new Animated.Value(0.35));
  const wasRunning = useRef(false);
  useEffect(() => {
    // A new run must not inherit the previous run's tap timing: a single
    // tap right after a prior double-tap stop must not stop the new run.
    if (running && !wasRunning.current) lastTapAt.current = 0;
    wasRunning.current = running;
  }, [running]);
  const pathname = usePathname();
  useEffect(() => {
    setAgentNavigator((route) => { router.push(route as Href); });
    // The agent's `back` action: pop one screen; false when nothing to pop
    // (the loop then reports it plainly instead of leaving the app).
    setAgentBack(() => {
      if (typeof router.canGoBack === 'function' && router.canGoBack()) { router.back(); return true; }
      return false;
    });
  }, []);
  // Chat stays fully usable while a flow runs in the background: the
  // double-tap catcher is disabled on the chat screen (Stop button and
  // cow tap still work there). Elsewhere the catcher stops above the
  // tab bar so tabs remain reachable to return to chat.
  const onChatPath = pathname === '/agent' || pathname.startsWith('/agent/');

  useEffect(() => {
    if (!running) return undefined;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(glowOpacity, { toValue: 0.95, duration: 700, useNativeDriver: false }),
        Animated.timing(glowOpacity, { toValue: 0.35, duration: 700, useNativeDriver: false }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [running, glowOpacity]);

  useEffect(() => {
    if (!cursor) return;
    Animated.spring(cursorAnim, {
      toValue: { x: cursor.x - 11, y: cursor.y - 11 },
      useNativeDriver: false,
      speed: 18,
      bounciness: 4,
    }).start();
  }, [cursor, cursorAnim]);

  const handleTap = () => {
    const now = Date.now();
    if (now - lastTapAt.current < 350) {
      stop();
      return;
    }
    lastTapAt.current = now;
  };

  return (
    <Modal visible={running} transparent animationType="none" statusBarTranslucent onRequestClose={stop}>
    {running ? (
    <View style={[StyleSheet.absoluteFill, concealed ? { opacity: 0 } : null]} pointerEvents="box-none">
      <Pressable
        testID="agent-action-catcher"
        accessibilityRole="button"
        accessibilityLabel={t.agentWorking}
        pointerEvents={onChatPath ? 'none' : 'auto'}
        style={[styles.catcher, { bottom: onChatPath ? 0 : 92 + insets.bottom }]}
        onPress={handleTap}
      />
      <Animated.View
        testID="agent-action-edge-glow"
        pointerEvents="none"
        style={[styles.edgeGlowWrap, { opacity: glowOpacity }]}
      >
        {HORIZON_LAYERS.map((layer) => (
          <View key={layer.width} pointerEvents="none" style={StyleSheet.absoluteFill}>
            <View style={[styles.edgeStripH, { top: 0, height: layer.width, opacity: layer.opacity }]} testID={`agent-action-edge-top-${layer.width}`} />
            <View style={[styles.edgeStripH, { bottom: 0, height: layer.width, opacity: layer.opacity }]} testID={`agent-action-edge-bottom-${layer.width}`} />
            <View style={[styles.edgeStripV, { left: 0, width: layer.width, top: layer.width, bottom: layer.width, opacity: layer.opacity }]} testID={`agent-action-edge-left-${layer.width}`} />
            <View style={[styles.edgeStripV, { right: 0, width: layer.width, top: layer.width, bottom: layer.width, opacity: layer.opacity }]} testID={`agent-action-edge-right-${layer.width}`} />
          </View>
        ))}
      </Animated.View>
      {highlight ? (
        <View
          pointerEvents="none"
          style={[
            styles.highlight,
            {
              left: Math.max(0, highlight.rect.x - 4),
              top: Math.max(0, highlight.rect.y - 4),
              width: highlight.rect.width + 8,
              height: highlight.rect.height + 8,
            },
          ]}
        />
      ) : null}
      {cursor ? (
        <Animated.View pointerEvents="none" style={[styles.cursor, cursorAnim.getLayout()]}>
          <View style={styles.cursorCore} />
        </Animated.View>
      ) : null}
      {cursor == null ? <View testID="agent-action-dot-start" pointerEvents="none" style={[styles.cursor, { left: windowWidth / 2 - 7, top: Math.max(90, windowHeight - 190) }]} /> : null}
      <View style={[styles.pill, { top: insets.top + 8 }]} pointerEvents="box-none">
        <View style={styles.pillTextWrap}>
          <Text style={styles.narration} numberOfLines={2}>{narration || t.agentWorking}</Text>
          <Text style={styles.working}>{t.agentWorking}</Text>
        </View>
        <Pressable
          testID="agent-action-stop"
          accessibilityRole="button"
          accessibilityLabel={t.agentStop}
          style={styles.stopButton}
          onPress={stop}
        >
          <Text style={styles.stopText}>{t.agentStop}</Text>
        </Pressable>
      </View>
    </View>
    ) : null}
    </Modal>
  );
}

const styles = StyleSheet.create({
  catcher: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  edgeGlowWrap: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  // Horizon-lights style: layered soft light bars hugging all four display
  // edges (widest = faintest) instead of a hard screen outline. Square
  // corners (no borderRadius/insets): top/bottom strips own the corners and
  // the side strips run between them, so the glow surrounds the whole
  // screen with no gaps at any window size. Anchored at 0 on purpose —
  // safe-area insets must not pull the border inwards (the Modal is
  // statusBarTranslucent on an edge-to-edge app).
  edgeStripV: {
    position: 'absolute',
    backgroundColor: colors.green,
  },
  edgeStripH: {
    position: 'absolute',
    left: 0,
    right: 0,
    backgroundColor: colors.green,
  },
  highlight: {
    position: 'absolute',
    borderWidth: 3,
    borderColor: colors.green,
    borderRadius: 14,
    backgroundColor: 'rgba(76, 124, 52, 0.08)',
  },
  cursor: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cursorCore: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: colors.green,
    borderWidth: 2,
    borderColor: colors.surfaceRaised,
  },
  pill: {
    position: 'absolute',
    left: 16,
    right: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.surfaceRaised,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
    ...shadows.card,
  },
  pillTextWrap: { flex: 1, gap: 2 },
  narration: { fontSize: 13.5, lineHeight: 18, color: colors.text, fontWeight: '600' },
  working: { fontSize: 11.5, lineHeight: 15, color: colors.muted },
  stopButton: {
    backgroundColor: colors.danger,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  stopText: { color: colors.inverse, fontSize: 13, fontWeight: '700' },
});
