import { randomUUID } from 'expo-crypto';
import { clearRunAbort, getRegisteredTarget, getStopSeq, setRunAbort, useAgentUiStore } from '@/store/agentUiStore';
import type { UiRect, UiStep } from '@/src/agent/ui-runner';
import { agentStrings, type AgentDictionary } from './strings';
import manifest from './screen-manifest.json';
import {
  buildScreenSnapshot,
  getWindowSize,
  isSubmitAllowed,
  rectIntersectsWindow,
  type ScreenSnapshot,
  type ScreenSnapshotElement,
  type WindowSize,
} from './screen-snapshot';

/**
 * Screen-state agent loop (contract v2).
 *
 * Each iteration: snapshot the live screen (registered elements with
 * label, kind, state, value; lists summarised in full) → ask the server
 * model for ONE next visible action → execute it visibly through the
 * runner primitives (dot cursor, highlight, character typing, REAL press
 * of the element's own handler) → verify on the next snapshot that the
 * screen actually changed → repeat. The model re-plans from the fresh
 * snapshot every step.
 *
 * Hard client-side guards, independent of the model:
 * - sensitive elements (manifest deny-list or kind 'sensitive') and any
 *   submit outside the allow-list are never driven — highlight + hand back;
 * - unknown targets / invalid decisions are recorded and looped back to the
 *   model (bounded), never guessed;
 * - "done" with a completion claim needs a VERIFIED action in this run;
 * - every stop surface aborts the in-flight model request (setRunAbort).
 */

export type ScreenAction = 'tap' | 'type' | 'clear' | 'submit' | 'navigate' | 'back' | 'scroll' | 'scrollTo' | 'ask' | 'done';
export type ScreenFailure = 'timeout' | 'unparseable' | 'model-unavailable' | 'unsafe' | 'quota';

export interface ScreenDecision {
  action: ScreenAction;
  targetId?: string;
  text?: string;
  route?: string;
  say?: string;
  direction?: 'up' | 'down';
  listId?: string;
  key?: string;
  failure?: ScreenFailure;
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
  /** JPEG base64 screenshot for visual verification, when capture is enabled and succeeded. */
  imageBase64?: string;
  runId: string;
  stepIndex: number;
  signal?: AbortSignal;
}) => Promise<unknown>;

/** Why a run ended badly — drives plain-language copy, never shown raw. */
export type ScreenRunFailure = ScreenFailure | 'unreachable' | 'not-allowed' | 'not-found' | 'not-finished' | 'not-confirmed';

export interface ScreenAgentResult {
  status: 'done' | 'asked' | 'awaiting-user' | 'failed' | 'cancelled';
  say?: string;
  failure?: ScreenRunFailure;
  history: ScreenHistoryEntry[];
}

/** Continuation context kept between an `ask` (or a failure) and the next input. */
export interface ScreenContext {
  task: string;
  history: ScreenHistoryEntry[];
  /** Epoch ms when stored. */
  at?: number;
  /** Stored because the task FAILED (not because the agent asked). One-shot. */
  fromFailed?: boolean;
}

const ACTIONS = new Set<string>(['tap', 'type', 'clear', 'submit', 'navigate', 'back', 'scroll', 'scrollTo', 'ask', 'done']);
const FAILURES = new Set<string>(['timeout', 'unparseable', 'model-unavailable', 'unsafe', 'quota']);

/** Phase 3 speed constants (deliberately not asserted via wall-clock in tests). */
export const NAVIGATE_POLL_MS = 100;
export const NAVIGATE_SETTLE_CAP_MS = 900;
export const NAVIGATE_SETTLE_MS = 120;
/** How far a `scroll` decision moves the active list (dp). */
export const SCREEN_SCROLL_DY = 600;
/** Consecutive recoverable mistakes (missing target, invalid decision,
 *  stale element, disallowed route) before the run asks the user. */
export const MAX_RECOVERIES = 3;
/** Extra snapshot polls when an action shows no visible effect yet
 *  (async handlers such as cart updates settle a moment later). */
const VERIFY_POLLS = 3;
const VERIFY_POLL_MS = 200;

/**
 * Adaptive navigate settle: poll getRoute() every 100ms until it matches
 * the target route, then add a short 120ms settle; capped at 900ms.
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

/** Timeout-named step errors only: the client 60s step timeout surfaces as
 *  the too-long copy, other network throws keep the reach-Milo copy. */
export function isScreenStepTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: unknown; message?: unknown; code?: unknown };
  if (candidate.name === 'TimeoutError') return true;
  if (typeof candidate.code === 'string' && /timeout/i.test(candidate.code)) return true;
  return typeof candidate.message === 'string' && /timed?\s*out|timeout/i.test(candidate.message);
}

function httpStatusOf(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

const NAVIGATE_ROUTES = new Set<string>(manifest.navigateRoutes);

function isAllowedRoute(route: string, snapshot: ScreenSnapshot): boolean {
  const clean = route.split('?')[0];
  if (NAVIGATE_ROUTES.has(clean)) return true;
  const match = /^\/orders\/([\w-]+)$/.exec(clean);
  return Boolean(match && snapshot.elements.some((el) => el.id === `orders:${match[1]}`));
}

function routeLabel(route: string, t: AgentDictionary): string {
  const clean = route.split('?')[0];
  if (clean === '/products') return t.screenProducts;
  if (clean === '/cart') return t.screenCart;
  if (clean === '/my-dairy') return t.screenMyDairy;
  if (clean === '/profile') return t.screenProfile;
  if (clean.startsWith('/orders/')) return t.screenOrder;
  return t.screenHome;
}

const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (_match, key: string) => values[key] ?? '');

/** A label is speakable unless it is a raw id (ids carry ':' / uuids). */
function speakableLabel(element: ScreenSnapshotElement | undefined): string | null {
  const label = element?.label?.trim();
  if (!label || label === element?.id || /[0-9a-f]{8}-[0-9a-f]{4}-/i.test(label) || /^[\w.-]+:[\w.:-]+$/.test(label)) return null;
  return label;
}

function defaultSay(decision: ScreenDecision, element: ScreenSnapshotElement | undefined, t: AgentDictionary): string {
  const label = speakableLabel(element);
  switch (decision.action) {
    case 'tap':
      return label ? fill(t.loopTapping, { label }) : t.loopTappingIt;
    case 'type':
      return label ? fill(t.loopTyping, { label }) : t.loopTypingIt;
    case 'clear':
      return label ? fill(t.loopClearing, { label }) : t.loopTypingIt;
    case 'submit':
      return t.loopSubmitting;
    case 'navigate':
      return fill(t.loopGoing, { screen: routeLabel(decision.route ?? '', t) });
    case 'back':
      return t.loopGoingBack;
    case 'scroll':
      return decision.direction === 'up' ? t.loopScrollUp : t.loopScrollDown;
    case 'scrollTo':
      return t.loopScrollTo;
    case 'ask':
      return t.loopAskDefault;
    case 'done':
      return t.doneShort;
  }
}

/** Model narration is shown only when it is plain language (no ids, no
 *  code-ish tokens); otherwise the localized default copy is used. */
function narrationFor(decision: ScreenDecision, element: ScreenSnapshotElement | undefined, t: AgentDictionary): string {
  const say = decision.say?.trim();
  if (say && !/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(say) && !/\b[\w-]+[:.][\w-]+[:.][\w:.-]+\b/.test(say)) return say;
  return defaultSay(decision, element, t);
}

function failureCopy(failure: ScreenRunFailure, t: AgentDictionary): string {
  switch (failure) {
    case 'timeout': return t.loopTimeout;
    case 'unparseable': return t.loopUnparseable;
    case 'model-unavailable': return t.loopModelDown;
    case 'unsafe': return t.loopUnsafe;
    case 'quota': return t.loopQuota;
    case 'unreachable': return t.loopUnreachable;
    case 'not-allowed': return t.loopNotAllowed;
    case 'not-found': return t.loopNotFound;
    case 'not-confirmed': return t.loopNotConfirmed;
    case 'not-finished': return t.loopNotFinished;
  }
}

/** Validate the wire decision (the server is trusted for policy, not for
 *  shape): anything malformed is null and handled as an invalid decision. */
export function normalizeDecision(raw: unknown): ScreenDecision | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.action !== 'string' || !ACTIONS.has(value.action)) return null;
  const str = (key: string, max: number) => (typeof value[key] === 'string' && (value[key] as string).length <= max ? (value[key] as string) : undefined);
  const decision: ScreenDecision = { action: value.action as ScreenAction };
  const targetId = str('targetId', 128);
  const text = str('text', 1000);
  const route = str('route', 128);
  const say = str('say', 300);
  const listId = str('listId', 128);
  const key = str('key', 128);
  if (targetId) decision.targetId = targetId;
  if (text !== undefined) decision.text = text;
  if (route) decision.route = route;
  if (say) decision.say = say;
  if (value.direction === 'up' || value.direction === 'down') decision.direction = value.direction;
  if (listId) decision.listId = listId;
  if (key) decision.key = key;
  if (typeof value.failure === 'string' && FAILURES.has(value.failure)) decision.failure = value.failure as ScreenFailure;
  return decision;
}

function planFor(decision: ScreenDecision, element: ScreenSnapshotElement, t: AgentDictionary): UiStep[] {
  const label = element.label;
  const narrate: UiStep = { kind: 'narrate', text: narrationFor(decision, element, t) };
  switch (decision.action) {
    case 'tap':
      // Real press: the tap step activates the element's own handler.
      return [narrate, { kind: 'tap', target: element.id, label, activate: true }];
    case 'type':
      return [
        narrate,
        { kind: 'highlight', target: element.id, label, settleMs: 120 },
        ...(element.hasFocus ? [{ kind: 'focus' as const, target: element.id, label }] : []),
        { kind: 'type', target: element.id, text: decision.text ?? '', label },
      ];
    case 'clear':
      return [narrate, { kind: 'highlight', target: element.id, label, settleMs: 120 }, { kind: 'clear', target: element.id, label }];
    case 'submit':
      return [narrate, { kind: 'submit', target: element.id, label }];
    default:
      return [narrate];
  }
}

/** How far (dp) a live rect may drift from its snapshot rect before the
 *  element is treated as a different/stale element. */
export const REVALIDATION_TOLERANCE_DP = 32;

export type RevalidationReason = 'target-missing' | 'route-changed' | 'off-screen' | 'element-moved';

export type RevalidationVerdict = { ok: true } | { ok: false; reason: RevalidationReason };

export interface RevalidationInput {
  element: ScreenSnapshotElement;
  liveFound: boolean;
  liveRoute?: string | null;
  liveRect: UiRect | null;
  snapshotRoute: string;
  currentRoute: string;
  windowSize?: WindowSize;
  toleranceDp?: number;
}

/**
 * Pure pre-execution check: is the element the model decided on still the
 * element on screen? Route checks are skipped only when the snapshot route
 * was unknown (startup edge).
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

/** What the user can see, minus geometry: an action "worked" when this
 *  changes (route, element set, labels, state, values, list positions). */
export function snapshotFingerprint(snapshot: ScreenSnapshot): string {
  const elements = snapshot.elements
    .map((el) => `${el.id}|${el.label}|${el.value ?? ''}|${el.state ? JSON.stringify(el.state) : ''}`)
    .sort()
    .join('\n');
  const lists = (snapshot.lists ?? [])
    .map((list) => `${list.listId}|${list.total ?? ''}|${list.visibleStart ?? ''}|${list.items.length}|${list.items[0]?.key ?? ''}`)
    .sort()
    .join('\n');
  return `${snapshot.route}\n${elements}\n${lists}`;
}

const COMPLETION_CLAIM = /\b(added|updated|changed|increased|decreased|removed|completed|saved|sent|set to|in your cart)\b/i;
/** Legacy server failure copies without a `failure` code (older servers). */
const LEGACY_SAFE_FAIL = /could not (continue that safely|reach the assistant|finish that|work out the next step)|that took too long/i;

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
  const t = agentStrings(opts.locale);
  // One controller for this run: the caller's signal AND every stop surface
  // (store.stop via setRunAbort) abort it, which aborts the HTTP request.
  const internal = new AbortController();
  const abortRun = () => internal.abort();
  if (opts.signal) {
    if (opts.signal.aborted) return { status: 'cancelled', history };
    opts.signal.addEventListener('abort', abortRun, { once: true });
  }
  const onAbort = () => { useAgentUiStore.getState().stop(); };
  internal.signal.addEventListener('abort', onAbort, { once: true });
  setRunAbort(abortRun);
  const stopSeqAtStart = getStopSeq();
  const stopped = () => internal.signal.aborted || getStopSeq() !== stopSeqAtStart;
  // Persistent working UI: AgentActionOverlay renders while `running` is
  // true; each plan ends (running=false) while the model thinks, so keep
  // running=true + narration + parked cursor across the whole loop.
  const persist = (say?: string, rect?: UiRect) => {
    if (stopped()) return;
    useAgentUiStore.setState((prev) => ({
      running: true,
      narration: say ?? (prev.narration || t.loopWorking),
      cursor: rect ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } : prev.cursor,
    }));
  };
  try {
    persist(t.loopLooking);
    return await runScreenLoop({ ...opts, signal: internal.signal }, history, maxSteps, t, persist, stopped);
  } finally {
    opts.signal?.removeEventListener('abort', abortRun);
    internal.signal.removeEventListener('abort', onAbort);
    clearRunAbort(abortRun);
    if (!stopped()) useAgentUiStore.setState({ running: false, narration: '', cursor: null, highlight: null });
  }
}

interface PendingVerification {
  index: number;
  targetId?: string;
  text?: string;
  fingerprint: string;
}

async function runScreenLoop(
  opts: {
    task: string;
    locale: string;
    getRoute: () => string;
    stepApi: ScreenStepApi;
    captureImage?: () => Promise<string | null>;
    signal: AbortSignal;
  },
  history: ScreenHistoryEntry[],
  maxSteps: number,
  t: AgentDictionary,
  persist: (say?: string, rect?: UiRect) => void,
  stopped: () => boolean,
): Promise<ScreenAgentResult> {
  const runPlan = (steps: UiStep[]) => useAgentUiStore.getState().runPlan(steps, { owner: 'screen-agent' });
  const runId = randomUUID();
  const runStart = history.length;
  const cancelled = (): ScreenAgentResult => ({ status: 'cancelled', history });
  const fail = (failure: ScreenRunFailure): ScreenAgentResult => ({ status: 'failed', failure, say: failureCopy(failure, t), history });
  let recoveries = 0;
  let doneRejections = 0;
  let pending: PendingVerification | null = null;
  const recover = (entry: ScreenHistoryEntry, failure: ScreenRunFailure): ScreenAgentResult | null => {
    history.push(entry);
    recoveries += 1;
    return recoveries >= MAX_RECOVERIES ? fail(failure) : null;
  };
  const markOk = (entry: ScreenHistoryEntry, fingerprint: string, extra: { targetId?: string; text?: string } = {}) => {
    history.push({ ...entry, result: 'ok' });
    pending = { index: history.length - 1, fingerprint, ...extra };
    recoveries = 0;
  };

  const opening = await runPlan([{ kind: 'narrate', text: t.loopLooking }]);
  if (opening.status === 'cancelled' || stopped()) return cancelled();
  persist(t.loopLooking);

  for (let step = 0; step < maxSteps; step += 1) {
    if (stopped()) return cancelled();
    persist();
    const capture = opts.captureImage ? opts.captureImage().catch(() => null) : Promise.resolve(null);
    let snapshot = await buildScreenSnapshot(opts.getRoute());
    // Verify the previous action produced a visible change. Async handlers
    // (cart writes, navigation) may need a moment: poll briefly first.
    if (pending) {
      const check: PendingVerification = pending;
      const effect = () => {
        if (check.targetId && check.text !== undefined) {
          const el = snapshot.elements.find((item) => item.id === check.targetId);
          if (el?.value !== undefined) return el.value === check.text;
        }
        return snapshotFingerprint(snapshot) !== check.fingerprint;
      };
      for (let poll = 0; poll < VERIFY_POLLS && !effect(); poll += 1) {
        await runPlan([{ kind: 'wait', ms: VERIFY_POLL_MS }]);
        if (stopped()) return cancelled();
        persist();
        snapshot = await buildScreenSnapshot(opts.getRoute());
      }
      const entry = history[check.index];
      if (entry) entry.result = effect() ? 'ok-verified' : 'no-effect';
      pending = null;
    }
    const capturedImage = await capture;
    if (stopped()) return cancelled();
    const fingerprint = snapshotFingerprint(snapshot);

    let raw: unknown;
    const request = {
      task: opts.task,
      locale: opts.locale,
      snapshot,
      // Server input cap is 20 entries.
      history: history.slice(-20),
      ...(capturedImage ? { imageBase64: capturedImage } : {}),
      runId,
      stepIndex: step,
      signal: opts.signal,
    };
    try {
      try {
        raw = await opts.stepApi(request);
      } catch (error) {
        // One transport retry for plain network failures (not timeouts,
        // aborts, or server answers — those are authoritative).
        if (stopped() || isScreenStepTimeoutError(error) || httpStatusOf(error) !== undefined) throw error;
        await runPlan([{ kind: 'wait', ms: 800 }]);
        if (stopped()) return cancelled();
        persist();
        raw = await opts.stepApi(request);
      }
    } catch (error) {
      if (stopped()) return cancelled();
      const status = httpStatusOf(error);
      if (status === 401 || status === 403) return fail('not-allowed');
      if (status === 429) return fail('quota');
      if (status === 503) return fail('model-unavailable');
      return fail(isScreenStepTimeoutError(error) ? 'timeout' : 'unreachable');
    }
    if (stopped()) return cancelled();

    const decision = normalizeDecision(raw);
    if (!decision) {
      const out = recover({ action: 'invalid', result: 'invalid-decision' }, 'unsafe');
      if (out) return out;
      continue;
    }
    if (decision.failure) return fail(decision.failure);
    if (decision.action === 'done' && !decision.failure && decision.say && LEGACY_SAFE_FAIL.test(decision.say)) {
      history.push({ action: 'done', result: 'failed: server' });
      return { status: 'failed', failure: 'unsafe', say: decision.say, history };
    }

    const element = decision.targetId ? snapshot.elements.find((el) => el.id === decision.targetId) : undefined;
    const drives = decision.action === 'tap' || decision.action === 'type' || decision.action === 'clear' || decision.action === 'submit';

    // Sensitive guard (defense in depth — the server enforces the same
    // deny-list): highlight the real button and hand control back. A
    // submit outside the allow-list (e.g. a message box) is a final
    // action too.
    if (drives && element && (element.kind === 'sensitive' || (decision.action === 'submit' && !isSubmitAllowed(element.id)))) {
      const label = speakableLabel(element) ?? t.loopThatButton;
      const say = fill(t.loopConfirmYourself, { label });
      const report = await runPlan([
        { kind: 'narrate', text: say },
        { kind: 'highlight', target: element.id, label: say },
        { kind: 'wait', ms: 350 },
      ]);
      history.push({ action: decision.action, targetId: element.id, result: 'awaiting-user' });
      if (report.status === 'cancelled' || stopped()) return cancelled();
      return { status: 'awaiting-user', say, history };
    }

    if (decision.action === 'navigate') {
      const route = decision.route ?? '';
      if (!isAllowedRoute(route, snapshot)) {
        const out = recover({ action: 'navigate', route, result: 'route-not-allowed' }, 'unsafe');
        if (out) return out;
        continue;
      }
      // The user may have navigated while the model was deciding: never
      // navigate from a stale view — loop back with the failure.
      if (snapshot.route && opts.getRoute() && opts.getRoute() !== snapshot.route) {
        history.push({ action: 'navigate', route, result: 'failed: route-changed' });
        continue;
      }
      const say = narrationFor(decision, undefined, t);
      const report = await runPlan([
        { kind: 'narrate', text: say },
        { kind: 'navigate', route, label: routeLabel(route, t) },
      ]);
      if (report.status === 'cancelled' || stopped()) return cancelled();
      persist(say);
      let settleCancelled = false;
      const settle = await waitForRouteSettle({
        route,
        getRoute: opts.getRoute,
        isAborted: () => stopped() || settleCancelled,
        delay: async (ms) => {
          const waited = await runPlan([{ kind: 'wait', ms }]);
          if (waited.status === 'cancelled') settleCancelled = true;
          else persist(say);
        },
      });
      if (settle === 'aborted' || settleCancelled || stopped()) return cancelled();
      history.push({ action: 'navigate', route, result: settle === 'matched' && report.status === 'completed' ? 'ok-verified' : 'failed: route-timeout' });
      if (settle === 'matched') recoveries = 0;
      continue;
    }

    if (decision.action === 'back') {
      const before = opts.getRoute();
      const say = narrationFor(decision, undefined, t);
      const report = await runPlan([{ kind: 'narrate', text: say }, { kind: 'back', label: say }]);
      if (report.status === 'cancelled' || stopped()) return cancelled();
      if (report.status !== 'completed') {
        const out = recover({ action: 'back', result: 'failed: back-unavailable' }, 'not-finished');
        if (out) return out;
        continue;
      }
      // Wait for the route to change (or a sheet to close) before re-looking.
      for (let elapsed = 0; elapsed < NAVIGATE_SETTLE_CAP_MS && opts.getRoute() === before; elapsed += NAVIGATE_POLL_MS) {
        await runPlan([{ kind: 'wait', ms: NAVIGATE_POLL_MS }]);
        if (stopped()) return cancelled();
        persist(say);
      }
      if (opts.getRoute() !== before) {
        history.push({ action: 'back', result: 'ok-verified' });
        recoveries = 0;
      } else {
        markOk({ action: 'back' }, fingerprint);
      }
      continue;
    }

    if (decision.action === 'scroll') {
      const dy = decision.direction === 'up' ? -SCREEN_SCROLL_DY : SCREEN_SCROLL_DY;
      const say = narrationFor(decision, undefined, t);
      const report = await runPlan([
        { kind: 'narrate', text: say },
        { kind: 'scroll', dy, label: say },
        { kind: 'wait', ms: 300 },
      ]);
      if (report.status === 'cancelled' || stopped()) return cancelled();
      if (report.status === 'completed') markOk({ action: 'scroll', ...(decision.direction ? { text: decision.direction } : {}) }, fingerprint);
      else {
        const out = recover({ action: 'scroll', result: report.error === 'scroll unsupported' ? 'unsupported' : 'failed' }, 'not-finished');
        if (out) return out;
      }
      continue;
    }

    if (decision.action === 'scrollTo') {
      const listId = decision.listId ?? '';
      const key = decision.key ?? '';
      const list = snapshot.lists?.find((item) => item.listId === listId);
      if (!list || !list.items.some((item) => item.key === key)) {
        const out = recover({ action: 'scrollTo', targetId: `${listId}:${key}`.slice(0, 128), result: 'target-missing' }, 'not-found');
        if (out) return out;
        continue;
      }
      const say = narrationFor(decision, undefined, t);
      const report = await runPlan([
        { kind: 'narrate', text: say },
        { kind: 'scrollTo', listId, key, label: say },
      ]);
      if (report.status === 'cancelled' || stopped()) return cancelled();
      if (report.status === 'completed') markOk({ action: 'scrollTo', targetId: `${listId}:${key}`.slice(0, 128) }, fingerprint);
      else {
        const out = recover({ action: 'scrollTo', targetId: `${listId}:${key}`.slice(0, 128), result: 'failed: scroll-to' }, 'not-found');
        if (out) return out;
      }
      continue;
    }

    if (decision.action === 'ask') {
      const say = decision.say?.trim() || t.loopAskDefault;
      const report = await runPlan([{ kind: 'narrate', text: say }]);
      history.push({ action: 'ask', ...(element ? { targetId: element.id } : {}), result: 'asked' });
      if (report.status === 'cancelled' || stopped()) return cancelled();
      return { status: 'asked', say, history };
    }

    if (decision.action === 'done') {
      const say = decision.say?.trim() || t.doneShort;
      // Honest done: a completion CLAIM needs at least one action in THIS
      // run whose effect was seen on screen. Inherited history from an
      // earlier run never counts. One re-prompt, then report plainly.
      const verified = history.slice(runStart).some((entry) => entry.result === 'ok-verified');
      const claim = COMPLETION_CLAIM.test(say) || say.toLowerCase() === t.doneShort.toLowerCase() || say.toLowerCase() === 'done.';
      if (claim && !verified) {
        doneRejections += 1;
        history.push({ action: 'done', result: 'failed: done-without-action' });
        if (doneRejections >= 2) return fail('not-confirmed');
        continue;
      }
      const report = await runPlan([{ kind: 'narrate', text: say }]);
      history.push({ action: 'done', result: 'ok' });
      if (report.status === 'cancelled' || stopped()) return cancelled();
      return { status: 'done', say, history };
    }

    // tap | type | clear | submit — element must exist in the fresh snapshot.
    if (!element) {
      const out = recover({ action: decision.action, targetId: decision.targetId, result: 'target-missing' }, 'not-found');
      if (out) return out;
      continue;
    }
    if (element.state?.disabled) {
      const out = recover({ action: decision.action, targetId: element.id, result: 'failed: disabled' }, 'not-finished');
      if (out) return out;
      continue;
    }
    const capable =
      (decision.action === 'tap' && element.hasActivate) ||
      ((decision.action === 'type' || decision.action === 'clear') && element.hasSetText) ||
      (decision.action === 'submit' && element.hasSubmit);
    if (!capable || (decision.action === 'type' && !decision.text?.trim())) {
      const out = recover({ action: decision.action, targetId: element.id, result: 'invalid-decision' }, 'not-finished');
      if (out) return out;
      continue;
    }
    // Pre-execution revalidation: the snapshot was taken seconds ago and
    // the screen may have moved since. On mismatch record the reason and
    // loop back — never activate a stale/moved/off-screen element.
    const verdict = await revalidateTarget(element, snapshot.route, opts.getRoute() ?? '');
    if (!verdict.ok) {
      const out = recover({
        action: decision.action,
        targetId: element.id,
        ...(decision.action === 'type' ? { text: decision.text } : {}),
        result: `failed: ${verdict.reason}`,
      }, 'not-found');
      if (out) return out;
      if (stopped()) return cancelled();
      continue;
    }
    const report = await runPlan(planFor(decision, element, t));
    if (report.status === 'cancelled' || stopped()) return cancelled();
    const entry: ScreenHistoryEntry = {
      action: decision.action,
      targetId: element.id,
      ...(decision.action === 'type' ? { text: decision.text } : {}),
    };
    if (report.status === 'completed') {
      markOk(entry, fingerprint, decision.action === 'type' ? { targetId: element.id, text: decision.text } : decision.action === 'clear' ? { targetId: element.id, text: '' } : {});
    } else {
      const out = recover({ ...entry, result: `failed: ${report.error === 'busy' ? 'busy' : 'step'}` }, 'not-finished');
      if (out) return out;
    }
    persist(undefined, element.rect);
  }

  return fail('not-finished');
}
