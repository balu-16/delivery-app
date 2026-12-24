import { useEffect, useRef, useState } from 'react';
import { router, usePathname, type Href } from 'expo-router';
import { AppState, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { colors } from '@/constants/theme';
import { agentClient } from '@/src/agent/client';
import { agentStrings } from '@/src/agent/strings';
import {
  runScreenAgent,
  type ScreenContext,
  type ScreenHistoryEntry,
} from '@/src/agent/screen-agent';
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
 * Global voice overlay (screen-agent edition). Mounted in the signed-in
 * shell so "Hey Milo" starts work IN PLACE over any tab — no card box, no
 * spoken conversation. Wake → listen once → the screen-state agent loop
 * (src/agent/screen-agent) looks at the live screen and performs the task
 * visibly (dot cursor, highlight, typing, side glow via
 * AgentActionOverlay). Questions the agent must ask (size, quantity) are
 * shown in the narration pill, then the controller returns to listening
 * and the spoken answer continues the same loop with its history.
 * No TTS anywhere: nothing in this component speaks.
 *
 * Gates mirror the old global-wake: signed in + agent enabled + consent
 * accepted at the current disclosure version + mic granted + supported.
 * AppState resume re-runs the gates. On the /agent path this overlay
 * stops and yields the recognizer to that screen's own controller.
 */
export function VoiceOverlay() {
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  // Route-stamp source for the agent registry: mirrors the same pathname
  // tracking above (no second router source). Set during render — like
  // pathnameRef — so it lands before any screen's registration effects
  // run in the commit, letting re-registrations on a route switch stamp
  // the new route instead of the previous one.
  setAgentRoute(pathname);
  const userId = useCustomer(state => state.profile?.userId);
  const localeStored = useCustomer(state => state.profile?.locale);
  const locale: AgentLocale = localeStored === 'hi' || localeStored === 'te' ? localeStored : 'en';
  const t = agentStrings(locale);

  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [gateNote, setGateNote] = useState<'permission' | 'consent' | 'unsupported' | null>(null);
  const [interim, setInterim] = useState('');
  const [notice, setNotice] = useState('');
  const agentRunning = useAgentUiStore(state => state.running);

  const controllerRef = useRef<VoiceConversationController | null>(null);
  const portsRef = useRef<NativeVoicePorts | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const runGenerationRef = useRef(0);
  const screenBusyRef = useRef(false);
  const screenContextRef = useRef<ScreenContext | null>(null);
  const pendingUtteranceRef = useRef('');
  const controllerLangRef = useRef<string | null>(null);
  const localeRef = useRef(locale);
  const stringsRef = useRef(t);
  useEffect(() => {
    localeRef.current = locale;
    stringsRef.current = t;
  });

  // Plain-language outcome pill auto-dismisses.
  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  const onAgentPath = pathname === '/agent' || pathname.startsWith('/agent/');

  const startOrContinueScreenTask = (text: string) => {
    if (screenBusyRef.current) {
      // Speech while a task runs (e.g. the user paused mid-sentence and
      // kept talking): queue it into the continuation instead of dropping.
      pendingUtteranceRef.current = pendingUtteranceRef.current
        ? `${pendingUtteranceRef.current} ${text}`
        : text;
      return;
    }
    screenBusyRef.current = true;
    const myGeneration = ++runGenerationRef.current;
    pendingUtteranceRef.current = '';
    // Settle the voice controller after a loop: if backgrounding stopped
    // it meanwhile (no longer active), restart standby explicitly —
    // interrupt()/handleAgentTurnComplete() no-op on a stopped controller.
    const settleController = (mode: 'complete' | 'interrupt') => {
      const controller = controllerRef.current;
      if (!controller) return;
      if (!controller.active) { controller.startStandby(); return; }
      if (mode === 'complete') controller.handleAgentTurnComplete();
      else controller.interrupt();
    };
    void (async () => {
      // Continue a recent asked/paused task with this utterance; stale
      // context (>2 min) is discarded. Failed-task context is one-shot
      // and yields to a fresh command (leading command verb) — one
      // failure must never poison every later request.
      const prior = screenContextRef.current;
      const fresh = Boolean(prior && prior.at && Date.now() - prior.at <= 120000);
      const looksFreshCommand = /^(add|buy|order|show|track|open|raise|place|check|get|remove|change|set)\b/i.test(text.trim());
      const usePrior = fresh && !(prior!.fromFailed && looksFreshCommand);
      const priorFromFailed = usePrior && Boolean(prior!.fromFailed);
      let task = usePrior ? `${prior!.task} — user answered: ${text}` : text;
      let initialHistory: ScreenHistoryEntry[] = usePrior ? prior!.history : [];
      screenContextRef.current = null;
      let abort = new AbortController();
      abortRef.current = abort;
      try {
        for (;;) {
          const result = await runScreenAgent({
            task,
            locale: localeRef.current,
            getRoute: () => pathnameRef.current,
            captureImage: () => captureScreenJpegBase64(),
            signal: abort.signal,
            initialHistory,
            stepApi: async (req) => {
              const decision = await agentClient.screenStep({
                task: req.task,
                locale: req.locale as AgentLocale,
                snapshot: req.snapshot,
                history: req.history,
                imageBase64: req.imageBase64,
              }, req.signal);
              return decision as never;
            },
          });
          // A stale loop (stopped + superseded by a successor task) must
          // never touch context, notice, store, or controller.
          if (myGeneration !== runGenerationRef.current) return;
          if (abort.signal.aborted || result.status === 'cancelled') {
            screenContextRef.current = null;
            pendingUtteranceRef.current = '';
            useAgentUiStore.getState().stop();
            settleController('interrupt');
            return;
          }
          if (result.status === 'asked' || result.status === 'awaiting-user') {
            // Keep the thread: the agent asked (or waits for the user's
            // own tap) — the next utterance is its answer.
            screenContextRef.current = { task, history: result.history, at: Date.now() };
          } else if (result.status === 'failed' && !priorFromFailed) {
            // One-shot rescue chance for a fragmented task ("could you
            // please add" → "Apple to cart"); a second failure clears
            // context permanently instead of poisoning later requests.
            screenContextRef.current = { task, history: result.history, at: Date.now(), fromFailed: true };
          } else {
            screenContextRef.current = null;
          }
          if (result.say) setNotice(result.say);
          settleController(result.status === 'done' || result.status === 'asked' ? 'complete' : 'interrupt');
          const pending = pendingUtteranceRef.current;
          pendingUtteranceRef.current = '';
          if (!pending) return;
          task = `${task} — user then said: ${pending}`;
          initialHistory = result.history;
          abort = new AbortController();
          abortRef.current = abort;
        }
      } catch {
        if (myGeneration !== runGenerationRef.current) return;
        if (!abort.signal.aborted) {
          screenContextRef.current = null;
          setNotice(stringsRef.current.error);
          settleController('interrupt');
        }
      } finally {
        if (myGeneration === runGenerationRef.current) {
          screenBusyRef.current = false;
          if (abortRef.current === abort) abortRef.current = null;
        }
      }
    })();
  };
  const startOrContinueRef = useRef(startOrContinueScreenTask);
  useEffect(() => { startOrContinueRef.current = startOrContinueScreenTask; });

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
      onSend: text => { startOrContinueRef.current(text); },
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
    runGenerationRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    screenBusyRef.current = false;
    screenContextRef.current = null;
    useAgentUiStore.getState().stop();
    setNotice('');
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
      // Yield: abort any in-flight screen task — the chat screen owns the
      // recognizer/store from here (its own stop surfaces apply).
      runGenerationRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      screenBusyRef.current = false;
      screenContextRef.current = null;
      useAgentUiStore.getState().stop();
      controllerRef.current?.stop();
      return undefined;
    }
    if (!userId) return undefined;
    // Returning from /agent (which registers its own cow-tap interrupt and
    // clears it on unmount) must restore this overlay's handler —
    // otherwise interrupt stays null and the cow navigates
    // mid-conversation instead of interrupting.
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
        if (!voiceSupported()) { setGateNote('unsupported'); scheduleRetry(); return; }
        const [config, consent] = await Promise.all([
          agentClient.config(localeRef.current).catch(() => null),
          agentClient.consentStatus().catch(() => null),
        ]);
        if (cancelled) return;
        if (!config?.enabled || !consent?.accepted || consent.version !== config.disclosureVersion) { setGateNote('consent'); scheduleRetry(); return; }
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
        if (screenBusyRef.current) return;
        if (controller?.active && controller.state !== 'standby' && controller.state !== 'error') return;
        if (controller?.active) controller.stop();
        void attempt();
      } else if (next === 'background' || next === 'inactive') {
        runGenerationRef.current += 1;
        abortRef.current?.abort();
        abortRef.current = null;
        screenBusyRef.current = false;
        screenContextRef.current = null;
        useAgentUiStore.getState().stop();
        controllerRef.current?.stop();
      }
    });
    return () => {
      cancelled = true;
      if (retry) clearTimeout(retry);
      subscription.remove();
    };
    // getController/startOrContinue are ref-backed; gates re-run on route/user change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onAgentPath, userId]);

  // Unmount: abort any screen task, stop recognizer listeners.
  useEffect(() => () => {
    runGenerationRef.current += 1;
    abortRef.current?.abort();
    useAgentUiStore.getState().stop();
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
    if (!controller) return;
    // A screen task is running: stop it (plan abort + loop abort).
    if (screenBusyRef.current) {
      runGenerationRef.current += 1;
      abortRef.current?.abort();
      useAgentUiStore.getState().stop();
      screenBusyRef.current = false;
      controller.interrupt();
      return;
    }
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
  const cowTapRef = useRef(pressOrb);
  useEffect(() => { cowTapRef.current = pressOrb; });
  const cowTapHandlerRef = useRef<(() => void) | null>(null);
  const cowWakeHandlerRef = useRef<(() => void) | null>(null);

  if (onAgentPath) return null;
  const conversationActive = voiceState !== 'idle' && voiceState !== 'standby';
  const showInterimPill = conversationActive && !agentRunning && !screenBusyRef.current && !notice;
  return (
    <View pointerEvents="box-none" style={styles.root}>
      {/* No floating orb over tab screens — live state is the ring around
          the centre cow in the TabBar. Wake is by voice ("Hey Milo"). */}
      {notice ? (
        <View pointerEvents="none" style={styles.notice}>
          <AppText style={styles.noticeText}>{notice}</AppText>
        </View>
      ) : null}
      {showInterimPill ? (
        <View pointerEvents="none" style={styles.notice}>
          <AppText style={styles.noticeText} numberOfLines={2}>{interim.trim() || 'Listening…'}</AppText>
        </View>
      ) : null}
      {!conversationActive && !notice && gateNote ? (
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
