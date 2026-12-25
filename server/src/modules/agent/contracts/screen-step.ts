/**
 * Screen-step contract v2: the on-screen agent's one-step decision API.
 * The app sends a structured snapshot of the live screen; the server
 * returns ONE validated next visible action.
 */
export type ScreenAction =
  | 'tap'
  | 'type'
  | 'clear'
  | 'submit'
  | 'navigate'
  | 'back'
  | 'scroll'
  | 'scrollTo'
  | 'ask'
  | 'done';
export const SCREEN_ACTIONS: readonly ScreenAction[] = [
  'tap',
  'type',
  'clear',
  'submit',
  'navigate',
  'back',
  'scroll',
  'scrollTo',
  'ask',
  'done',
];
/** Machine-readable reason a `done` decision is a failure, not a success. */
export type ScreenFailure = 'timeout' | 'unparseable' | 'model-unavailable' | 'unsafe' | 'quota';
export const SCREEN_FAILURES: readonly ScreenFailure[] = [
  'timeout',
  'unparseable',
  'model-unavailable',
  'unsafe',
  'quota',
];
/** Whether a screenshot may reach the primary model (never the fallback). */
export type ScreenImageMode = 'off' | 'primary_only';
export const SCREEN_IMAGE_MODES: readonly ScreenImageMode[] = ['off', 'primary_only'];

export interface ScreenElementState {
  disabled?: boolean;
  selected?: boolean;
  checked?: boolean;
  expanded?: boolean;
  busy?: boolean;
}

export interface ScreenElementInput {
  id: string;
  label: string;
  kind: string;
  rect: { x: number; y: number; width: number; height: number };
  /** Registration stamp from the client (route current when the target
   *  registered). Optional for backward compatibility with older
   *  clients: when present it must equal the request route. */
  route?: string;
  hasActivate?: boolean;
  hasSetText?: boolean;
  hasSubmit?: boolean;
  hasFocus?: boolean;
  state?: ScreenElementState;
  /** Current text of an input (masked by the client when secret). */
  value?: string;
}

export interface ScreenListItem {
  key: string;
  label: string;
}

/** Summary of ALL items of a list, including off-screen ones. */
export interface ScreenListInput {
  listId: string;
  total?: number;
  visibleStart?: number;
  visibleEnd?: number;
  items: ScreenListItem[];
}

export interface ScreenSnapshotInput {
  route: string;
  elements: ScreenElementInput[];
  lists?: ScreenListInput[];
}

export interface ScreenHistoryEntry {
  action: string;
  targetId?: string;
  text?: string;
  route?: string;
  result?: string;
}

export interface ScreenStepInput {
  task: string;
  locale?: string;
  /** Client run id (uuid v4) grouping the steps of one task. */
  runId?: string;
  /** Zero-based step number inside the run. */
  stepIndex?: number;
  /** Optional JPEG screenshot (base64, no data-URI prefix) of the current
   *  screen, attached for visual verification only when the server image
   *  mode allows it. Actions still reference snapshot element ids. */
  imageBase64?: string;
  snapshot: ScreenSnapshotInput;
  history?: ScreenHistoryEntry[];
}

export interface ScreenDecision {
  action: ScreenAction;
  targetId?: string;
  text?: string;
  route?: string;
  say?: string;
  /** scroll only. */
  direction?: 'up' | 'down';
  /** scrollTo only. */
  listId?: string;
  key?: string;
  failure?: ScreenFailure;
}

export const SCREEN_STEP = Symbol('SCREEN_STEP');
export interface ScreenStepOperations {
  /**
   * Gated step: the same availability checks as chat (kill switch,
   * provider, `agent_enabled` flag, assistant consent), then the daily
   * screen-step quota, then one model decision. One row is recorded per
   * call that passes input validation.
   */
  step(userId: string, input: ScreenStepInput, signal?: AbortSignal): Promise<ScreenDecision>;
}
