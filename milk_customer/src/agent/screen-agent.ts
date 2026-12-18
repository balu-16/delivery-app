import { useAgentUiStore } from '@/store/agentUiStore';
import type { UiRect, UiStep } from '@/src/agent/ui-runner';
import { buildScreenSnapshot, type ScreenSnapshot, type ScreenSnapshotElement } from './screen-snapshot';

/**
 * Screen-state agent loop (hybrid agent, Phase 1).
 *
 * Each iteration: snapshot the live screen → ask the server model for ONE
 * next visible action → execute it visibly through the existing runner
 * primitives (dot cursor, highlight, character typing, REAL press for
 * taps) → record the outcome in history → repeat. The model re-plans from
 * the fresh snapshot every step; failed steps go back into history so it
 * can choose differently. Hard client-side guards, independent of the
 * model: sensitive elements are never tapped (highlight + hand back to
 * the human), unknown targetIds are rejected, and the loop is bounded by
 * maxSteps and the caller's AbortSignal (double-tap stop aborts the
 * in-flight plan, which surfaces here as `cancelled`).
 */

export type ScreenAction = 'tap' | 'type' | 'submit' | 'navigate' | 'scroll' | 'ask' | 'done';

export interface ScreenDecision {
  action: ScreenAction;
  targetId?: string;
  text?: string;
  route?: string;
  say?: string;
}

export interface ScreenHistoryEntry {
  action: string;
  targetId?: string;
  text?: string;
  route?: string;
  result?: string;
}

export type ScreenStepApi = (request: {
  task: string;
  locale: string;
  snapshot: ScreenSnapshot;
  history: ScreenHistoryEntry[];
  /** JPEG base64 screenshot for visual verification (Phase 2), when capture succeeded. */
  imageBase64?: string;
  signal?: AbortSignal;
}) => Promise<ScreenDecision>;

export interface ScreenAgentResult {
  status: 'done' | 'asked' | 'awaiting-user' | 'failed' | 'cancelled';
  say?: string;
  history: ScreenHistoryEntry[];
}

/** Continuation context kept between an `ask` and the spoken answer. */
export interface ScreenContext {
  task: string;
  history: ScreenHistoryEntry[];
  /** Epoch ms when stored — continuation only applies within ~2 minutes. */
  at?: number;
  /** Stored because the task FAILED (not because the agent asked a
   *  question). One-shot: a continuation may rescue it once; a fresh
   *  command bypasses it, and a second failure clears it for good —
   *  failed context must never poison every later request. */
  fromFailed?: boolean;
}

const ACTIONS = new Set<string>(['tap', 'type', 'submit', 'navigate', 'scroll', 'ask', 'done']);

const STATIC_ROUTES = new Set(['/home', '/products', '/cart', '/my-dairy', '/profile', '/agent']);

function isAllowedRoute(route: string, snapshot: ScreenSnapshot): boolean {
  const clean = route.split('?')[0];
  if (STATIC_ROUTES.has(clean)) return true;
  const match = /^\/orders\/([\w-]+)$/.exec(clean);
  return Boolean(match && snapshot.elements.some((el) => el.id === `orders:${match[1]}`));
}

function routeLabel(route: string): string {
  const clean = route.split('?')[0];
  if (clean === '/products') return 'Products';
  if (clean === '/cart') return 'Cart';
  if (clean === '/my-dairy') return 'My Dairy';
  if (clean === '/profile') return 'Profile';
  if (clean === '/support') return 'Support';
  if (clean === '/addresses') return 'Addresses';
  if (clean === '/agent') return 'Chat';
  if (clean.startsWith('/orders/')) return 'Order details';
  return 'Home';
}

function defaultSay(decision: ScreenDecision, element: ScreenSnapshotElement | undefined): string {
  switch (decision.action) {
    case 'tap':
      return `Tapping ${element?.label ?? 'it'}…`;
    case 'type':
      return `Typing in ${element?.label ?? 'the box'}…`;
    case 'submit':
      return `Searching…`;
    case 'navigate':
      return `Going to ${routeLabel(decision.route ?? '')}…`;
    case 'scroll':
      return 'Looking further down…';
    case 'ask':
      return decision.say ?? 'Please tell me a little more.';
    case 'done':
      return decision.say ?? 'Done.';
  }
}

function planFor(
  decision: ScreenDecision,
  element: ScreenSnapshotElement,
): UiStep[] {
  const label = element.label;
  const narrate: UiStep = { kind: 'narrate', text: decision.say ?? defaultSay(decision, element) };
  switch (decision.action) {
    case 'tap':
      // Real press: the tap step activates the element's own handler.
      return [narrate, { kind: 'tap', target: element.id, label, activate: true }];
    case 'type':
      return [
        narrate,
        ...(element.hasFocus ? [{ kind: 'focus' as const, target: element.id, label }] : []),
        { kind: 'type', target: element.id, text: decision.text ?? '', label },
      ];
    case 'submit':
      return [narrate, { kind: 'submit', target: element.id, label }];
    default:
      return [narrate];
  }
}

export async function runScreenAgent(opts: {
  task: string;
  locale: string;
  getRoute: () => string;
  stepApi: ScreenStepApi;
  captureImage?: () => Promise<string | null>;
  signal?: AbortSignal;
  maxSteps?: number;
  initialHistory?: ScreenHistoryEntry[];
}): Promise<ScreenAgentResult> {
  const history: ScreenHistoryEntry[] = [...(opts.initialHistory ?? [])];
  const maxSteps = opts.maxSteps ?? 12;
  const runPlan = useAgentUiStore.getState().runPlan;

  // Link the caller's abort signal into in-flight plans: store.stop()
  // aborts the runner signal before any real press can fire.
  const stopOnAbort = () => { useAgentUiStore.getState().stop(); };
  if (opts.signal) {
    if (opts.signal.aborted) return { status: 'cancelled', history };
    opts.signal.addEventListener('abort', stopOnAbort, { once: true });
  }
  // Persistent working UI: AgentActionOverlay (dot, edge glow, pill,
  // double-tap catcher) renders only while `running` is true, but each
  // plan ends (running=false) while the model thinks for seconds. Keep
  // running=true + last narration + parked cursor across the whole loop
  // so the user always sees Milo working — and can always stop it.
  const persist = (say?: string, rect?: UiRect) => {
    useAgentUiStore.setState((prev) => ({
      running: true,
      narration: say ?? (prev.narration || 'Milo is working — please wait…'),
      cursor: rect ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } : prev.cursor,
    }));
  };
  try {
    persist('Looking at your screen…');
    return await runScreenLoop(opts, history, maxSteps, runPlan, persist);
  } finally {
    opts.signal?.removeEventListener('abort', stopOnAbort);
    useAgentUiStore.setState({ running: false, narration: '', cursor: null, highlight: null });
  }
}

async function runScreenLoop(
  opts: {
    task: string;
    locale: string;
    getRoute: () => string;
    stepApi: ScreenStepApi;
    captureImage?: () => Promise<string | null>;
    signal?: AbortSignal;
  },
  history: ScreenHistoryEntry[],
  maxSteps: number,
  runPlan: (steps: UiStep[]) => Promise<{ status: string }>,
  persist: (say?: string, rect?: UiRect) => void,
): Promise<ScreenAgentResult> {
  // User stop (double-tap / cow / Stop button) during a model wait sets
  // running=false with no plan active — detect it so persist() at the
  // next iteration cannot resurrect a stopped loop.
  let expectRunning = true;
  const userStopped = () => expectRunning && !useAgentUiStore.getState().running;
  const keepWorking = (say?: string, rect?: UiRect) => {
    expectRunning = true;
    persist(say, rect);
  };
  keepWorking();
  const opening = await runPlan([{ kind: 'narrate', text: 'Looking at your screen…' }]);
  if (opening.status === 'cancelled' || opts.signal?.aborted) {
    return { status: 'cancelled', history };
  }
  // The opening plan's completion set running=false (normal) — re-assert
  // working state so the stop detector only fires on a REAL user stop.
  keepWorking('Looking at your screen…');

  for (let step = 0; step < maxSteps; step += 1) {
    if (opts.signal?.aborted || userStopped()) return { status: 'cancelled', history };
    keepWorking();
    const snapshot = await buildScreenSnapshot(opts.getRoute());
    if (opts.signal?.aborted || userStopped()) return { status: 'cancelled', history };
    // Phase 2: attach a screenshot for visual verification when capture
    // is available. Any capture failure degrades to snapshot-only.
    const imageBase64 = opts.captureImage
      ? (await opts.captureImage().catch(() => null)) ?? undefined
      : undefined;
    if (opts.signal?.aborted || userStopped()) return { status: 'cancelled', history };
    let decision: ScreenDecision;
    try {
      decision = await opts.stepApi({
        task: opts.task,
        locale: opts.locale,
        snapshot,
        history,
        imageBase64,
        signal: opts.signal,
      });
    } catch {
      if (opts.signal?.aborted || userStopped()) return { status: 'cancelled', history };
      return { status: 'failed', say: 'I could not reach the assistant. Please try again.', history };
    }
    if (opts.signal?.aborted || userStopped()) return { status: 'cancelled', history };
    if (!decision || !ACTIONS.has(decision.action)) {
      history.push({ action: String(decision?.action ?? 'invalid'), result: 'invalid-decision' });
      return { status: 'failed', say: 'I could not continue that safely. Please try again in chat.', history };
    }

    const element = decision.targetId
      ? snapshot.elements.find((el) => el.id === decision.targetId)
      : undefined;

    // Sensitive guard (defense in depth — the server also converts these):
    // highlight the real button and hand control back to the human. Applies
    // to tap, type, and submit alike — never drive a sensitive element.
    if (
      (decision.action === 'tap' || decision.action === 'type' || decision.action === 'submit') &&
      element?.kind === 'sensitive'
    ) {
      const say = decision.say ?? `Please tap ${element.label} yourself to confirm.`;
      const report = await runPlan([
        { kind: 'narrate', text: say },
        { kind: 'highlight', target: element.id, label: say },
        { kind: 'wait', ms: 600 },
      ]);
      history.push({ action: decision.action, targetId: element.id, result: 'awaiting-user' });
      if (report.status === 'cancelled' || opts.signal?.aborted) return { status: 'cancelled', history };
      return { status: 'awaiting-user', say, history };
    }

    if (decision.action === 'navigate') {
      const route = decision.route ?? '';
      if (!isAllowedRoute(route, snapshot)) {
        history.push({ action: 'navigate', route, result: 'route-not-allowed' });
        return { status: 'failed', say: 'I could not continue that safely. Please try again in chat.', history };
      }
      const say = decision.say ?? defaultSay(decision, undefined);
      const report = await runPlan([
        { kind: 'narrate', text: say },
        { kind: 'navigate', route, label: routeLabel(route) },
        { kind: 'wait', ms: 900 },
      ]);
      history.push({ action: 'navigate', route, result: report.status === 'completed' ? 'ok' : report.status });
      if (report.status === 'cancelled' || opts.signal?.aborted) return { status: 'cancelled', history };
      keepWorking(decision.say);
      continue;
    }

    if (decision.action === 'scroll') {
      // Phase 1: list scrolling is not yet executable; record it honestly
      // so the model can pick a different action instead of looping.
      const say = decision.say ?? defaultSay(decision, undefined);
      const report = await runPlan([
        { kind: 'narrate', text: say },
        { kind: 'wait', ms: 700 },
      ]);
      history.push({ action: 'scroll', result: report.status === 'cancelled' ? 'cancelled' : 'unsupported' });
      if (report.status === 'cancelled' || opts.signal?.aborted) return { status: 'cancelled', history };
      keepWorking(decision.say);
      continue;
    }

    if (decision.action === 'ask') {
      const say = decision.say ?? defaultSay(decision, element);
      const report = await runPlan([
        { kind: 'narrate', text: say },
        { kind: 'wait', ms: 2600 },
      ]);
      history.push({ action: 'ask', ...(element ? { targetId: element.id } : {}), result: 'asked' });
      if (report.status === 'cancelled' || opts.signal?.aborted) return { status: 'cancelled', history };
      return { status: 'asked', say, history };
    }

    if (decision.action === 'done') {
      const say = decision.say ?? 'Done.';
      const report = await runPlan([{ kind: 'narrate', text: say }]);
      history.push({ action: 'done', result: 'ok' });
      if (report.status === 'cancelled' || opts.signal?.aborted) return { status: 'cancelled', history };
      // Server done-safe replies ("could not continue safely…") are
      // failures wearing a done costume — surface them as failed so the
      // caller keeps the task context for the user's follow-up utterance.
      const safeFail = /could not (continue that safely|reach the assistant|finish that)/i.test(say);
      return { status: safeFail ? 'failed' : 'done', say, history };
    }

    // tap | type | submit — element must exist in the fresh snapshot.
    if (!element) {
      history.push({ action: decision.action, targetId: decision.targetId, result: 'target-missing' });
      return { status: 'failed', say: 'I could not find that on your screen. Please try again in chat.', history };
    }
    if (decision.action === 'type' && !decision.text?.trim()) {
      history.push({ action: 'type', targetId: element.id, result: 'invalid-decision' });
      return { status: 'failed', say: 'I could not continue that safely. Please try again in chat.', history };
    }
    const report = await runPlan(planFor(decision, element));
    history.push({
      action: decision.action,
      targetId: element.id,
      ...(decision.action === 'type' ? { text: decision.text } : {}),
      result: report.status === 'completed' ? 'ok' : report.status,
    });
    if (report.status === 'cancelled' || opts.signal?.aborted) return { status: 'cancelled', history };
    keepWorking(decision.say, element.rect);
    // Failed steps loop back: the model sees the failure in history and
    // the next snapshot, and can choose differently (bounded by maxSteps).
  }

  return { status: 'failed', say: 'I could not finish that. Please try again in chat.', history };
}
