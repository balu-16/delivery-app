import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { router, usePathname, type Href } from 'expo-router';
import { AppState, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { colors } from '@/constants/theme';
import { agentClient } from '@/src/agent/client';
import { agentStrings } from '@/src/agent/strings';
import { configureMiloRun, subscribeMiloRunSettled, useMiloRun } from '@/src/agent/run-manager';
import { captureScreenJpegBase64 } from '@/src/agent/screen-capture';
import type { AgentLocale } from '@/src/agent/types';
import {
  createNativeVoicePorts,
  voiceAccessGranted,
  voiceSupported,
  type NativeVoicePorts,
} from '@/src/agent/voice-native';
import { VoiceConversationController, type VoiceState } from '@/src/agent/voice';
import { useCustomer } from '@/src/store/customer';
import { useVoiceSessionStore } from '@/store/voiceSessionStore';
import { setAgentRoute, useAgentUiStore } from '@/store/agentUiStore';
import { requestVoiceAccess } from '@/src/agent/voice-native';

/**
 * Global voice overlay + screen-agent run host. Mounted in the signed-in
 * shell so "Hey Milo" starts work IN PLACE over any screen. It configures
 * the shared run manager (src/agent/run-manager) — voice, the typed
 * "Type to Milo" sheet and chat "Do it on screen" cards all start the SAME
 * visible loop through it. Questions the agent asks are shown in the pill
 * and can be answered by voice or by typing ("Type answer").
 * No TTS anywhere: nothing in this component speaks.
 *
 * Voice gates: signed in + agent enabled + consent at the current
 * disclosure version + mic granted + supported. Typed entry needs only the
 * first three (published as run-manager `available`). On the /agent path
 * this overlay yields the RECOGNIZER to the chat screen, but a running
 * screen task keeps running.
 */
export function VoiceOverlay() {
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  useLayoutEffect(() => { pathnameRef.current = pathname; }, [pathname]);
  // Route-stamp source for the agent registry: set during render so it
  // lands before any screen's registration effects run in the commit.
  setAgentRoute(pathname);
  const userId = useCustomer(state => state.profile?.userId);
  const localeStored = useCustomer(state => state.profile?.locale);
  const locale: AgentLocale = localeStored === 'hi' || localeStored === 'te' ? localeStored : 'en';
  const t = agentStrings(locale);

  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [gateNote, setGateNote] = useState<'permission' | 'consent' | 'unsupported' | null>(null);
  const [interim, setInterim] = useState('');
  const agentRunning = useAgentUiStore(state => state.running);
  const phase = useMiloRun(state => state.phase);
  const notice = useMiloRun(state => state.notice);
  const clearNotice = useMiloRun(state => state.clearNotice);
  const openEntry = useMiloRun(state => state.openEntry);

  const controllerRef = useRef<VoiceConversationController | null>(null);
  const cowTapRef = useRef<() => void>(() => undefined);
  const cowTapHandlerRef = useRef<(() => void) | null>(null);
  const cowWakeHandlerRef = useRef<(() => void) | null>(null);
  const portsRef = useRef<NativeVoicePorts | null>(null);
  const controllerLangRef = useRef<string | null>(null);
  const localeRef = useRef(locale);
  const imageModeRef = useRef<'off' | 'primary_only'>('off');
  useEffect(() => {
    localeRef.current = locale;
  });

  // Run host: the run manager calls back into the live route, locale,
  // screen-step API and (only when the server allows images) capture.
  useEffect(() => {
    configureMiloRun({
      getRoute: () => pathnameRef.current,
      getLocale: () => localeRef.current,
      captureImage: () => (imageModeRef.current === 'off' ? Promise.resolve(null) : captureScreenJpegBase64()),
      stepApi: (req) => agentClient.screenStep({
        task: req.task,
        locale: req.locale as AgentLocale,
        snapshot: req.snapshot,
        history: req.history,
        runId: req.runId,
        stepIndex: req.stepIndex,
        ...(req.imageBase64 ? { imageBase64: req.imageBase64 } : {}),
      }, req.signal),
    });
    return () => configureMiloRun(null);
  }, []);

  // Settle the voice controller after a run: if backgrounding stopped it
  // meanwhile (no longer active), restart standby explicitly.
  useEffect(() => subscribeMiloRunSettled((status) => {
    const controller = controllerRef.current;
    if (!controller) return;
    if (!controller.active) { controller.startStandby(); return; }
    if (status === 'done' || status === 'asked') controller.handleAgentTurnComplete();
    else controller.interrupt();
  }), []);

  // Plain-language outcome pill auto-dismisses (questions stay longer).
  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => clearNotice(), phase === 'asking' ? 20000 : 6000);
    return () => clearTimeout(timer);
  }, [notice, phase, clearNotice]);

  const onAgentPath = pathname === '/agent' || pathname.startsWith('/agent/');

  const getController = (): VoiceConversationController => {
    // Locale is frozen into the controller at creation — recreate
    // (stop+dispose old) when it changes so recognition language and wake
    // vocabulary stay in sync with the profile locale.
    if (controllerRef.current && controllerLangRef.current !== localeRef.current) {
      controllerRef.current.stop();
      try { portsRef.current?.dispose(); } catch { /* already disposed */ }
      portsRef.current = null;
      controllerRef.current = null;
    }
    if (controllerRef.current) return controllerRef.current;
    let controller!: VoiceConversationController;
    const ports = createNativeVoicePorts({
      onResult: (text, isFinal, alternatives) => controller.handleResult(text, isFinal, alternatives),
      onEnd: () => controller.handleRecognizerEnd(),
      onError: code => controller.handleRecognizerError(code),
      onStarted: () => controller.handleRecognizerStarted(),
      onVolumeLevel: value => controller.handleVolumeLevel(value),
    });
    portsRef.current = ports;
    controller = new VoiceConversationController({
      ...ports,
      locale: localeRef.current,
      onSend: text => { useMiloRun.getState().start(text, 'voice'); },
      onState: (state, interimText) => {
        setVoiceState(state);
        setInterim(interimText);
        // Mirror into the shared store so the TabBar cow ring tracks this
        // session on every tab screen.
        useVoiceSessionStore.getState().setVoiceState(state, interimText, controller.active);
      },
    });
    // Register the cow-tap (interrupt/stop) handler for this owner.
    const cowTapHandler = () => cowTapRef.current?.();
    cowTapHandlerRef.current = cowTapHandler;
    useVoiceSessionStore.getState().setInterrupt(cowTapHandler);
    // Cow long-press (3s) = wake word: start a conversation exactly like
    // "Hey Milo" (standby→wake; dead/error session revives first).
    const cowWakeHandler = () => {
      const c = controllerRef.current;
      if (!c) return;
      if (c.state === 'standby') { c.wake(); return; }
      if (!c.active || c.state === 'idle' || c.state === 'error') {
        c.stop();
        c.startStandby();
        c.wake();
      }
      // listening/thinking/speaking/waking: already in conversation.
    };
    cowWakeHandlerRef.current = cowWakeHandler;
    useVoiceSessionStore.getState().setWake(cowWakeHandler);
    controllerRef.current = controller;
    controllerLangRef.current = localeRef.current;
    return controller;
  };

  const handleGateNote = async () => {
    if (gateNote === 'permission') {
      if (await requestVoiceAccess().catch(() => false)) {
        setGateNote(null);
        const controller = getController();
        if (!controller.active) controller.startStandby();
      }
      return;
    }
    // consent needs the chat consent flow; unsupported is explained there too.
    router.push('/agent' as Href);
  };

  const endConversation = () => {
    useMiloRun.getState().stop();
    useMiloRun.getState().clearNotice();
    setInterim('');
    setGateNote(null);
    const controller = controllerRef.current;
    if (controller) {
      controller.stop();
      controller.startStandby();
    }
  };

  // Gates + standby lifecycle (mount, resume from background, /agent yield).
  useEffect(() => {
    if (onAgentPath) {
      // Yield the recognizer to the chat screen's own controller. A running
      // screen task is NOT aborted (chat cards start tasks from here).
      controllerRef.current?.stop();
      return undefined;
    }
    if (!userId) return undefined;
    // Returning from /agent (which registers its own cow-tap interrupt and
    // clears it on unmount) must restore this overlay's handlers.
    if (cowTapHandlerRef.current)
      useVoiceSessionStore.getState().setInterrupt(cowTapHandlerRef.current);
    if (cowWakeHandlerRef.current)
      useVoiceSessionStore.getState().setWake(cowWakeHandlerRef.current);
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const scheduleRetry = () => {
      if (retry) clearTimeout(retry);
      retry = setTimeout(() => { void attempt(); }, 10000);
    };
    const attempt = async () => {
      try {
        const [config, consent] = await Promise.all([
          agentClient.config(localeRef.current).catch(() => null),
          agentClient.consentStatus().catch(() => null),
        ]);
        if (cancelled) return;
        const allowed = Boolean(config?.enabled && consent?.accepted && consent.version === config.disclosureVersion);
        useMiloRun.getState().setAvailable(allowed);
        imageModeRef.current = config?.screenImageMode === 'primary_only' ? 'primary_only' : 'off';
        if (!voiceSupported()) { setGateNote('unsupported'); scheduleRetry(); return; }
        if (!allowed) { setGateNote('consent'); scheduleRetry(); return; }
        if (!(await voiceAccessGranted().catch(() => false))) { setGateNote('permission'); scheduleRetry(); return; }
        if (cancelled) return;
        const controller = getController();
        if (!controller.active) controller.startStandby();
        setGateNote(null);
      } catch {
        if (!cancelled) { setGateNote('consent'); scheduleRetry(); }
      }
    };
    void attempt();
    const subscription = AppState.addEventListener('change', next => {
      if (cancelled) return;
      if (next === 'active') {
        // Never kill an in-progress screen task on a spurious or
        // return-from-dialog 'active' event. Only restart standby when
        // there is no live session (idle/standby/error).
        const controller = controllerRef.current;
        if (useMiloRun.getState().phase === 'running') return;
        if (controller?.active && controller.state !== 'standby' && controller.state !== 'error') return;
        if (controller?.active) controller.stop();
        void attempt();
      } else if (next === 'background') {
        // Leaving the app ends the task. 'inactive' (iOS system dialogs,
        // permission prompts, notification shade) only pauses the mic.
        useMiloRun.getState().stop();
        controllerRef.current?.stop();
      } else if (next === 'inactive') {
        controllerRef.current?.stop();
      }
    });
    return () => {
      cancelled = true;
      if (retry) clearTimeout(retry);
      subscription.remove();
    };
    // getController is ref-backed; gates re-run on route/user change.
  }, [onAgentPath, userId]);

  // Unmount (sign-out): stop any screen task and recognizer listeners.
  useEffect(() => () => {
    useMiloRun.getState().stop();
    useMiloRun.getState().setAvailable(false);
    controllerRef.current?.stop();
    try { portsRef.current?.dispose(); } catch { /* already disposed */ }
    portsRef.current = null;
    // This owner is gone — drop its cow-tap handler + session mirror.
    useVoiceSessionStore.getState().clearInterrupt(cowTapHandlerRef.current);
    cowTapHandlerRef.current = null;
    useVoiceSessionStore.getState().clearWake(cowWakeHandlerRef.current);
    cowWakeHandlerRef.current = null;
    useVoiceSessionStore.getState().reset();
  }, []);

  const pressOrb = () => {
    const controller = controllerRef.current;
    // A screen task is running: stop it (plan abort + request abort).
    if (useMiloRun.getState().phase === 'running') {
      useMiloRun.getState().stop();
      controller?.interrupt();
      return;
    }
    if (!controller) return;
    // error/idle orb tap restarts standby (was a dead tap, stranding
    // the session until background/resume).
    if (controller.state === 'error' || controller.state === 'idle') {
      controller.stop();
      controller.startStandby();
      return;
    }
    if (controller.state === 'listening') { endConversation(); return; }
    if (controller.state === 'speaking' || controller.state === 'thinking' || controller.state === 'waking') {
      controller.interrupt();
      return;
    }
    if (controller.state === 'standby') controller.wake();
  };
  // Keep the registered cow-tap pointing at the latest pressOrb.
  useEffect(() => { cowTapRef.current = pressOrb; });

  if (onAgentPath) return null;
  const conversationActive = voiceState !== 'idle' && voiceState !== 'standby';
  const running = phase === 'running';
  const showInterimPill = conversationActive && !agentRunning && !running && !notice;
  const asking = phase === 'asking' || phase === 'awaiting-user';
  return (
    <View pointerEvents="box-none" style={styles.root}>
      {/* No floating orb over tab screens — live state is the ring around
          the centre cow in the TabBar. Wake is by voice ("Hey Milo"). */}
      {notice ? (
        // agent-exempt: Milo's own notice pill (opens the typed entry)
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={asking ? `${notice} ${t.typeAnswer}` : notice}
          onPress={() => { if (asking) openEntry(); else clearNotice(); }}
          style={styles.notice}
        >
          <AppText style={styles.noticeText}>{notice}</AppText>
          {asking ? <AppText style={styles.noticeLink}>{t.typeAnswer}</AppText> : null}
        </Pressable>
      ) : null}
      {showInterimPill ? (
        // agent-exempt: Milo's own listening pill (switch to typing)
        <Pressable accessibilityRole="button" accessibilityLabel={t.typeInstead} onPress={() => { controllerRef.current?.stop(); controllerRef.current?.startStandby(); openEntry(); }} style={styles.notice}>
          <AppText style={styles.noticeText} numberOfLines={2}>{interim.trim() || t.voiceListening}</AppText>
          <AppText style={styles.noticeLink}>{t.typeInstead}</AppText>
        </Pressable>
      ) : null}
      {!conversationActive && !notice && gateNote ? (
        // agent-exempt: Milo's own voice-permission/consent prompt
        <Pressable
          pointerEvents="auto"
          accessibilityRole="button"
          onPress={() => { void handleGateNote(); }}
          style={styles.gateNote}
        >
          <AppText style={styles.gateNoteText}>
            {gateNote === 'permission'
              ? t.voicePermissionDenied
              : gateNote === 'unsupported'
                ? t.voiceUnsupported
                : t.voiceGateConsent}
          </AppText>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, zIndex: 50 },
  notice: {
    position: 'absolute',
    bottom: 96,
    alignSelf: 'center',
    maxWidth: '88%',
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  noticeText: { fontSize: 12.5, lineHeight: 17, color: colors.text, textAlign: 'center' },
  noticeLink: { fontSize: 12, lineHeight: 16, color: colors.green, textAlign: 'center', fontWeight: '700' },
  gateNote: {
    position: 'absolute',
    bottom: 96,
    alignSelf: 'center',
    maxWidth: '88%',
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  gateNoteText: { fontSize: 12.5, lineHeight: 17, color: colors.text, textAlign: 'center' },
});
