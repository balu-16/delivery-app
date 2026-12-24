import { getRegisteredTarget, useAgentUiStore } from '@/store/agentUiStore';
import type { UiRect, UiStep } from '@/src/agent/ui-runner';
import {
  buildScreenSnapshot,
  getWindowSize,
  rectIntersectsWindow,
  type ScreenSnapshot,
  type ScreenSnapshotElement,
  type WindowSize,
} from './screen-snapshot';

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

/** Phase 3 speed constants (deliberately not asserted via wall-clock in tests). */
export const NAVIGATE_POLL_MS = 100;
export const NAVIGATE_SETTLE_CAP_MS = 900;
export const NAVIGATE_SETTLE_MS = 120;
/** How far a `scroll` decision moves the active list (dp). */
export const SCREEN_SCROLL_DY = 600;

/**
 * Adaptive navigate settle: poll getRoute() every 100ms until it matches
 * the target route, then add a short 120ms settle; capped at 900ms. A
 * route that never matches by the cap proceeds anyway ('timeout') — the
 * next snapshot/revalidation catches any mismatch honestly.
 */
export async function waitForRouteSettle(args: {
  route: string;
  getRoute: () => string;
  delay: (ms: number) => Promise<void>;
  isAborted?: () => boolean;
}): Promise<'matched' | 'timeout' | 'aborted'> {
  const target = args.route.split('?')[0];
  let elapsed = 0;
  while (elapsed < NAVIGATE_SETTLE_CAP_MS) {
    if (args.isAborted?.()) return 'aborted';
    if (args.getRoute() === target) {
      await args.delay(NAVIGATE_SETTLE_MS);
      return args.isAborted?.() ? 'aborted' : 'matched';
    }
    await args.delay(NAVIGATE_POLL_MS);
    elapsed += NAVIGATE_POLL_MS;
  }
  if (args.isAborted?.()) return 'aborted';
  if (args.getRoute() === target) {
    await args.delay(NAVIGATE_SETTLE_MS);
    return args.isAborted?.() ? 'aborted' : 'matched';
  }
  return 'timeout';
}

/** Timeout-named step errors only (Phase 4): a client 60s step timeout
 *  surfaces as 'That took too long…', other network throws keep the
 *  reach-assistant copy. Detection is name/message based — no fragile
 *  error-shape assumptions beyond that. */
export function isScreenStepTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: unknown; message?: unknown; code?: unknown };
  if (candidate.name === 'TimeoutError') return true;
  if (typeof candidate.code === 'string' && /timeout/i.test(candidate.code)) return true;
  return typeof candidate.message === 'string' && /timed?\s*out|timeout/i.test(candidate.message);
}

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

/** How far (dp) a live rect may drift from its snapshot rect before the
 *  element is treated as a different/stale element. Layout jitter and
 *  scroll settling stay well under this; a pager-scene swap does not. */
export const REVALIDATION_TOLERANCE_DP = 32;

export type RevalidationReason = 'target-missing' | 'route-changed' | 'off-screen' | 'element-moved';

export type RevalidationVerdict = { ok: true } | { ok: false; reason: RevalidationReason };

export interface RevalidationInput {
  /** Snapshot element the model chose (route stamp + rect at snapshot time). */
  element: ScreenSnapshotElement;
  /** Whether the id still resolves in the live registry. */
  liveFound: boolean;
  /** Live registry stamp for the id (null = registered before route known). */
  liveRoute?: string | null;
  /** Freshly re-measured rect, or null when it can no longer be measured. */
  liveRect: UiRect | null;
  /** Route captured at snapshot time ('' when unknown at snapshot time). */
  snapshotRoute: string;
  /** Route right now, per the caller's getRoute(). */
  currentRoute: string;
  /** Window size for the on-screen check; omitted/unusable skips that check. */
  windowSize?: WindowSize;
  toleranceDp?: number;
}

/**
 * Pure pre-execution check: is the element the model decided on still the
 * element on screen? Verifies (in order) the target still resolves and
 * measures, its live stamp still equals the snapshot-time route and the
 * caller has not navigated away since the snapshot, the live rect still
 * intersects the window, and the rect has not moved beyond tolerance.
 * Route checks are skipped only when the snapshot route was unknown
 * (startup edge — nothing to compare against).
 */
export function evaluateTargetRevalidation(input: RevalidationInput): RevalidationVerdict {
  const { element, liveFound, liveRect, snapshotRoute, currentRoute } = input;
  if (!liveFound || !liveRect) return { ok: false, reason: 'target-missing' };
  if (snapshotRoute) {
    if ((input.liveRoute ?? null) !== snapshotRoute) return { ok: false, reason: 'route-changed' };
    if (element.route && element.route !== snapshotRoute) return { ok: false, reason: 'route-changed' };
    if (currentRoute && currentRoute !== snapshotRoute) return { ok: false, reason: 'route-changed' };
  }
  if (input.windowSize && !rectIntersectsWindow(liveRect, input.windowSize)) {
    return { ok: false, reason: 'off-screen' };
  }
  const tolerance = input.toleranceDp ?? REVALIDATION_TOLERANCE_DP;
  const snapshotRect = element.rect;
  if (
    Math.abs(liveRect.x - snapshotRect.x) > tolerance ||
    Math.abs(liveRect.y - snapshotRect.y) > tolerance ||
    Math.abs(liveRect.width - snapshotRect.width) > tolerance ||
    Math.abs(liveRect.height - snapshotRect.height) > tolerance
  ) {
    return { ok: false, reason: 'element-moved' };
  }
  return { ok: true };
}

/** Re-resolve a snapshot element in the live registry, re-measure it, and
 *  run the pure check above. Called immediately before any execution. */
export async function revalidateTarget(
  element: ScreenSnapshotElement,
  snapshotRoute: string,
  currentRoute: string,
): Promise<RevalidationVerdict> {
  const live = getRegisteredTarget(element.id);
  let liveRect: UiRect | null = null;
  if (live) {
    try {
      liveRect = await live.target.measure();
    } catch {
      liveRect = null;
    }
  }
  return evaluateTargetRevalidation({
    element,
    liveFound: Boolean(live),
    liveRoute: live?.route ?? null,
    liveRect,
    snapshotRoute,
    currentRoute,
    windowSize: getWindowSize(),
  });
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
  runPlan: (steps: UiStep[]) => Promise<{ status: string; error?: string }>,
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
    // Snapshot and screenshot in parallel (Phase 3): capture failure
    // still degrades to snapshot-only via .catch(() => null).
    const [snapshot, capturedImage] = await Promise.all([
      buildScreenSnapshot(opts.getRoute()),
      opts.captureImage ? opts.captureImage().catch(() => null) : Promise.resolve(null),
    ]);
    if (opts.signal?.aborted || userStopped()) return { status: 'cancelled', history };
    const imageBase64 = capturedImage ?? undefined;
    let decision: ScreenDecision;
    try {
      decision = await opts.stepApi({
        task: opts.task,
        locale: opts.locale,
        snapshot,
        // Server input cap is 20 entries; ask/awaiting continuations can
        // carry long histories — send only the tail so a step can never
        // hard-reject on history size.
        history: history.slice(-20),
        imageBase64,
        signal: opts.signal,
      });
    } catch (error) {
      if (opts.signal?.aborted || userStopped()) return { status: 'cancelled', history };
      // Phase 4: timeout-named step errors get the distinct too-long copy;
      // other network throws keep the reach-assistant copy.
      return {
        status: 'failed',
        say: isScreenStepTimeoutError(error)
          ? 'That took too long. Please try again.'
          : 'I could not reach the assistant. Please try again.',
        history,
      };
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
        { kind: 'wait', ms: 350 },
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
      // Re-check the route has not moved since the snapshot was taken
      // (the user may have navigated while the model was deciding):
      // never navigate from a stale view — loop back with the failure.
      if (snapshot.route && opts.getRoute() && opts.getRoute() !== snapshot.route) {
        history.push({ action: 'navigate', route, result: 'failed: route-changed' });
        keepWorking(decision.say);
        continue;
      }
      const report = await runPlan([
        { kind: 'narrate', text: say },
        { kind: 'navigate', route, label: routeLabel(route) },
      ]);
      if (report.status === 'cancelled' || opts.signal?.aborted) return { status: 'cancelled', history };
      // Adaptive settle (Phase 3): poll for the target route instead of a
      // fixed 900ms wait — returns early once matched (+120ms), capped at
      // 900ms, and proceeds anyway on cap (next snapshot catches mismatch).
      keepWorking(decision.say);
      let settleCancelled = false;
      const settle = await waitForRouteSettle({
        route,
        getRoute: opts.getRoute,
        isAborted: () => !!opts.signal?.aborted || settleCancelled,
        delay: async (ms) => {
          const waited = await runPlan([{ kind: 'wait', ms }]);
          if (waited.status === 'cancelled') settleCancelled = true;
          else keepWorking(decision.say);
        },
      });
      if (settle === 'aborted' || settleCancelled || opts.signal?.aborted || userStopped()) {
        return { status: 'cancelled', history };
      }
      history.push({ action: 'navigate', route, result: report.status === 'completed' ? 'ok' : report.status });
      keepWorking(decision.say);
      continue;
    }

    if (decision.action === 'scroll') {
      // Real scroll (Phase 3): the active screen's registered scroller
      // moves its FlatList; with no scroller the runner fails the step
      // honestly and history records 'unsupported' — never a fake ok.
      const say = decision.say ?? defaultSay(decision, undefined);
      const report = await runPlan([
        { kind: 'narrate', text: say },
        { kind: 'scroll', dy: SCREEN_SCROLL_DY, label: say },
        { kind: 'wait', ms: 300 },
      ]);
      const scrollResult =
        report.status === 'completed'
          ? 'ok'
          : report.status === 'cancelled'
            ? 'cancelled'
            : report.error === 'scroll unsupported'
              ? 'unsupported'
              : 'failed';
      history.push({ action: 'scroll', result: scrollResult });
      if (report.status === 'cancelled' || opts.signal?.aborted) return { status: 'cancelled', history };
      keepWorking(decision.say);
      continue;
    }

    if (decision.action === 'ask') {
      const say = decision.say ?? defaultSay(decision, element);
      const report = await runPlan([
        { kind: 'narrate', text: say },
        { kind: 'wait', ms: 2000 },
      ]);
      history.push({ action: 'ask', ...(element ? { targetId: element.id } : {}), result: 'asked' });
      if (report.status === 'cancelled' || opts.signal?.aborted) return { status: 'cancelled', history };
      return { status: 'asked', say, history };
    }

    if (decision.action === 'done') {
      const say: string = decision.say ?? 'Done.';
      // Premature-done gate: a completion CLAIM ('added', 'updated', ...)
      // with zero successful actions and no genuine failure record is not
      // accepted — loop back so the model must act (or report honestly)
      // instead of falsely claiming success. Legitimate terminal reports
      // (tried and failed / unsupported / info answers without claim
      // verbs) are unaffected.
      const okCount = history.filter((h) => h.result === 'ok').length;
      const hasFailureRecord = history.some((h) => {
        const r = h.result ?? '';
        return /^(failed|invalid|unsupported|target-missing)/.test(r) && r !== 'failed: done-without-action';
      });
      const completionClaim =
        /\b(added|updated|changed|increased|decreased|removed|completed|set to|in your cart)\b/i.test(say) ||
        say.trim().toLowerCase() === 'done.';
      if (okCount === 0 && !hasFailureRecord && completionClaim) {
        history.push({ action: 'done', result: 'failed: done-without-action' });
        if (opts.signal?.aborted || userStopped()) return { status: 'cancelled', history };
        keepWorking(say, element?.rect);
        continue;
      }
      const report = await runPlan([{ kind: 'narrate', text: say }]);
      history.push({ action: 'done', result: 'ok' });
      if (report.status === 'cancelled' || opts.signal?.aborted) return { status: 'cancelled', history };
      // Server failure replies (Phase 4 distinct copies + legacy safe-done)
      // are failures wearing a done costume — surface them as failed so the
      // caller keeps the task context for the user's follow-up utterance.
      const safeFail = /could not (continue that safely|reach the assistant|finish that|work out the next step)|that took too long/i.test(say);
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
    // Pre-execution revalidation: the snapshot was taken seconds ago and
    // the screen may have moved since (tab switch, scroll, re-render).
    // Re-resolve + re-measure NOW; on any mismatch record the failed step
    // with its plain reason and loop back to the model — never activate
    // a stale/moved/off-screen element (covers tap, type incl. its focus
    // step, and submit, since all execution goes through this plan).
    const verdict = await revalidateTarget(element, snapshot.route, opts.getRoute() ?? '');
    if (!verdict.ok) {
      history.push({
        action: decision.action,
        targetId: element.id,
        ...(decision.action === 'type' ? { text: decision.text } : {}),
        result: `failed: ${verdict.reason}`,
      });
      if (opts.signal?.aborted || userStopped()) return { status: 'cancelled', history };
      keepWorking(decision.say, element.rect);
      continue;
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
