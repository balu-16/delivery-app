/**
 * Visible in-app agent runner (Skydive/Comet-style, inside our own app).
 *
 * The agent performs tasks through the screens the user is looking at:
 * it navigates, focuses fields, types visibly character by character,
 * highlights targets, and taps — while a plain-language narration pill
 * explains each step. Double-tapping anywhere (or the Stop button)
 * cancels the run; the caller then decides whether to fall back to the
 * silent tool call or abort the underlying action entirely.
 *
 * The engine is pure and UI-agnostic: all screen effects go through
 * UiAdapters, so flows are unit-testable with fakes and fake timers.
 * Sensitive final steps (save address, send ticket, place order) are
 * never executed by a plan — plans end at a `pauseForUser` step and the
 * human taps the real button.
 */
export interface UiRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type UiStep =
  | { kind: 'navigate'; route: string; label: string }
  | { kind: 'focus'; target: string; label: string }
  | { kind: 'type'; target: string; text: string; label: string }
  | { kind: 'submit'; target: string; label: string }
  | { kind: 'highlight'; target: string; label: string; settleMs?: number }
  | { kind: 'tap'; target: string; label: string; activate?: boolean }
  | { kind: 'clear'; target: string; label: string }
  | { kind: 'back'; label: string }
  | { kind: 'scroll'; dy: number; label?: string }
  | { kind: 'scrollTo'; listId: string; key: string; label?: string }
  | { kind: 'wait'; ms: number; label?: string }
  | { kind: 'narrate'; text: string }
  | { kind: 'pauseForUser'; target?: string; text: string };

export interface UiAdapters {
  navigate(route: string): void | Promise<void>;
  measure(target: string): Promise<UiRect | null>;
  moveCursor(rect: UiRect): void;
  setHighlight(target: string, rect: UiRect | null): void;
  focusTarget(target: string): boolean | Promise<boolean>;
  setTargetText(target: string, text: string): boolean | Promise<boolean>;
  submitTarget(target: string): boolean | Promise<boolean>;
  activateTarget(target: string): boolean | Promise<boolean>;
  /** Real list scroll when a screen scroller is registered; absent/false
   *  means unsupported — the scroll step fails honestly, never fake-ok. */
  scrollBy?(dy: number): boolean | Promise<boolean>;
  /** Bring a registered list item on screen (scroll-to-item); false = unsupported. */
  scrollToKey?(listId: string, key: string): boolean | Promise<boolean>;
  /** Pop one screen (router.back); false when there is nothing to go back to. */
  back?(): boolean | Promise<boolean>;
  narrate(text: string): void;
  delay(ms: number): Promise<void>;
}

export interface UiRunReport {
  status: 'completed' | 'cancelled' | 'failed';
  completedSteps: number;
  failedStep?: number;
  error?: string;
}

export interface UiRunSignal {
  aborted: boolean;
}

const DEFAULT_CHAR_DELAY_MS = 28;
const DEFAULT_SETTLE_MS = 250;

async function measureOrThrow(adapters: UiAdapters, target: string): Promise<UiRect> {
  const rect = await adapters.measure(target);
  if (!rect) throw new Error(`target not found: ${target}`);
  return rect;
}

export async function runUiPlan(
  steps: UiStep[],
  adapters: UiAdapters,
  signal: UiRunSignal,
  opts: { charDelayMs?: number } = {},
): Promise<UiRunReport> {
  const charDelayMs = opts.charDelayMs ?? DEFAULT_CHAR_DELAY_MS;
  for (let i = 0; i < steps.length; i += 1) {
    if (signal.aborted) return { status: 'cancelled', completedSteps: i };
    const step = steps[i];
    try {
      const label = 'label' in step ? step.label : step.kind === 'narrate' ? step.text : step.kind === 'pauseForUser' ? step.text : undefined;
      if (label) adapters.narrate(label);
      switch (step.kind) {
        case 'navigate':
          await adapters.navigate(step.route);
          await adapters.delay(650);
          break;
        case 'focus':
          if (!(await adapters.focusTarget(step.target))) throw new Error(`target not focusable: ${step.target}`);
          await adapters.delay(120);
          break;
        case 'type': {
          let current = '';
          for (const ch of step.text) {
            if (signal.aborted) return { status: 'cancelled', completedSteps: i };
            current += ch;
            if (!(await adapters.setTargetText(step.target, current))) throw new Error(`target not typable: ${step.target}`);
            await adapters.delay(charDelayMs);
          }
          break;
        }
        case 'clear':
          if (!(await adapters.setTargetText(step.target, ''))) throw new Error(`target not clearable: ${step.target}`);
          await adapters.delay(120);
          break;
        case 'back': {
          const went = adapters.back ? await adapters.back() : false;
          if (!went) throw new Error('back unsupported');
          await adapters.delay(300);
          break;
        }
        case 'submit':
          if (!(await adapters.submitTarget(step.target))) throw new Error(`target not submittable: ${step.target}`);
          await adapters.delay(200);
          break;
        case 'highlight': {
          const rect = await measureOrThrow(adapters, step.target);
          adapters.moveCursor(rect);
          adapters.setHighlight(step.target, rect);
          await adapters.delay(step.settleMs ?? DEFAULT_SETTLE_MS);
          break;
        }
        case 'tap': {
          const rect = await measureOrThrow(adapters, step.target);
          adapters.moveCursor(rect);
          adapters.setHighlight(step.target, rect);
          await adapters.delay(120);
          if (signal.aborted) return { status: 'cancelled', completedSteps: i };
          if (step.activate && !(await adapters.activateTarget(step.target))) {
            throw new Error(`target not tappable: ${step.target}`);
          }
          await adapters.delay(150);
          break;
        }
        case 'scroll': {
          const scrolled = adapters.scrollBy ? await adapters.scrollBy(step.dy) : false;
          if (!scrolled) throw new Error('scroll unsupported');
          break;
        }
        case 'scrollTo': {
          const found = adapters.scrollToKey ? await adapters.scrollToKey(step.listId, step.key) : false;
          if (!found) throw new Error('scroll-to unsupported');
          await adapters.delay(350);
          break;
        }
        case 'wait':
          await adapters.delay(step.ms);
          break;
        case 'narrate':
          await adapters.delay(120);
          break;
        case 'pauseForUser': {
          // End of plan: highlight the real button if it can be measured,
          // then hand control back to the human. Never auto-activates.
          if (step.target) {
            let rect: UiRect | null = null;
            try {
              rect = await adapters.measure(step.target);
            } catch {
              rect = null;
            }
            if (signal.aborted) return { status: 'cancelled', completedSteps: i };
            if (rect) {
              adapters.moveCursor(rect);
              adapters.setHighlight(step.target, rect);
            }
          }
          return { status: 'completed', completedSteps: i + 1 };
        }
      }
    } catch (error) {
      return {
        status: 'failed',
        completedSteps: i,
        failedStep: i,
        error: error instanceof Error ? error.message : 'step failed',
      };
    }
    if (signal.aborted) return { status: 'cancelled', completedSteps: i + 1 };
  }
  return { status: 'completed', completedSteps: steps.length };
}
