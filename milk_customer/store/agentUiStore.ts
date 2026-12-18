import { useEffect } from 'react';
import { create } from 'zustand';
import { runUiPlan, type UiRect, type UiRunReport, type UiStep } from '@/src/agent/ui-runner';

export type { UiRect };

export interface AgentTarget {
  measure: () => Promise<UiRect | null>;
  setText?: (text: string) => void | Promise<void>;
  submit?: () => void | Promise<void>;
  activate?: () => void | Promise<void>;
  focus?: () => void | Promise<void>;
  /** Screen-agent snapshot metadata: human label + semantic kind
   *  ('tab' | 'input' | 'button' | 'product' | 'card' | 'screen' |
   *  'sensitive' | ...). Sensitive elements are never tapped by the agent. */
  meta?: { label?: string; kind?: string };
}

/** Live registry entries (for screen snapshots). */
export function listRegisteredTargets(): { id: string; target: AgentTarget }[] {
  return [...targets.entries()].map(([id, target]) => ({ id, target }));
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

const targets = new Map<string, AgentTarget>();
let currentSignal: { aborted: boolean } | null = null;
// Navigation is injected by AgentActionOverlay (mounted once in AuthGate)
// so this store never imports expo-router — screens registering targets
// stay loadable in tests and previews without the navigation runtime.
let navigateImpl: (route: string) => void = () => undefined;
export function setAgentNavigator(fn: (route: string) => void): void {
  navigateImpl = fn;
}

interface AgentUiState {
  running: boolean;
  narration: string;
  cursor: { x: number; y: number } | null;
  highlight: { rect: UiRect; label: string } | null;
  registerTarget: (id: string, target: AgentTarget) => () => void;
  runPlan: (steps: UiStep[]) => Promise<UiRunReport>;
  stop: () => void;
}

export const useAgentUiStore = create<AgentUiState>()((set, get) => ({
  running: false,
  narration: '',
  cursor: null,
  highlight: null,
  registerTarget: (id, target) => {
    targets.set(id, target);
    return () => {
      if (targets.get(id) === target) targets.delete(id);
    };
  },
  runPlan: async (steps) => {
    if (currentSignal) currentSignal.aborted = true;
    const signal = { aborted: false };
    currentSignal = signal;
    set({ running: true, narration: '', cursor: null, highlight: null });
    const report = await runUiPlan(
      steps,
      {
        navigate: (route) => { navigateImpl(route); },
        measure: async (id) => (await targets.get(id)?.measure().catch(() => null)) ?? null,
        moveCursor: (rect) => {
          if (signal.aborted || currentSignal !== signal) return;
          set({ cursor: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } });
        },
        setHighlight: (_target, rect) => {
          if (signal.aborted || currentSignal !== signal) return;
          set((state) => ({ highlight: rect ? { rect, label: state.narration } : null }));
        },
        focusTarget: async (id) => {
          const target = targets.get(id);
          if (!target?.focus) return false;
          await target.focus();
          return true;
        },
        setTargetText: async (id, text) => {
          const target = targets.get(id);
          if (!target?.setText) return false;
          await target.setText(text);
          return true;
        },
        submitTarget: async (id) => {
          const target = targets.get(id);
          if (!target?.submit) return false;
          await target.submit();
          return true;
        },
        activateTarget: async (id) => {
          const target = targets.get(id);
          if (!target?.activate) return false;
          await target.activate();
          return true;
        },
        narrate: (text) => {
          if (signal.aborted || currentSignal !== signal) return;
          set({ narration: text });
        },
        delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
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
    if (currentSignal) currentSignal.aborted = true;
    set({ running: false, narration: '', cursor: null, highlight: null });
  },
}));

/** Register a screen element as an agent target for its mounted lifetime. */
export function useAgentTarget(id: string, target: AgentTarget): void {
  const registerTarget = useAgentUiStore((state) => state.registerTarget);
  useEffect(() => (id ? registerTarget(id, target) : undefined));
}

/** Register one element under several ids (e.g. every variant of a tile). */
export function useAgentTargets(ids: string[], target: AgentTarget | ((id: string) => AgentTarget)): void {
  const registerTarget = useAgentUiStore((state) => state.registerTarget);
  useEffect(() => {
    const cleanups = ids.filter(Boolean).map((id) => registerTarget(id, typeof target === 'function' ? (target as (id: string) => AgentTarget)(id) : target));
    return () => { cleanups.forEach((cleanup) => cleanup()); };
  });
}
