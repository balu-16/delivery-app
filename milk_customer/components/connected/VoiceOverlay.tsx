import { useEffect, useRef, useState } from 'react';
import { randomUUID } from 'expo-crypto';
import { router, usePathname, type Href } from 'expo-router';
import { AppState, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { AssistantCard } from '@/components/connected/AssistantCard';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { colors, shadows } from '@/constants/theme';
import { agentClient } from '@/src/agent/client';
import { cartChoiceOpen, cartChoiceReference, pendingCartChoiceKey, readPendingCartChoice, type PendingCartChoice } from '@/src/agent/cart-choice';
import { pendingCardActionKey, readPendingCardAction, type PendingCardAction } from '@/src/agent/pending-card-action';
import { agentStrings } from '@/src/agent/strings';
import type { AgentCard, AgentEvent, AgentLocale } from '@/src/agent/types';
import {
  createNativeVoicePorts,
  voiceAccessGranted,
  voiceSupported,
  type NativeVoicePorts,
} from '@/src/agent/voice-native';
import { miloGreetingFor, VoiceConversationController, type VoiceState } from '@/src/agent/voice';
import { agentRunErrorMessage } from '@/src/api/messages';
import { useCustomer } from '@/src/store/customer';
import { useVoiceSessionStore } from '@/store/voiceSessionStore';
import { joinMessageDelta } from '@/src/agent/message-text';
import { requestVoiceAccess } from '@/src/agent/voice-native';

const UUID_RE = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

function extractCard(data: Record<string, unknown>): AgentCard | null {
  if (typeof data.cardId !== 'string' || typeof data.type !== 'string' || !data.payload || typeof data.payload !== 'object' || Array.isArray(data.payload)) return null;
  return { cardId: data.cardId, type: data.type as AgentCard['type'], payload: data.payload as Record<string, unknown> };
}

/**
 * VX5: global speech-to-speech overlay. Mounted in the signed-in shell
 * (AuthGate, tabs tree) so "Hey Milo" starts a spoken conversation IN
 * PLACE over any tab — orb rises at the bottom, no navigation to the
 * chat screen. The /agent screen keeps its own controller + text history;
 * when it becomes the active route this overlay stops and yields the
 * recognizer (single-owner behaviour, no double listening).
 *
 * Gates mirror the old global-wake: signed in + agent enabled + consent
 * accepted at the current disclosure version + mic granted + supported.
 * AppState resume re-runs the gates (the old hook never restarted after
 * backgrounding — the "no green dot on open" bug).
 */
export function VoiceOverlay() {
  const pathname = usePathname();
  const userId = useCustomer(state => state.profile?.userId);
  const profileName = useCustomer(state => state.profile?.name);
  const localeStored = useCustomer(state => state.profile?.locale);
  const locale: AgentLocale = localeStored === 'hi' || localeStored === 'te' ? localeStored : 'en';
  const t = agentStrings(locale);

  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  // VX8-3: gate failure made visible (was a silent retry loop — Home wake
  // simply never started with no way to tell or fix it on-device).
  const [gateNote, setGateNote] = useState<'permission' | 'consent' | 'unsupported' | null>(null);
  const [, setDiagTick] = useState(0);
  const [interim, setInterim] = useState('');
  const [answer, setAnswer] = useState('');
  const [card, setCard] = useState<AgentCard | null>(null);
  const [cardBusy, setCardBusy] = useState(false);

  const controllerRef = useRef<VoiceConversationController | null>(null);
  const portsRef = useRef<NativeVoicePorts | null>(null);
  const threadIdRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const runGenerationRef = useRef(0);
  const busyRef = useRef(false);
  const cardBusyRef = useRef(false);
  const cardRef = useRef<AgentCard | null>(null);
  const controllerLangRef = useRef<string | null>(null);
  const localeRef = useRef(locale);
  const stringsRef = useRef(t);
  const profileNameRef = useRef(profileName);
  // VX8-4: cow-tap handler registered in the voice-session store. The
  // TabBar centre cow calls it while a conversation is active (interrupt
  // while waking/thinking/speaking, stop while listening — the same
  // dispatch pressOrb uses for the chat orb).
  const cowTapRef = useRef<(() => void) | null>(null);
  const cowTapHandlerRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    localeRef.current = locale;
    stringsRef.current = t;
    profileNameRef.current = profileName;
  });

  const onAgentPath = pathname === '/agent' || pathname.startsWith('/agent/');

  const ensureThread = async (): Promise<string> => {
    if (threadIdRef.current) return threadIdRef.current;
    try {
      const current = await agentClient.current();
      threadIdRef.current = current.id;
      return current.id;
    } catch {
      const created = await agentClient.create();
      threadIdRef.current = created.id;
      return created.id;
    }
  };

  const runTurn = async (text: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    const myRun = ++runGenerationRef.current;
    const abort = new AbortController();
    abortRef.current = abort;
    const timer = setTimeout(() => abort.abort(), 45000);
    setAnswer('');
    let failure: string | null = null;
    let choiceCardId: string | null = null;
    try {
      const threadId = await ensureThread();
      const activeCard = cardRef.current;
      const choice = activeCard && cartChoiceOpen(activeCard) ? cartChoiceReference(activeCard) : undefined;
      if (choice && activeCard) {
        // VX6: reference is captured for THIS turn only — clear cardRef so
        // a later unrelated turn cannot reattach the stale choice.
        choiceCardId = activeCard.cardId;
        cardRef.current = null;
      }
      await agentClient.message(threadId, randomUUID(), text, localeRef.current, abort.signal, (event: AgentEvent) => {
        if (event.event === 'run.error') {
          const code = typeof event.data.code === 'string' ? event.data.code : 'AGENT_UNAVAILABLE';
          failure = agentRunErrorMessage(code, 'complete your request');
        } else if (event.event === 'message.delta') {
          const delta = event.data.text;
          if (typeof delta === 'string') {
            setAnswer(prev => joinMessageDelta(prev, delta));
            controllerRef.current?.handleAgentDelta(delta);
          }
        } else if (event.event === 'card') {
          const next = extractCard(event.data);
          if (next) {
            cardRef.current = next;
            setCard(next);
          }
        }
      }, choice);
    } catch {
      if (!failure) failure = stringsRef.current.error;
    } finally {
      clearTimeout(timer);
      if (myRun === runGenerationRef.current) busyRef.current = false;
      if (abortRef.current === abort) abortRef.current = null;
    }
    if (myRun !== runGenerationRef.current) return;
    if (!failure && choiceCardId) {
      setCard(current => (current?.cardId === choiceCardId ? null : current));
    }
    if (failure) controllerRef.current?.say(failure);
    else controllerRef.current?.handleAgentTurnComplete();
  };
  const runTurnRef = useRef(runTurn);
  useEffect(() => { runTurnRef.current = runTurn; });

  const getController = (): VoiceConversationController => {
    // VX7/H9: locale is frozen into the controller at creation — recreate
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
      greeting: () => miloGreetingFor(profileNameRef.current, stringsRef.current.miloGreeting, stringsRef.current.miloGreetingNoName),
      thinkingFillers: () => [stringsRef.current.thinkingFiller1, stringsRef.current.thinkingFiller2, stringsRef.current.thinkingFiller3],
      onSend: text => { void runTurnRef.current(text); },
      onState: (state, interimText) => {
        setVoiceState(state);
        setInterim(interimText);
        // VX8-4: mirror into the shared store so the TabBar cow ring tracks
        // this session on every tab screen.
        useVoiceSessionStore.getState().setVoiceState(state, interimText, controller.active);
      },
    });
    // VX8-4: register the cow-tap (interrupt) handler for this owner.
    const cowTapHandler = () => cowTapRef.current?.();
    cowTapHandlerRef.current = cowTapHandler;
    useVoiceSessionStore.getState().setInterrupt(cowTapHandler);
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
    busyRef.current = false;
    cardRef.current = null;
    setCard(null);
    setAnswer('');
    setInterim('');
    setGateNote(null);
    const controller = controllerRef.current;
    if (controller) {
      controller.stop();
      controller.startStandby();
    }
  };

  // VX8 audit: refresh the standby diagnostics line periodically so RMS
  // evidence stays live on tab screens without opening chat.
  useEffect(() => {
    if (voiceState !== 'standby' && voiceState !== 'idle') return undefined;
    const iv = setInterval(() => setDiagTick((tick) => tick + 1), 3000);
    return () => clearInterval(iv);
  }, [voiceState]);

  // Gates + standby lifecycle (mount, resume from background, /agent yield).
  useEffect(() => {
    if (onAgentPath) {
      controllerRef.current?.stop();
      return undefined;
    }
    if (!userId) return undefined;
    // VX8 audit fix: returning from /agent (which registers its own cow-tap
    // interrupt and clears it on unmount) must restore this overlay's
    // handler — otherwise interrupt stays null and the cow navigates
    // mid-conversation instead of interrupting.
    if (cowTapHandlerRef.current)
      useVoiceSessionStore.getState().setInterrupt(cowTapHandlerRef.current);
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
        // VX3 guard: never kill an in-progress conversation on a spurious
        // or return-from-dialog 'active' event. Only restart standby when
        // there is no live conversation (idle/standby/error).
        const controller = controllerRef.current;
        if (controller?.active && controller.state !== 'standby' && controller.state !== 'error') return;
        if (controller?.active) controller.stop();
        void attempt();
      } else if (next === 'background' || next === 'inactive') {
        controllerRef.current?.stop();
      }
    });
    return () => {
      cancelled = true;
      if (retry) clearTimeout(retry);
      subscription.remove();
    };
    // getController/runTurn are ref-backed; gates re-run on route/user change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onAgentPath, userId]);

  // Unmount: abort any run, stop speech, drop recognizer listeners.
  useEffect(() => () => {
    runGenerationRef.current += 1;
    abortRef.current?.abort();
    controllerRef.current?.stop();
    try { portsRef.current?.dispose(); } catch { /* already disposed */ }
    portsRef.current = null;
    // VX8-4: this owner is gone — drop its cow-tap handler + session mirror.
    useVoiceSessionStore.getState().clearInterrupt(cowTapHandlerRef.current);
    cowTapHandlerRef.current = null;
    useVoiceSessionStore.getState().reset();
  }, []);

  const onCardAction = async (cardId: string, action: string, payload: Record<string, unknown>) => {
    if (action === 'open_screen') {
      const screen = typeof payload.screen === 'string' ? payload.screen : '';
      if (screen === 'cart') router.push('/cart' as Href);
      else if (screen === 'products') router.push('/products' as Href);
      else if (screen === 'addresses') router.push('/addresses' as Href);
      else if (screen === 'support') router.push('/support' as Href);
      else if (screen === 'orders') {
        const oid = typeof payload.orderId === 'string' && UUID_RE.test(payload.orderId) ? payload.orderId : null;
        if (oid) router.push({ pathname: '/orders/[orderId]', params: { orderId: oid } } as Href);
        else router.push('/my-dairy' as Href);
      }
      return;
    }
    // Confirm-type and retry actions always go to the chat screen — the
    // overlay never confirms orders/payments/cancellations by itself.
    if (action !== 'add_to_cart' && action !== 'cart_choice') {
      router.push('/agent' as Href);
      return;
    }
    if (cardBusyRef.current || !threadIdRef.current) return;
    let decision: Record<string, unknown> = payload;
    if (action === 'cart_choice') {
      const choiceId = typeof payload.choiceId === 'string' && payload.choiceId ? payload.choiceId : cardId;
      const choiceVersion = typeof payload.choiceVersion === 'number' && Number.isSafeInteger(payload.choiceVersion) ? payload.choiceVersion : undefined;
      const variantId = typeof payload.variantId === 'string' ? payload.variantId : '';
      const quantity = typeof payload.quantity === 'number' ? payload.quantity : NaN;
      if (!variantId || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100) {
        controllerRef.current?.say('Please pick a size and quantity in chat.');
        return;
      }
      decision = { choiceId, choiceVersion, variantId, quantity };
    }
    const threadId = threadIdRef.current;
    cardBusyRef.current = true;
    setCardBusy(true);
    try {
      // VX6: persist-before-call with a stable action id (same AsyncStorage
      // keys the agent screen uses) so an ambiguous failure retries with
      // the SAME id instead of a fresh randomUUID that could double-add.
      let actionId = randomUUID();
      if (action === 'cart_choice') {
        const key = pendingCartChoiceKey(threadId);
        const rawChoice = await AsyncStorage.getItem(key).catch(() => null);
        const pending = rawChoice ? readPendingCartChoice(rawChoice) : null;
        if (pending && pending.cardId === cardId && pending.variantId === decision.variantId && pending.quantity === decision.quantity) actionId = pending.actionId;
        const pendingChoice: PendingCartChoice = {
          cardId,
          choiceId: String(decision.choiceId ?? cardId),
          choiceVersion: typeof decision.choiceVersion === 'number' ? decision.choiceVersion : undefined,
          variantId: String(decision.variantId),
          quantity: Number(decision.quantity),
          actionId,
        };
        await AsyncStorage.setItem(key, JSON.stringify(pendingChoice)).catch(() => undefined);
        await agentClient.action(threadId, cardId, action, decision, actionId);
        await AsyncStorage.removeItem(key).catch(() => undefined);
      } else {
        const key = pendingCardActionKey(threadId);
        const encoded = JSON.stringify(payload);
        const rawAction = await AsyncStorage.getItem(key).catch(() => null);
        const pending = rawAction ? readPendingCardAction(rawAction) : null;
        if (pending && pending.cardId === cardId && pending.action === 'add_to_cart' && pending.payload === encoded) actionId = pending.id;
        const pendingAction: PendingCardAction = { cardId, action: 'add_to_cart', payload: encoded, id: actionId };
        await AsyncStorage.setItem(key, JSON.stringify(pendingAction)).catch(() => undefined);
        await agentClient.action(threadId, cardId, action, decision, actionId);
        await AsyncStorage.removeItem(key).catch(() => undefined);
      }
      if (cardRef.current?.cardId === cardId) cardRef.current = null;
      setCard(current => (current?.cardId === cardId ? null : current));
      controllerRef.current?.say('Added to cart.');
      void useCustomer.getState().refreshCart();
    } catch {
      controllerRef.current?.say('I could not add that. Please review it in chat.');
    } finally {
      cardBusyRef.current = false;
      setCardBusy(false);
    }
  };

  const pressOrb = () => {
    const controller = controllerRef.current;
    if (!controller) return;
    // VX6: error/idle orb tap restarts standby (was a dead tap, stranding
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
  // VX8-4: keep the registered cow-tap pointing at the latest pressOrb.
  useEffect(() => { cowTapRef.current = pressOrb; });

  const openChat = () => {
    runGenerationRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    busyRef.current = false;
    router.push('/agent' as Href);
  };

  if (onAgentPath) return null;
  const conversationActive = voiceState !== 'idle' && voiceState !== 'standby';
  const diag = controllerRef.current?.getDiagnostics() ?? '';
  return (
    <View pointerEvents="box-none" style={styles.root}>
      {/* VX8-4: no floating orb over tab screens — the live state is the
          ring around the centre cow in the TabBar. The orb remains in the
          chat UI (app/agent.tsx). */}
      {/* AF3: no visible affordance at rest — orb renders nothing in
          idle/standby and rises only on wake (user spec). Wake is by
          voice ("Hey Milo"); the agent screen mic button covers manual start. */}
      {conversationActive || card ? (
        <View style={styles.panel} pointerEvents="auto">
          {!!(interim.trim() || answer.trim()) && (
            <AppText style={styles.answer} numberOfLines={4}>{interim.trim() || answer}</AppText>
          )}
          {diag ? <AppText style={styles.diag}>{diag}</AppText> : null}
          {card ? (
            <ScrollView style={styles.cardScroll} keyboardShouldPersistTaps="handled">
              <AssistantCard
                card={card}
                locale={locale}
                busy={cardBusy}
                onDecision={() => router.push('/agent' as Href)}
                onAction={onCardAction}
                onReview={() => router.push('/agent' as Href)}
              />
            </ScrollView>
          ) : null}
          <View style={styles.actions}>
            <Button label={t.openChat} variant="soft" size="sm" onPress={openChat} />
            <Button label={t.close} variant="ghost" size="sm" onPress={endConversation} />
          </View>
        </View>
      ) : null}
      {!conversationActive && !card && !gateNote && diag ? (
        <View style={styles.gateNote}><AppText style={styles.gateNoteText}>{diag}</AppText></View>
      ) : null}
      {!conversationActive && !card && gateNote ? (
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
  panel: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 150,
    backgroundColor: colors.surfaceRaised,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 12,
    gap: 10,
    ...shadows.card,
  },
  answer: { fontSize: 13.5, lineHeight: 19, color: colors.text },
  diag: { fontSize: 10.5, lineHeight: 14, color: colors.muted },
  cardScroll: { maxHeight: 230 },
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
  actions: { flexDirection: 'row', gap: 8, justifyContent: 'flex-end' },
});
