import { createContext, createElement, useContext, useEffect, useRef, type ReactNode } from 'react';
import { create } from 'zustand';
import { runUiPlan, type UiRect, type UiRunReport, type UiStep } from '@/src/agent/ui-runner';

export type { UiRect };

/** Live UI state an element exposes to the screen agent (contract v2). */
export interface AgentElementState {
  disabled?: boolean;
  selected?: boolean;
  checked?: boolean;
  expanded?: boolean;
  busy?: boolean;
}

export interface AgentTarget {
  measure: () => Promise<UiRect | null>;
  setText?: (text: string) => void | Promise<void>;
  submit?: () => void | Promise<void>;
  activate?: () => void | Promise<void>;
  focus?: () => void | Promise<void>;
  /** Screen-agent snapshot metadata: human label, semantic kind
   *  ('tab' | 'input' | 'button' | 'product' | 'card' | 'screen' |
   *  'sensitive' | ...), live state, and the current value of inputs.
   *  Sensitive elements are never driven by the agent. `secure` masks the
   *  value (passwords, codes) so it never leaves the device. */
  meta?: { label?: string; kind?: string; state?: AgentElementState; value?: string; secure?: boolean };
  /** Global UI (the tab bar) that is visible on several routes: listed
   *  routes replace the registration route stamp. */
  routes?: readonly string[];
  /** Overlay shown above whatever screen is current (permission prompt,
   *  confirmation dialog): belongs to every route. */
  anyRoute?: boolean;
  /** Part of a sheet, dialog or prompt drawn ABOVE the screen. While any
   *  overlay element is on screen, the snapshot lists only overlay
   *  elements — the covered screen cannot be touched by a human either. */
  overlay?: boolean;
}

/** Marks every target registered by descendants as overlay content. */
const AgentOverlayContext = createContext(false);
export function AgentOverlayLayer({ active = true, children }: { active?: boolean; children?: ReactNode }) {
  return createElement(AgentOverlayContext.Provider, { value: active }, children);
}

/**
 * Route stamped on a registration: the route current at registration
 * time (`null` when registered before route tracking was known — the
 * startup edge). Re-registration under a new route replaces the stamp,
 * which is what makes a retained pager sibling's stale entries drop out
 * of snapshots for the route that is actually showing.
 */
export interface RegisteredTarget {
  id: string;
  target: AgentTarget;
  route: string | null;
}

type TargetEntry = { target: AgentTarget; route: string | null };
/** True when the entry belongs to the route (its stamp, or a declared route). */
function onRoute(entry: TargetEntry, route: string | null): boolean {
  if (entry.target.anyRoute) return true;
  if (entry.target.routes) return route !== null && entry.target.routes.includes(route);
  return entry.route === route;
}
/** The entry an id means right now: the one on the current route, else the
 *  most recent. Several screens may legitimately register the same id
 *  (e.g. 'header.back' on stacked pages) without overwriting each other. */
function resolveEntry(id: string): TargetEntry | undefined {
  const list = targets.get(id);
  if (!list?.length) return undefined;
  for (let i = list.length - 1; i >= 0; i -= 1) if (onRoute(list[i]!, currentRoute)) return list[i];
  return list[list.length - 1];
}
const asRegistered = (id: string, entry: TargetEntry): RegisteredTarget => ({
  id,
  target: entry.target,
  // Global targets report the route they are on now.
  route: (entry.target.anyRoute || (entry.target.routes && currentRoute && entry.target.routes.includes(currentRoute))) && currentRoute ? currentRoute : entry.route,
});

/** Live registry entries (for screen snapshots), each with its stamp.
 *  One entry per id: the one on the current route when several exist. */
export function listRegisteredTargets(): RegisteredTarget[] {
  const out: RegisteredTarget[] = [];
  for (const id of targets.keys()) {
    const entry = resolveEntry(id);
    if (entry) out.push(asRegistered(id, entry));
  }
  return out;
}

/** Re-resolve one live registry entry (pre-execution revalidation). */
export function getRegisteredTarget(id: string): RegisteredTarget | undefined {
  const entry = resolveEntry(id);
  return entry ? asRegistered(id, entry) : undefined;
}

/** Measure any RN host node (View/TextInput/Pressable ref) on screen. */
export function measureNode(node: unknown): Promise<UiRect | null> {
  return new Promise((resolve) => {
    const candidate = node as { measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void } | null;
    if (!candidate || typeof candidate.measureInWindow !== 'function') {
      resolve(null);
      return;
    }
    try {
      candidate.measureInWindow((x, y, width, height) => resolve({ x, y, width, height }));
    } catch {
      resolve(null);
    }
  });
}

const targets = new Map<string, TargetEntry[]>();

/** A plan's cancellation token. `wake` lets stop() end a pending wait at once. */
interface PlanSignal { aborted: boolean; owner: string; wake?: () => void }
let currentSignal: PlanSignal | null = null;

// Current route for registration stamps. Fed from VoiceOverlay's existing
// pathname tracking (the run host) — deliberately not a second router
// subscription.
let currentRoute: string | null = null;
export function setAgentRoute(route: string | null | undefined): void {
  currentRoute = route ? route : null;
}
export function getAgentRoute(): string | null {
  return currentRoute;
}
// Navigation is injected by AgentActionOverlay (mounted once in AuthGate)
// so this store never imports expo-router — screens registering targets
// stay loadable in tests and previews without the navigation runtime.
let navigateImpl: (route: string) => void = () => undefined;
export function setAgentNavigator(fn: (route: string) => void): void {
  navigateImpl = fn;
}
let backImpl: () => boolean = () => false;
/** Injected `router.back()` (returns false when the stack cannot pop). */
export function setAgentBack(fn: () => boolean): void {
  backImpl = fn;
}

// Stop wiring: the active screen-agent run registers how to abort itself
// (its AbortController), so EVERY stop surface — Stop button, double-tap,
// Android back, cow — cancels the in-flight model request too, not only
// the visible plan. stopSeq lets a run detect a user stop explicitly
// instead of inferring it from `running` flips.
let runAbort: (() => void) | null = null;
let stopSeq = 0;
export function setRunAbort(fn: (() => void) | null): void {
  runAbort = fn;
}
/** Clear the run-abort hook only if it is still this run's (a newer run
 *  may already have registered its own). */
export function clearRunAbort(fn: () => void): void {
  if (runAbort === fn) runAbort = null;
}
export function getStopSeq(): number {
  return stopSeq;
}

// Screen-level scroller registry: each list screen registers a
// scrollBy(dy) backed by its list ref + last known offset, stamped with
// the route it belongs to. The loop scrolls the CURRENT route's scroller,
// so a screen stacked underneath (or a retained pager sibling) is never
// driven, and popping back finds the underlying screen's scroller intact.
export interface AgentScroller {
  scrollBy(dy: number): void | Promise<void>;
}
const scrollers = new Map<AgentScroller, string | null>();
let manualScroller: AgentScroller | null = null;
/** Route-agnostic scroller (tests / legacy callers); route-stamped
 *  registrations from useAgentScroller take precedence. */
export function setAgentScroller(scroller: AgentScroller | null): void {
  manualScroller = scroller;
}
export function getAgentScroller(): AgentScroller | null {
  let match: AgentScroller | null = null;
  for (const [scroller, route] of scrollers) if (route === currentRoute) match = scroller;
  return match ?? manualScroller;
}

/** A list the agent can read in full (including off-screen items) and
 *  scroll to an item of (contract v2 `snapshot.lists`). */
export interface AgentListItem { key: string; label: string }
export interface AgentList {
  items: AgentListItem[];
  /** Total items when more exist than are loaded (server pagination). */
  total?: number;
  /** Index range currently on screen, when the list knows it. */
  visibleStart?: number;
  visibleEnd?: number;
  /** Bring the item with this key on screen; resolve false when not found. */
  scrollToKey?: (key: string) => boolean | Promise<boolean>;
}
const lists = new Map<string, { list: AgentList; route: string | null }>();
export interface RegisteredList { listId: string; list: AgentList; route: string | null }
/** Register a list outside React (stamped with the current route). */
export function registerAgentList(listId: string, list: AgentList): () => void {
  const entry = { list, route: currentRoute };
  lists.set(listId, entry);
  return () => { if (lists.get(listId) === entry) lists.delete(listId); };
}
export function listRegisteredLists(): RegisteredList[] {
  return [...lists.entries()].map(([listId, entry]) => ({ listId, list: entry.list, route: entry.route }));
}

function warnDuplicate(id: string, existing: TargetEntry[] | undefined, route: string | null): void {
  if (typeof __DEV__ === 'undefined' || !__DEV__) return;
  if (existing?.some((entry) => !entry.target.routes && !entry.target.anyRoute && entry.route === route)) {
    // Two live elements claiming one id on the same screen: the agent would
    // drive whichever registered last. Ids must be unique per screen.
    console.warn(`[agent] duplicate target id "${id}" on ${route ?? 'unknown route'}`);
  }
}

interface AgentUiState {
  running: boolean;
  /** True for the frame a screenshot is taken: the overlay renders
   *  transparent so Milo's own dot/pill/glow never reach the model. */
  concealed: boolean;
  narration: string;
  cursor: { x: number; y: number } | null;
  highlight: { rect: UiRect; label: string } | null;
  /** Register under `route` (default: the current route). */
  registerTarget: (id: string, target: AgentTarget, route?: string | null) => () => void;
  /** Run a visible plan. A plan from the same owner pre-empts the previous
   *  one; a different owner's active plan makes this call fail as 'busy'
   *  (plans never silently cancel each other across owners). */
  runPlan: (steps: UiStep[], opts?: { owner?: string }) => Promise<UiRunReport>;
  stop: () => void;
}

export const useAgentUiStore = create<AgentUiState>()((set) => ({
  running: false,
  concealed: false,
  narration: '',
  cursor: null,
  highlight: null,
  registerTarget: (id, target, route) => {
    const stamp = route === undefined ? currentRoute : route;
    const list = targets.get(id) ?? [];
    warnDuplicate(id, list, stamp);
    const entry: TargetEntry = { target, route: stamp };
    list.push(entry);
    targets.set(id, list);
    return () => {
      const current = targets.get(id);
      if (!current) return;
      const index = current.indexOf(entry);
      if (index >= 0) current.splice(index, 1);
      if (!current.length) targets.delete(id);
    };
  },
  runPlan: async (steps, opts) => {
    const owner = opts?.owner ?? 'default';
    if (currentSignal && !currentSignal.aborted && currentSignal.owner !== owner) {
      return { status: 'failed', completedSteps: 0, failedStep: 0, error: 'busy' };
    }
    if (currentSignal) {
      currentSignal.aborted = true;
      currentSignal.wake?.();
    }
    const signal: PlanSignal = { aborted: false, owner };
    currentSignal = signal;
    set({ running: true, narration: '', cursor: null, highlight: null });
    const report = await runUiPlan(
      steps,
      {
        navigate: (route) => { navigateImpl(route); },
        back: () => backImpl(),
        measure: async (id) => (await resolveEntry(id)?.target.measure().catch(() => null)) ?? null,
        moveCursor: (rect) => {
          if (signal.aborted || currentSignal !== signal) return;
          set({ cursor: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } });
        },
        setHighlight: (_target, rect) => {
          if (signal.aborted || currentSignal !== signal) return;
          set((state) => ({ highlight: rect ? { rect, label: state.narration } : null }));
        },
        focusTarget: async (id) => {
          const target = resolveEntry(id)?.target;
          if (!target?.focus) return false;
          await target.focus();
          return true;
        },
        setTargetText: async (id, text) => {
          const target = resolveEntry(id)?.target;
          if (!target?.setText) return false;
          await target.setText(text);
          return true;
        },
        submitTarget: async (id) => {
          const target = resolveEntry(id)?.target;
          if (!target?.submit) return false;
          await target.submit();
          return true;
        },
        activateTarget: async (id) => {
          const target = resolveEntry(id)?.target;
          if (!target?.activate) return false;
          await target.activate();
          return true;
        },
        scrollBy: async (dy) => {
          const scroller = getAgentScroller();
          if (!scroller) return false;
          try {
            await scroller.scrollBy(dy);
            return true;
          } catch {
            return false;
          }
        },
        scrollToKey: async (listId, key) => {
          const entry = lists.get(listId);
          if (!entry?.list.scrollToKey) return false;
          try {
            return Boolean(await entry.list.scrollToKey(key));
          } catch {
            return false;
          }
        },
        narrate: (text) => {
          if (signal.aborted || currentSignal !== signal) return;
          set({ narration: text });
        },
        // Abortable wait: stop() wakes it immediately, so no wait (ask
        // pause, settle poll, typing) can delay a stop.
        delay: (ms) => new Promise<void>((resolve) => {
          if (signal.aborted) { resolve(); return; }
          const timer = setTimeout(() => { signal.wake = undefined; resolve(); }, ms);
          signal.wake = () => { clearTimeout(timer); signal.wake = undefined; resolve(); };
        }),
      },
      signal,
    );
    if (currentSignal === signal) {
      currentSignal = null;
      set({ running: false, narration: '', cursor: null, highlight: null });
    }
    return report;
  },
  stop: () => {
    stopSeq += 1;
    if (currentSignal) {
      currentSignal.aborted = true;
      currentSignal.wake?.();
    }
    const abort = runAbort;
    runAbort = null;
    try { abort?.(); } catch { /* already aborted */ }
    set({ running: false, narration: '', cursor: null, highlight: null });
  },
}));

/** Register a screen element as an agent target for its mounted lifetime.
 *  The route stamp is taken when the id first registers and kept across
 *  re-renders: a screen that stays mounted underneath another (retained
 *  tab scene, earlier stack page) never re-stamps itself onto the screen
 *  the user is looking at. */
export function useAgentTarget(id: string, target: AgentTarget): void {
  const registerTarget = useAgentUiStore((state) => state.registerTarget);
  const inOverlay = useContext(AgentOverlayContext);
  const stamp = useRef<{ id: string; route: string | null } | null>(null);
  useEffect(() => {
    if (!id) { stamp.current = null; return undefined; }
    if (stamp.current?.id !== id) stamp.current = { id, route: currentRoute };
    return registerTarget(id, inOverlay && target.overlay === undefined ? { ...target, overlay: true } : target, stamp.current.route);
  });
}

/** Register one element under several ids (e.g. every variant of a tile). */
export function useAgentTargets(ids: string[], target: AgentTarget | ((id: string) => AgentTarget)): void {
  const registerTarget = useAgentUiStore((state) => state.registerTarget);
  const inOverlay = useContext(AgentOverlayContext);
  const stamps = useRef(new Map<string, string | null>());
  useEffect(() => {
    const live = ids.filter(Boolean);
    for (const id of [...stamps.current.keys()]) if (!live.includes(id)) stamps.current.delete(id);
    const cleanups = live.map((id) => {
      if (!stamps.current.has(id)) stamps.current.set(id, currentRoute);
      const resolved = typeof target === 'function' ? (target as (id: string) => AgentTarget)(id) : target;
      return registerTarget(id, inOverlay && resolved.overlay === undefined ? { ...resolved, overlay: true } : resolved, stamps.current.get(id) ?? null);
    });
    return () => { cleanups.forEach((cleanup) => cleanup()); };
  });
}

/** Register this screen's list scroller while the screen is active.
 *  Cleanup clears only if this registration is still current, so a
 *  sibling scene registering later is never wiped by an older cleanup. */
export function useAgentScroller(active: boolean, scrollBy: (dy: number) => void): void {
  useEffect(() => {
    if (!active) return undefined;
    const scroller: AgentScroller = { scrollBy };
    scrollers.set(scroller, currentRoute);
    return () => { scrollers.delete(scroller); };
  }, [active, scrollBy]);
}

/** Expose a list's items (including off-screen ones) to the agent while the
 *  screen is active, so it can find an item and scroll it on screen. */
export function useAgentList(listId: string, active: boolean, list: AgentList): void {
  const entryRef = useRef<{ list: AgentList; route: string | null } | null>(null);
  // Contents refresh every render; the route stamp is taken once when the
  // list becomes active, so a retained pager scene re-rendering under
  // another route never leaks its list into that route's snapshot.
  useEffect(() => {
    if (entryRef.current) entryRef.current.list = list;
  });
  useEffect(() => {
    if (!active || !listId) return undefined;
    const entry = { list, route: currentRoute };
    entryRef.current = entry;
    lists.set(listId, entry);
    return () => {
      if (lists.get(listId) === entry) lists.delete(listId);
      if (entryRef.current === entry) entryRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listId, active]);
}

/** Test helper: forget every registration (targets, lists, scroller). */
export function resetAgentRegistry(): void {
  targets.clear();
  lists.clear();
  scrollers.clear();
  manualScroller = null;
  runAbort = null;
}
