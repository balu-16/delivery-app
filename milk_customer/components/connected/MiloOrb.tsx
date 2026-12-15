import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { orbVisualFor, type VoiceState } from '@/src/agent/voice';

interface MiloOrbProps {
  state: VoiceState;
  label?: string;
  accessibilityLabel: string;
  onPress?: () => void;
}

/**
 * Milo's presence: a tiny warm dot resting at the bottom-center
 * (fingerprint) spot while idle/in standby. On wake it rises and
 * expands into a glowing orb with a dot orbiting it; pulse rings
 * breathe while listening and ripple while speaking. Per-state
 * motion comes from `orbVisualFor`; error stays risen but still
 * and dimmed. Reduced-motion users get a static orb (no loops).
 */
export function MiloOrb({ state, label, accessibilityLabel, onPress }: MiloOrbProps) {
  const insets = useSafeAreaInsets();
  const [rise] = useState(() => new Animated.Value(0));
  const [orbit] = useState(() => new Animated.Value(0));
  const [pulse] = useState(() => new Animated.Value(0));
  const [core] = useState(() => new Animated.Value(1));
  const [reduceMotion, setReduceMotion] = useState(false);
  const visual = orbVisualFor(state);
  const showLabel = state !== 'idle';

  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(enabled => {
      if (mounted) setReduceMotion(enabled);
    }).catch(() => undefined);
    const subscription = AccessibilityInfo.addEventListener?.('reduceMotionChanged', setReduceMotion);
    return () => {
      mounted = false;
      subscription?.remove?.();
    };
  }, []);

  useEffect(() => {
    if (reduceMotion) {
      rise.setValue(visual.risen ? 1 : 0);
      return undefined;
    }
    const animation = Animated.spring(rise, { toValue: visual.risen ? 1 : 0, friction: 6, tension: 70, useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [visual.risen, reduceMotion, rise]);

  useEffect(() => {
    orbit.setValue(0);
    if (reduceMotion || visual.orbitDurationMs === null) return undefined;
    const loop = Animated.loop(
      Animated.timing(orbit, { toValue: 1, duration: visual.orbitDurationMs, easing: Easing.linear, useNativeDriver: true }),
    );
    loop.start();
    return () => { loop.stop(); orbit.setValue(0); };
  }, [state, reduceMotion, visual.orbitDurationMs, orbit]);

  useEffect(() => {
    pulse.setValue(0);
    if (reduceMotion || visual.pulseDurationMs === null) return undefined;
    const loop = Animated.loop(
      Animated.timing(pulse, { toValue: 1, duration: visual.pulseDurationMs, easing: Easing.out(Easing.quad), useNativeDriver: true }),
    );
    loop.start();
    return () => { loop.stop(); pulse.setValue(0); };
  }, [state, reduceMotion, visual.pulseDurationMs, pulse]);

  useEffect(() => {
    if (reduceMotion || visual.breatheDurationMs === null) {
      core.setValue(1);
      return undefined;
    }
    const duration = visual.breatheDurationMs;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(core, { toValue: visual.breatheScale, duration, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        Animated.timing(core, { toValue: 1, duration, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => { loop.stop(); core.setValue(1); };
  }, [state, reduceMotion, visual.breatheDurationMs, visual.breatheScale, core]);

  const size = rise.interpolate({ inputRange: [0, 1], outputRange: [14, 64] });
  const translateY = rise.interpolate({ inputRange: [0, 1], outputRange: [30, 0] });
  const opacity = rise.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] });
  const rotate = orbit.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const ringScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.75] });
  const ringOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0] });

  return (
    <View pointerEvents="box-none" style={[styles.wrap, { bottom: Math.max(insets.bottom, 10) + 8 }]}>
      {!!label && showLabel ? <Text numberOfLines={1} style={styles.label}>{label}</Text> : null}
      <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled: !onPress, busy: state === 'thinking' || state === 'speaking' }} onPress={onPress} style={styles.target}>
        <Animated.View style={[styles.orbSizing, { width: size, height: size, opacity, transform: [{ translateY }] }]}>
          {visual.pulseDurationMs !== null && !reduceMotion ? (
            <Animated.View style={[styles.pulseRing, { transform: [{ scale: ringScale }], opacity: ringOpacity }]} />
          ) : null}
          {visual.orbitDurationMs !== null ? (
            <Animated.View style={[styles.orbitRing, { transform: [{ rotate }] }]}>
              <View style={styles.orbitDot} />
            </Animated.View>
          ) : null}
          <Animated.View style={[styles.coreWrap, { opacity: visual.dimmed && visual.risen ? 0.5 : 1, transform: [{ scale: core }] }]}>
            <LinearGradient
              colors={['#F9B26B', '#EE7B52', '#E45A4F']}
              start={{ x: 0.15, y: 0 }}
              end={{ x: 0.9, y: 1 }}
              style={styles.gradient}
            >
              <View style={styles.innerGlow} />
            </LinearGradient>
          </Animated.View>
        </Animated.View>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: 40 },
  label: {
    marginBottom: 8, maxWidth: '86%', paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999,
    backgroundColor: 'rgba(62,36,24,0.82)', color: '#FFF3E4', fontSize: 12.5, overflow: 'hidden', textAlign: 'center',
  },
  target: { width: 84, height: 84, alignItems: 'center', justifyContent: 'center' },
  orbSizing: { alignItems: 'center', justifyContent: 'center' },
  coreWrap: { width: '100%', height: '100%', borderRadius: 999, shadowColor: '#E8764B', shadowOpacity: 0.45, shadowRadius: 14, shadowOffset: { width: 0, height: 4 }, elevation: 6 },
  gradient: { flex: 1, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  innerGlow: { width: '42%', height: '42%', borderRadius: 999, backgroundColor: 'rgba(255,244,230,0.85)' },
  orbitRing: { position: 'absolute', inset: -11, borderRadius: 999, borderWidth: 1.2, borderColor: 'rgba(238,123,82,0.35)' },
  orbitDot: { position: 'absolute', top: -4.5, left: '50%', marginLeft: -4.5, width: 9, height: 9, borderRadius: 999, backgroundColor: '#F28C5A', shadowColor: '#E8764B', shadowOpacity: 0.8, shadowRadius: 6 },
  pulseRing: { position: 'absolute', inset: 0, borderRadius: 999, borderWidth: 2, borderColor: '#F2A172' },
});
