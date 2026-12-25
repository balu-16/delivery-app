import { create } from 'zustand';
import { useAgentUiStore } from '@/store/agentUiStore';
import {
  runScreenAgent,
  type ScreenAgentResult,
  type ScreenContext,
  type ScreenHistoryEntry,
  type ScreenStepApi,
} from './screen-agent';

/**
 * One run manager for every entry channel (voice, typed text, chat cards).
 *
 * Voice (VoiceOverlay), the typed "Ask Milo" sheet and chat "Do it on
 * screen" cards all call `start()`, so they reach exactly the same visible
 * screen loop with one lock, one AbortController and one stop. A question
 * the agent asks puts the run in the explicit `asking` phase; the next
 * input from EITHER channel answers it (a leading command verb, or
 * "New task", starts fresh instead).
 */

export type MiloRunChannel = 'voice' | 'text' | 'card';
export type MiloRunPhase = 'idle' | 'running' | 'asking' | 'awaiting-user';

export interface MiloRunDeps {
  getRoute: () => string;
  getLocale: () => string;
  stepApi: ScreenStepApi;
  captureImage?: () => Promise<string | null>;
}

interface MiloRunState {
  phase: MiloRunPhase;
  /** Question the agent asked (phase 'asking') or the hand-back prompt. */
  question: string;
  /** Plain-language outcome of the last run (auto-cleared by the UI). */
  notice: string;
  /** Typed entry sheet visibility. */
  entryOpen: boolean;
  /** Assistant enabled + consent accepted (text needs no microphone). */
  available: boolean;
  start: (text: string, channel: MiloRunChannel) => boolean;
  stop: () => void;
  newTask: () => void;
  openEntry: () => void;
  closeEntry: () => void;
  setAvailable: (available: boolean) => void;
  clearNotice: () => void;
}

export type MiloRunSettle = ScreenAgentResult['status'] | 'error';
type SettleListener = (status: MiloRunSettle, channel: MiloRunChannel) => void;

let deps: MiloRunDeps | null = null;
let generation = 0;
let abort: AbortController | null = null;
let context: ScreenContext | null = null;
let pendingUtterance = '';
const settleListeners = new Set<SettleListener>();

/** Asked/awaiting context stays answerable this long; failed context is a
 *  short one-shot rescue for a fragmented sentence. */
const ASK_CONTEXT_MS = 5 * 60 * 1000;
const FAILED_CONTEXT_MS = 2 * 60 * 1000;
const FRESH_COMMAND = /^(add|buy|order|show|track|open|raise|place|check|get|remove|change|set|go|find|search|clear|delete|cancel)\b/i;

export function configureMiloRun(next: MiloRunDeps | null): void {
  deps = next;
}

export function subscribeMiloRunSettled(listener: SettleListener): () => void {
  settleListeners.add(listener);
  return () => { settleListeners.delete(listener); };
}

function notifySettled(status: MiloRunSettle, channel: MiloRunChannel): void {
  for (const listener of [...settleListeners]) {
    try { listener(status, channel); } catch { /* listener errors never break the run */ }
  }
}

export function isMiloRunBusy(): boolean {
  return useMiloRun.getState().phase === 'running';
}

export const useMiloRun = create<MiloRunState>()((set, get) => ({
  phase: 'idle',
  question: '',
  notice: '',
  entryOpen: false,
  available: false,
  start: (input, channel) => {
    const text = input.trim();
    if (!text || !deps) return false;
    if (get().phase === 'running') {
      // Speech/typing while a task runs: queue it into the continuation.
      pendingUtterance = pendingUtterance ? `${pendingUtterance} ${text}` : text;
      return true;
    }
    const prior = context;
    const age = prior?.at ? Date.now() - prior.at : Infinity;
    const usable = Boolean(prior) && (prior!.fromFailed ? age <= FAILED_CONTEXT_MS : age <= ASK_CONTEXT_MS);
    const usePrior = usable && !FRESH_COMMAND.test(text);
    let task = usePrior ? `${prior!.task} — user answered: ${text}` : text;
    let initialHistory: ScreenHistoryEntry[] = usePrior ? prior!.history : [];
    const priorFromFailed = usePrior && Boolean(prior!.fromFailed);
    context = null;
    pendingUtterance = '';
    const myGeneration = ++generation;
    set({ phase: 'running', question: '', notice: '', entryOpen: false });
    const runDeps = deps;
    void (async () => {
      let controller = new AbortController();
      abort = controller;
      try {
        for (;;) {
          const result = await runScreenAgent({
            task: task.slice(0, 500),
            locale: runDeps.getLocale(),
            getRoute: runDeps.getRoute,
            stepApi: runDeps.stepApi,
            ...(runDeps.captureImage ? { captureImage: runDeps.captureImage } : {}),
            signal: controller.signal,
            initialHistory,
          });
          // A stale run (stopped + superseded) must never touch state.
          if (myGeneration !== generation) return;
          if (controller.signal.aborted || result.status === 'cancelled') {
            context = null;
            pendingUtterance = '';
            set({ phase: 'idle', question: '' });
            notifySettled('cancelled', channel);
            return;
          }
          if (result.status === 'asked' || result.status === 'awaiting-user') {
            context = { task, history: result.history, at: Date.now() };
            set({ phase: result.status === 'asked' ? 'asking' : 'awaiting-user', question: result.say ?? '', notice: result.say ?? '' });
          } else if (result.status === 'failed' && !priorFromFailed) {
            // One-shot rescue for a fragmented task ("could you please add"
            // → "Apple to cart"); a second failure clears it for good.
            context = { task, history: result.history, at: Date.now(), fromFailed: true };
            set({ phase: 'idle', question: '', notice: result.say ?? '' });
          } else {
            context = null;
            set({ phase: 'idle', question: '', notice: result.say ?? '' });
          }
          notifySettled(result.status, channel);
          const queued = pendingUtterance;
          pendingUtterance = '';
          if (!queued) return;
          task = `${task} — user then said: ${queued}`;
          initialHistory = result.history;
          controller = new AbortController();
          abort = controller;
          set({ phase: 'running', question: '' });
        }
      } catch {
        if (myGeneration !== generation) return;
        context = null;
        set({ phase: 'idle', question: '' });
        notifySettled('error', channel);
      } finally {
        if (myGeneration === generation && abort === controller) abort = null;
      }
    })();
    return true;
  },
  stop: () => {
    generation += 1;
    const current = abort;
    abort = null;
    current?.abort();
    context = null;
    pendingUtterance = '';
    useAgentUiStore.getState().stop();
    const wasActive = get().phase !== 'idle';
    set({ phase: 'idle', question: '' });
    if (wasActive) notifySettled('cancelled', 'voice');
  },
  newTask: () => {
    context = null;
    set({ phase: get().phase === 'running' ? 'running' : 'idle', question: '' });
  },
  openEntry: () => set({ entryOpen: true }),
  closeEntry: () => set({ entryOpen: false }),
  setAvailable: (available) => set({ available }),
  clearNotice: () => set({ notice: '' }),
}));

/** Test helper: reset module state between tests. */
export function resetMiloRun(): void {
  generation += 1;
  abort?.abort();
  abort = null;
  context = null;
  pendingUtterance = '';
  deps = null;
  settleListeners.clear();
  useMiloRun.setState({ phase: 'idle', question: '', notice: '', entryOpen: false, available: false });
}
