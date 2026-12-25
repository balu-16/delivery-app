import { Ionicons } from '@expo/vector-icons';
import type { ReactNode, ReactElement } from 'react';
import { useEffect, useRef, type ComponentRef } from 'react';
import {
  Modal,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import { colors, shadows } from '@/constants/theme';
import { useMotionEnabled } from '@/hooks/useMotionEnabled';
import { selectionFeedback } from '@/utils/haptics';
import { AgentOverlayLayer, measureNode, useAgentTarget } from '@/store/agentUiStore';

/** Everything inside an open sheet is overlay content for the agent. */
const agentLayer = (children: ReactNode) => <AgentOverlayLayer>{children}</AgentOverlayLayer>;

export function BottomSheet({
  visible,
  onClose,
  title,
  subtitle,
  children,
  scroll = true,
  maxHeight = '86%',
  keyboardAware = false,
  refreshControl,
  agentCloseId,
}: {
  visible: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  children: ReactNode;
  scroll?: boolean;
  maxHeight?: `${number}%`;
  keyboardAware?: boolean;
  refreshControl?: ReactElement;
  /** Screen-agent target id for the header close control (Phase 2:
   *  Catalog's quick-view sheet passes 'sheet.close'). Only registered
   *  while the sheet is visible. */
  agentCloseId?: string;
}) {
  const enabled = useMotionEnabled();
  const insets = useSafeAreaInsets();
  const translateY = useSharedValue(520);
  const backdrop = useSharedValue(0);

  useEffect(() => {
    if (visible) {
      translateY.set(enabled ? withSpring(0, { damping: 22, stiffness: 220, mass: 0.8 }) : 0);
      backdrop.set(withTiming(1, { duration: 220 }));
    } else {
      translateY.set(520);
      backdrop.set(0);
    }
  }, [backdrop, enabled, translateY, visible]);

  const close = () => {
    selectionFeedback();
    translateY.set(withTiming(560, { duration: 220 }, () => {}));
    backdrop.set(withTiming(0, { duration: 200 }));
    setTimeout(onClose, 120);
  };

  const closeRef = useRef<ComponentRef<typeof Pressable>>(null);
  useAgentTarget(visible && agentCloseId ? agentCloseId : '', { measure: () => measureNode(closeRef.current), activate: close, meta: { label: 'Close sheet button', kind: 'button' }, overlay: true });

  const pan = Gesture.Pan()
    .activeOffsetY(8)
    .onUpdate((event) => {
      if (event.translationY > 0) translateY.set(event.translationY);
    })
    .onEnd((event) => {
      if (event.translationY > 110 || event.velocityY > 700) {
        translateY.set(withTiming(560, { duration: 220 }));
        backdrop.set(withTiming(0, { duration: 160 }));
        setTimeout(onClose, 100);
      } else {
        translateY.set(withSpring(0, { damping: 22, stiffness: 220 }));
      }
    });

  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));
  const backdropStyle = useAnimatedStyle(() => ({ opacity: backdrop.value * 0.42 }));

  const handle = <View style={styles.handleWrap}><View style={styles.handle} /></View>;
  const sheet = (
    <Animated.View style={[styles.sheet, { maxHeight, paddingBottom: Math.max(insets.bottom, 18), flexShrink: keyboardAware ? 1 : 0 }, sheetStyle]}>
      {keyboardAware ? <GestureDetector gesture={pan}>{handle}</GestureDetector> : handle}
      {title ? (
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <AppText style={styles.title}>{title}</AppText>
            {subtitle ? <AppText style={styles.subtitle}>{subtitle}</AppText> : null}
          </View>
          <Pressable ref={closeRef} onPress={close} hitSlop={10} style={styles.close} accessibilityLabel="Close sheet">
            <Ionicons name="close" size={18} color={colors.textSecondary} />
          </Pressable>
        </View>
      ) : null}
      {scroll ? (
        <ScrollView
          style={{ flexShrink: 1 }}
          showsVerticalScrollIndicator={false}
          bounces={false}
          keyboardShouldPersistTaps="handled"
          refreshControl={refreshControl}
          contentContainerStyle={{ paddingBottom: 6, flexGrow: 1 }}
        >{agentLayer(children)}</ScrollView>
      ) : <View>{agentLayer(children)}</View>}
    </Animated.View>
  );

  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent
      animationType="none"
      onRequestClose={close}
    >
      <View style={styles.modal}>
        <Animated.View style={[styles.backdrop, backdropStyle]}>
          {/* agent-exempt: backdrop duplicates the registered agentCloseId close target */}
          <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel="Close" />
        </Animated.View>
        {keyboardAware ? (
          <KeyboardAvoidingView pointerEvents="box-none" behavior="padding" style={styles.keyboardLayer}>{sheet}</KeyboardAvoidingView>
        ) : <GestureDetector gesture={pan}>{sheet}</GestureDetector>}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modal: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  keyboardLayer: { flex: 1, justifyContent: 'flex-end' },
  backdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: '#2B2118',
  },
  sheet: {
    backgroundColor: colors.surfaceRaised,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 20,
    ...shadows.tab,
  },
  handleWrap: {
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 4,
  },
  handle: {
    width: 42,
    height: 4.5,
    borderRadius: 3,
    backgroundColor: colors.lineStrong,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingTop: 8,
    paddingBottom: 16,
  },
  title: {
    fontFamily: 'Poppins_600SemiBold',
    fontSize: 19,
    lineHeight: 26,
    color: colors.text,
  },
  subtitle: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 12,
    lineHeight: 18,
    color: colors.muted,
    marginTop: 2,
    paddingRight: 14,
  },
  close: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
