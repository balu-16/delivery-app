/**
 * A small fake app for screen-agent scenario tests: screens are functions
 * that describe their registered elements (real ids from the app), the
 * registry/route stamping/navigation/back/scroll are the REAL store, and the
 * model is a deterministic policy that decides from each snapshot it gets.
 */
import {
  registerAgentList,
  resetAgentRegistry,
  setAgentBack,
  setAgentNavigator,
  setAgentRoute,
  setAgentScroller,
  useAgentUiStore,
  type AgentElementState,
  type AgentListItem,
} from '../../store/agentUiStore';
import type { ScreenSnapshot } from '../../src/agent/screen-snapshot';

export interface FakeElement {
  id: string;
  label: string;
  kind?: string;
  /** Vertical position; >= 2000 means scrolled off screen. */
  y?: number;
  activate?: () => void;
  setText?: (text: string) => void;
  submit?: () => void;
  value?: string;
  state?: AgentElementState;
}
export interface FakeList {
  listId: string;
  items: AgentListItem[];
  /** Bring this key on screen (the screen re-renders afterwards). */
  scrollToKey?: (key: string) => boolean;
}
export type FakeScreen = (app: FakeApp) => { elements: FakeElement[]; lists?: FakeList[] };

export class FakeApp {
  route: string;
  stack: string[] = [];
  /** Every visible effect, in order (taps, typing, navigation, scrolls). */
  log: string[] = [];
  state: Record<string, unknown> = {};
  private cleanups: (() => void)[] = [];
  constructor(private screens: Record<string, FakeScreen>, start = '/home') {
    this.route = start;
    setAgentNavigator((route) => this.go(route));
    setAgentBack(() => this.back());
    setAgentScroller({ scrollBy: (dy) => { this.log.push(`scroll:${dy > 0 ? 'down' : 'up'}`); this.scrolled = (this.scrolled ?? 0) + dy; this.render(); } });
    this.go(start, false);
  }
  scrolled = 0;
  go(route: string, push = true): void {
    if (push) this.stack.push(this.route);
    this.route = route.split('?')[0]!;
    this.log.push(`route:${this.route}`);
    this.render();
  }
  back(): boolean {
    const previous = this.stack.pop();
    if (!previous) return false;
    this.route = previous;
    this.log.push(`back:${previous}`);
    this.render();
    return true;
  }
  /** Re-register the current screen (call after state changes). */
  render(): void {
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups = [];
    setAgentRoute(this.route);
    const screenKey = Object.keys(this.screens).find((key) => key === this.route || (key.includes('[') && new RegExp(`^${key.replace(/\[[^/]+\]/g, '[^/]+')}$`).test(this.route)));
    const screen = screenKey ? this.screens[screenKey]!(this) : { elements: [] };
    for (const el of screen.elements) {
      const y = el.y ?? 200;
      this.cleanups.push(useAgentUiStore.getState().registerTarget(el.id, {
        measure: async () => ({ x: 20, y, width: 200, height: 44 }),
        ...(el.activate ? { activate: () => { this.log.push(`tap:${el.id}`); el.activate!(); } } : {}),
        ...(el.setText ? { setText: (text: string) => { el.setText!(text); } } : {}),
        ...(el.submit ? { submit: () => { this.log.push(`submit:${el.id}`); el.submit!(); } } : {}),
        meta: { label: el.label, ...(el.kind ? { kind: el.kind } : {}), ...(el.value !== undefined ? { value: el.value } : {}), ...(el.state ? { state: el.state } : {}) },
      }));
    }
    for (const list of screen.lists ?? []) {
      this.cleanups.push(registerAgentList(list.listId, {
        items: list.items,
        scrollToKey: (key) => {
          const ok = list.scrollToKey?.(key) ?? false;
          if (ok) { this.log.push(`scrollTo:${list.listId}:${key}`); this.render(); }
          return ok;
        },
      }));
    }
  }
  dispose(): void {
    useAgentUiStore.getState().stop();
    for (const cleanup of this.cleanups) cleanup();
    resetAgentRegistry();
    setAgentRoute(null);
    useAgentUiStore.setState({ running: false, narration: '', cursor: null, highlight: null });
  }
}

/** Element helpers for policies. */
export const has = (snapshot: ScreenSnapshot, id: string) => snapshot.elements.some((el) => el.id === id);
export const el = (snapshot: ScreenSnapshot, id: string) => snapshot.elements.find((item) => item.id === id);
