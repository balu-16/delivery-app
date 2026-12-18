import type { AgentLocale } from './types';

export type VoiceState = 'idle' | 'standby' | 'waking' | 'listening' | 'thinking' | 'speaking' | 'error';

export interface VoiceRecognizerPort {
  start(lang: string): void;
  stop(): void;
}

export interface VoiceSpeakerPort {
  speak(text: string, lang: string, onDone: () => void, onError?: (error?: unknown) => void): void;
  stop(): void;
}

export interface VoiceControllerDeps {
  recognizer: VoiceRecognizerPort;
  speaker: VoiceSpeakerPort;
  locale: AgentLocale;
  onSend: (text: string) => void;
  onState?: (state: VoiceState, interim: string) => void;
  maxNoSpeechRestarts?: number;
  greeting?: string | (() => string);
  wakeWords?: string[];
  /** VX7: rotating spoken fillers while the agent thinks (no dead silence). */
  thinkingFillers?: string[] | (() => string[]);
}

export const DEFAULT_WAKE_WORDS = ['milo', 'mallow', 'milow', 'mylo', 'mellow', 'meelo', 'millo', 'melow', 'మిలో', 'మైలో', 'मिलो', 'माइलो'];
/** VX8-3: bias strings fed to the recognizer (Android EXTRA_BIASING_STRINGS /
 *  iOS contextualStrings) so "Milo" is preferred in every app locale. */
export const WAKE_BIAS_STRINGS = ['Hey Milo', 'Milo', 'Hey Mylo', 'Mylo', 'Hey Mallow', 'Mallow', 'मिलो', 'हे मिलो', 'మిలో', 'హే మిలో'];
const DEFAULT_MAX_NO_SPEECH_RESTARTS = 5;
/** VX8-3: RMS/volume instrumentation bounds (volumechange value range). */
export const LEVEL_MIN = -2;
export const LEVEL_MAX = 10;

const VOWELS = new Set([...'aeiouy']);
function collapseDoubles(token: string): string {
  return [...token].filter((ch, i, arr) => ch !== arr[i - 1]).join('');
}
export function editDistance(a: string, b: string): number {
  const left = [...a];
  const right = [...b];
  let prev = Array.from({ length: right.length + 1 }, (_, j) => j);
  for (let i = 1; i <= left.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= right.length; j += 1) {
      cur[j] = Math.min(
        prev[j]! + 1,
        cur[j - 1]! + 1,
        prev[j - 1]! + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[right.length]!;
}
/**
 * VX8-3 fuzzy wake token: recognizer mishearings of "Milo" are near-misses —
 * a doubled letter (millo), a vowel swap (melo/molo), a dropped/added vowel
 * or w/h (milow/mylo, already aliased). One edit is accepted only when the
 * edit touches a vowel or w/h (or the token is non-Latin script, where a
 * single vowel-sign edit is the typical mishearing) — so a consonant swap
 * like "milk" (the app's commonest word) or "pile" can never false-wake.
 */
export function isFuzzyWakeToken(token: string, wakeToken: string): boolean {
  if (token === wakeToken) return true;
  const t = collapseDoubles(token);
  const w = collapseDoubles(wakeToken);
  if (t === w) return true;
  if ([...w].length < 4) return false;
  if (editDistance(t, w) !== 1) return false;
  const latin = /^[0-9a-z]+$/i.test(t) && /^[0-9a-z]+$/i.test(w);
  if (!latin) return true;
  // Find the single edit: substitution (both vowels, or w/h involved) or
  // insertion/deletion of a vowel/w/h character.
  const tl = [...t];
  const wl = [...w];
  if (tl.length === wl.length) {
    const at = tl.findIndex((ch, i) => ch !== wl[i]);
    if (at === -1) return false;
    const a = tl[at];
    const b = wl[at];
    // VX8 audit: substitutions must be vowel<->vowel only. Allowing w/h
    // substitutions made "hello" fuzzy-match "meelo" — waking on hello.
    return VOWELS.has(a) && VOWELS.has(b);
  }
  const [shorter, longer] = tl.length < wl.length ? [tl, wl] : [wl, tl];
  let i = 0;
  while (i < shorter.length && shorter[i] === longer[i]) i += 1;
  const extra = longer[i];
  return extra !== undefined && (VOWELS.has(extra) || extra === 'w' || extra === 'h');
}

export function speechLocaleFor(locale: AgentLocale): string {
  if (locale === 'hi') return 'hi-IN';
  if (locale === 'te') return 'te-IN';
  return 'en-IN';
}

/** VX7-C: make model text speakable — strip markdown/table/list markup,
 *  emoji and symbols, and phrase currency as words ("45 rupees").
 *  Applied to completed sentences only (never raw stream deltas). */
export function sanitizeSpeakable(text: string): string {
  let out = text;
  out = out.replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, '');
  out = out.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  out = out.replace(/(\*\*|__)(.*?)\1/g, '$2').replace(/[*_`#]/g, '');
  out = out.replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, '');
  out = out.replace(/\s*\|\s*/g, ', ');  out = out.replace(/×/g, ' x ');
  out = out.replace(/(?:₹|Rs\.?)\s*(\d[\d,]*)(?:\.(\d{1,2}))?/gi, (_m, whole: string, frac?: string) => {
    const rupees = whole.replace(/,/g, '');
    const paise = frac ? Number(frac.padEnd(2, '0')) : 0;
    return paise > 0 ? `${rupees} rupees ${paise} paise` : `${rupees} rupees`;
  });
  out = out.replace(/[\u{1F000}-\u{1FAFF}\u2600-\u27BF]/gu, '');
  return out.replace(/\s+/g, ' ').trim();
}

export function splitSpeakable(text: string, remainder = ''): { sentences: string[]; remainder: string } {
  const full = remainder + text;
  const sentences: string[] = [];
  let start = 0;
  for (let i = 0; i < full.length; i += 1) {
    const ch = full[i];
    // VX7-C: a newline ends a speakable unit even without punctuation
    // (multi-line lists previously became one unpunctuated tail blob).
    if (ch === '\n') {
      const sentence = sanitizeSpeakable(full.slice(start, i));
      if (sentence) sentences.push(sentence);
      start = i + 1;
      continue;
    }
    if (ch !== '.' && ch !== '!' && ch !== '?' && ch !== '।') continue;
    // VX7-C: never split a decimal like 45.50.
    if (ch === '.' && /\d/.test(full[i - 1] ?? '') && /\d/.test(full[i + 1] ?? '')) continue;
    const sentence = sanitizeSpeakable(full.slice(start, i + 1));
    if (sentence) sentences.push(sentence);
    start = i + 1;
  }
  return { sentences, remainder: full.slice(start) };
}

function normalizeTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^0-9a-z\u0c00-\u0c7f\u0900-\u097f\s]/gi, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

export function detectWake(text: string, wakeWords: string[] = DEFAULT_WAKE_WORDS): { wake: boolean; remainder: string } {
  const tokens = normalizeTokens(text);
  // VX8-3: exact pass first (aliases included) so a real "Milo" anywhere
  // wins its true position; fuzzy pass second for recognizer near-misses,
  // bounded to early/short utterances so mid-sentence lookalikes in
  // continuous standby chatter cannot false-wake. The fuzzy pass also
  // tries joined adjacent pairs ("my low" -> "mylo", "hey milo" split
  // as "hey my lo" -> "mylo" at the pair).
  for (const fuzzy of [false, true]) {
    let bestIndex = -1;
    let bestLength = 0;
    const consider = (index: number, length: number) => {
      if (bestIndex === -1 || index < bestIndex || (index === bestIndex && length > bestLength)) {
        bestIndex = index;
        bestLength = length;
      }
    };
    for (const word of wakeWords) {
      const wordTokens = normalizeTokens(word);
      if (!wordTokens.length) continue;
      for (let i = 0; i + wordTokens.length <= tokens.length; i += 1) {
        if (fuzzy && i > 3 && tokens.length > 4) continue;
        const hit = wordTokens.every((token, offset) => fuzzy
          ? isFuzzyWakeToken(tokens[i + offset], token)
          : tokens[i + offset] === token);
        if (hit) consider(i, wordTokens.length);
      }
      if (fuzzy && wordTokens.length === 1) {
        // Joined pairs ("my low" -> "mylow" ~ "mylo") match fuzzily but
        // only in very short utterances, or right after a leading
        // hey/he/ok in a short command — ordinary phrases like
        // "my low fat milk" or "the my low fat milk" must not wake.
        for (let i = 0; i + 1 < tokens.length; i += 1) {
          if (!isFuzzyWakeToken(tokens[i] + tokens[i + 1], wordTokens[0])) continue;
          const heyLike =
            i === 1 && tokens.length <= 5 && ['hey', 'he', 'ok'].includes(tokens[0]!);
          if (tokens.length <= 3 || heyLike) consider(i, 2);
        }
      }
    }
    if (bestIndex !== -1) {
      return { wake: true, remainder: tokens.slice(bestIndex + bestLength).join(' ') };
    }
  }
  return { wake: false, remainder: tokens.join(' ') };
}

export const DEFAULT_MILO_GREETING = 'Hey {name}, how are you? What can I do for you today?';
export const DEFAULT_MILO_GREETING_NO_NAME = 'Hey there, how are you? What can I do for you today?';

/** First usable name token from a profile name: control chars stripped, capped at 40 chars. */
export function firstNameFor(profileName?: string | null): string {
  if (!profileName) return '';
  const cleaned = profileName.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  const first = cleaned.split(/\s+/)[0] ?? '';
  return first.slice(0, 40).trimEnd();
}

/** The "Hey Milo" greeting, personalised with the user's first name when known. */
export function miloGreetingFor(
  profileName?: string | null,
  template: string = DEFAULT_MILO_GREETING,
  noNameTemplate: string = DEFAULT_MILO_GREETING_NO_NAME,
): string {
  const first = firstNameFor(profileName);
  if (!first) return noNameTemplate;
  return template.includes('{name}') ? template.replace('{name}', first) : template;
}

export interface OrbVisual {
  /** Orb risen from the bottom fingerprint spot (false = tiny resting dot). */
  risen: boolean;
  /** Muted presentation (idle dot, error orb). */
  dimmed: boolean;
  orbitDurationMs: number | null;
  pulseDurationMs: number | null;
  breatheDurationMs: number | null;
  breatheScale: number;
}

/**
 * Single source of truth for how the orb presents each voice state:
 * standby/idle rest as a tiny warm dot at the bottom; waking rises it;
 * listening breathes slowly with soft pulses; thinking orbits fast with
 * no pulse; speaking pulses quickly; error stays risen but still/dimmed.
 */
export function orbVisualFor(state: VoiceState): OrbVisual {
  switch (state) {
    case 'waking':
      return { risen: true, dimmed: false, orbitDurationMs: 2600, pulseDurationMs: 1500, breatheDurationMs: 420, breatheScale: 1.16 };
    case 'listening':
      return { risen: true, dimmed: false, orbitDurationMs: 4200, pulseDurationMs: 2200, breatheDurationMs: 950, breatheScale: 1.08 };
    case 'thinking':
      return { risen: true, dimmed: false, orbitDurationMs: 1400, pulseDurationMs: null, breatheDurationMs: 950, breatheScale: 1.06 };
    case 'speaking':
      return { risen: true, dimmed: false, orbitDurationMs: 2600, pulseDurationMs: 1500, breatheDurationMs: 420, breatheScale: 1.16 };
    case 'error':
      return { risen: true, dimmed: true, orbitDurationMs: null, pulseDurationMs: null, breatheDurationMs: null, breatheScale: 1 };
    case 'standby':
      return { risen: false, dimmed: true, orbitDurationMs: null, pulseDurationMs: null, breatheDurationMs: null, breatheScale: 1 };
    default:
      return { risen: false, dimmed: true, orbitDurationMs: null, pulseDurationMs: null, breatheDurationMs: null, breatheScale: 1 };
  }
}

export type OrbPressAction = 'toggle' | 'wake' | 'interrupt' | 'stop';

/** What a tap on the orb should do for the current voice state. */
export function orbPressAction(state: VoiceState, active: boolean): OrbPressAction {
  if (!active) return 'toggle';
  if (state === 'standby') return 'wake';
  if (state === 'waking' || state === 'speaking' || state === 'thinking') return 'interrupt';
  return 'stop';
}

/**
 * Hands-free turn-taking conversation over the existing text agent:
 * standby (wake word) -> waking (greeting) -> listening -> thinking
 * (agent streams text back) -> speaking sentences as they complete ->
 * listening again, until stop() is called.
 */
export class VoiceConversationController {
  private currentState: VoiceState = 'idle';
  private activeFlag = false;
  private readonly lang: string;
  private readonly maxNoSpeechRestarts: number;
  private readonly wakeWords: string[];
  private queue: string[] = [];
  private buffer = '';
  private speakingCurrent = false;
  private speakToken = 0;
  private turnCompleteFlag = false;
  private greetingPendingText: string | null = null;
  private noSpeechRestarts = 0;
  private greetingTimer: ReturnType<typeof setTimeout> | null = null;
  private speakTimer: ReturnType<typeof setTimeout> | null = null;
  private errorTimer: ReturnType<typeof setTimeout> | null = null;
  private errorRestarts = 0;
  /** VX8-3 audit fix: timestamps of recent fast restarts (5s window) so an
   *  instantly-failing recognizer cannot spin the 0ms path forever — past
   *  the cap the normal backoff takes over. Deliberately NOT reset on
   *  start-ack: ack-then-instant-error cycles must still accumulate. */
  private fastRestartStreak: number[] = [];
  /** ERROR_CLIENT backoff count: ack-then-instant-client-error cycles must
   *  accumulate across acks, or standby spins start→ack→error forever.
   *  Count-based (not time-windowed): a 15s window let the streak expire
   *  mid-backoff and collapse the sustained 15s cap back to 1s. Reset only
   *  on proven recognizer health (wake/user speech) or a fresh session. */
  private clientErrorCount = 0;
  /** Timestamp of the last client error; a >60s healthy gap decays the count. */
  private clientErrorLastAt = 0;
  /** True while a client-error settle restart is scheduled; a stale ack
   *  arriving during the settle must not cancel the pending restart. */
  private clientSettlePending = false;
  /** One-shot flag: device TTS failed; UIs consume it to show a text fallback notice. */
  private ttsErrorPending = false;
  /** Level flag: TTS is currently failing; cleared by the next successful utterance. */
  private ttsErrorActive = false;
  private lastInterim = '';
  // VX7: standby wake reliability — start-ack tracking, single-flight
  // restart coalescing (Kotlin emits error+end pairs per session death),
  // interim salvage, and a standby watchdog against silently-skipped starts.
  private sessionLive = false;
  private restartPending = false;
  private interimWakeTimer: ReturnType<typeof setTimeout> | null = null;
  private standbyWatchdog: ReturnType<typeof setInterval> | null = null;
  private lastInterimAlternatives: string[] = [];
  /** Ack time of the current/last recognizer session. A session that
   *  stayed live >=4s proves recognizer health and resets the client-
   *  error streak, so standby cannot get pinned at maximum settle. */
  private sessionLiveAt = 0;
  /** Last startRecognizerNow time — watchdog grace so a start whose ack
   *  is merely in flight is not double-started by the next tick. */
  private lastStartAt = 0;
  /** Short final heard while `thinking` (user kept talking after a
   *  mid-sentence pause). Flushed into dispatch on entering listening
   *  so continuations ("…add" → "milk") are never dropped. */
  private pendingUserText = '';
  /** Wake-on-interim with a command remainder ("hey milo add…"): hold the
   *  greeting/dispatch 700ms so one-breath commands aren't clipped. */
  private wakePendingRemainder = '';
  private wakePendingTimer: ReturnType<typeof setTimeout> | null = null;
  private lastDispatchAt = 0;
  private thinkingFillerTimer: ReturnType<typeof setTimeout> | null = null;
  private thinkingFillerIndex = 0;
  private readonly diagnosticsLog: string[] = [];
  private readonly diagnosticsStartedAt = Date.now();
  // VX8-3: input-level (RMS/volumechange) instrumentation for on-device
  // "mic hears nothing" diagnosis — last/peak level + sample count.
  private lastLevel: number | null = null;
  private peakLevel: number | null = null;
  private levelSamples = 0;
  private returnToListeningAfterSpeak = false;

  constructor(private readonly deps: VoiceControllerDeps) {
    this.lang = speechLocaleFor(deps.locale);
    this.maxNoSpeechRestarts = deps.maxNoSpeechRestarts ?? DEFAULT_MAX_NO_SPEECH_RESTARTS;
    this.wakeWords = deps.wakeWords ?? DEFAULT_WAKE_WORDS;
  }

  get state(): VoiceState { return this.currentState; }
  get active(): boolean { return this.activeFlag; }

  start(): void {
    if (this.activeFlag) return;
    this.activeFlag = true;
    this.noSpeechRestarts = 0;
    this.clientErrorCount = 0;
    this.pendingUserText = '';
    this.lastInterim = '';
    this.sessionLiveAt = 0;
    this.ttsErrorPending = false;
    this.ttsErrorActive = false;
    this.enterListening();
  }

  startStandby(): void {
    if (this.activeFlag) return;
    this.activeFlag = true;
    this.noSpeechRestarts = 0;
    this.errorRestarts = 0;
    this.clientErrorCount = 0;
    this.ttsErrorPending = false;
    this.ttsErrorActive = false;
    this.lastInterim = '';
    this.lastInterimAlternatives = [];
    this.pendingUserText = '';
    this.sessionLiveAt = 0;
    this.setState('standby');
    this.startRecognizerNow();
    this.startStandbyWatchdog();
  }

  /** VX7: native start acknowledgement — the session is really live.
   *  Resets the transient-error budget (activity proves health). */
  handleRecognizerStarted(): void {
    this.sessionLive = true;
    if (this.clientSettlePending) {
      // Stale ack for the session we deliberately stopped before a
      // client-error settle: it must not cancel the scheduled restart.
      this.diag('ack-during-client-settle');
      return;
    }
    this.restartPending = false;
    this.errorRestarts = 0;
    // Healthy-session decay: a session that lived >=4s since the last ack
    // proves the recognizer is cycling normally — clear the client-error
    // streak instead of pinning standby at the maximum settle delay.
    const now = Date.now();
    if (this.sessionLiveAt && now - this.sessionLiveAt >= 4000) this.clientErrorCount = 0;
    this.sessionLiveAt = now;
    if (this.errorTimer) { clearTimeout(this.errorTimer); this.errorTimer = null; }
    this.diag('ack');
  }

  /** VX7: compact on-device voice event log for support screenshots.
   *  VX8-3: suffix carries the RMS level summary (last/peak) so a silent
   *  mic is distinguishable from a dead recognizer in one screenshot. */
  getDiagnostics(): string {
    const base = this.diagnosticsLog.slice(-8).join(' · ');
    const rms = this.levelSamples > 0 && this.lastLevel !== null && this.peakLevel !== null
      ? `rms:${this.lastLevel.toFixed(1)} pk:${this.peakLevel.toFixed(1)} n:${this.levelSamples}`
      : 'rms:--';
    return base ? `${base} · ${rms}` : rms;
  }

  /** VX8-3: raw level stats for overlays/tests (nulls before any sample). */
  getLevelStats(): { last: number | null; peak: number | null; samples: number } {
    return { last: this.lastLevel, peak: this.peakLevel, samples: this.levelSamples };
  }

  /** One-shot TTS-failure notice for UIs: true exactly once per failure. */
  takeTtsErrorNotice(): boolean {
    const pending = this.ttsErrorPending;
    this.ttsErrorPending = false;
    return pending;
  }

  /** Level view for UIs: TTS is currently failing (cleared by next success). */
  hasTtsError(): boolean {
    return this.ttsErrorActive;
  }

  /** VX8-3: volumechange sample from the native port (nominal range
   *  LEVEL_MIN..LEVEL_MAX; below 0 is inaudible). Throttled diag logging
   *  (first sample + every 25th ≈ every 2.5s at 100ms cadence). */
  handleVolumeLevel(value: number): void {
    if (!this.activeFlag || !Number.isFinite(value)) return;
    const clamped = Math.max(LEVEL_MIN, Math.min(LEVEL_MAX, value));
    this.lastLevel = clamped;
    this.peakLevel = this.peakLevel === null ? clamped : Math.max(this.peakLevel, clamped);
    this.levelSamples += 1;
    if (this.levelSamples === 1 || this.levelSamples % 25 === 0) this.diag(`rms:${clamped.toFixed(1)}`);
  }

  private diag(event: string): void {
    const secs = Math.max(0, Math.round((Date.now() - this.diagnosticsStartedAt) / 1000));
    this.diagnosticsLog.push(`${secs}s ${event}`);
    if (this.diagnosticsLog.length > 24) this.diagnosticsLog.splice(0, this.diagnosticsLog.length - 24);
  }

  private startRecognizerNow(): void {
    if (!this.activeFlag) return;
    this.sessionLive = false;
    this.lastStartAt = Date.now();
    // VX8-3: peak is per-session so the overlay shows this session's level.
    this.peakLevel = null;
    this.diag('start');
    this.deps.recognizer.start(this.lang);
  }

  private startStandbyWatchdog(): void {
    if (this.standbyWatchdog) clearInterval(this.standbyWatchdog);
    this.standbyWatchdog = setInterval(() => {
      // VX7/VX8-3: a silently-skipped native start (generation-superseded
      // post) leaves standby believing the mic is live. Reconcile every
      // 1500ms (was 4s — too slow to notice a dead wake listener).
      if (this.activeFlag && this.currentState === 'standby' && !this.sessionLive && !this.restartPending && Date.now() - this.lastStartAt > 1000) {
        this.diag('watchdog-restart');
        this.startRecognizerNow();
      }
    }, 1000);
    // VX7: unref where supported (node/jest) so an abandoned controller
    // never keeps the host process alive; RN timer ids have no unref.
    (this.standbyWatchdog as unknown as { unref?: () => void }).unref?.();
  }

  private clearInterimWakeTimer(): void {
    if (this.interimWakeTimer) { clearTimeout(this.interimWakeTimer); this.interimWakeTimer = null; }
  }

  private resolveThinkingFillers(): string[] {
    const fillers = this.deps.thinkingFillers;
    if (!fillers) return [];
    const list = typeof fillers === 'function' ? fillers() : fillers;
    return list.filter(item => item?.trim());
  }

  private armThinkingFiller(): void {
    this.clearThinkingFiller();
    if (!this.resolveThinkingFillers().length) return;
    this.thinkingFillerTimer = setTimeout(() => {
      this.thinkingFillerTimer = null;
      if (!this.activeFlag || this.currentState !== 'thinking' || this.speakingCurrent || this.queue.length) return;
      const list = this.resolveThinkingFillers();
      if (!list.length) return;
      const phrase = list[this.thinkingFillerIndex++ % list.length];
      this.diag('filler');
      this.queue.push(sanitizeSpeakable(phrase));
      this.pump();
    }, 1200);
  }

  private clearThinkingFiller(): void {
    if (this.thinkingFillerTimer) { clearTimeout(this.thinkingFillerTimer); this.thinkingFillerTimer = null; }
  }

  private armInterimWakeTimer(): void {
    this.clearInterimWakeTimer();
    this.interimWakeTimer = setTimeout(() => {
      this.interimWakeTimer = null;
      if (!this.activeFlag || this.currentState !== 'standby') return;
      // VX7: stable interim wake phrase (no newer interim for 900ms) —
      // wake when the device never finalizes short utterances.
      if (this.tryWakeFromCandidates([this.lastInterim, ...this.lastInterimAlternatives], 'interim-stable')) {
        return;
      }
    }, 900);
  }

  private tryWakeFromCandidates(candidates: string[], via: string): boolean {
    for (const candidate of candidates) {
      if (!candidate) continue;
      const { wake, remainder } = detectWake(candidate, this.wakeWords);
      if (wake) {
        this.clearInterimWakeTimer();
        this.diag(`wake:${via}`);
        // A revised interim that shrinks back to bare "Hey Milo" must not
        // discard an armed command remainder — keep the grace armed.
        if (via === 'interim' && !remainder && this.wakePendingTimer) return true;
        if (via === 'interim' && remainder) {
          // One-breath command still arriving: keep the mic live 700ms so
          // the tail ("…add milk") is captured, then dispatch the latest
          // remainder. Bare "Hey Milo" (empty remainder) wakes instantly.
          this.wakePendingRemainder = remainder;
          if (this.wakePendingTimer) clearTimeout(this.wakePendingTimer);
          this.wakePendingTimer = setTimeout(() => {
            this.wakePendingTimer = null;
            const pendingRemainder = this.wakePendingRemainder;
            this.wakePendingRemainder = '';
            if (this.activeFlag && this.currentState === 'standby') this.beginGreeting(pendingRemainder);
          }, 700);
          (this.wakePendingTimer as unknown as { unref?: () => void }).unref?.();
          return true;
        }
        this.beginGreeting(remainder);
        return true;
      }
    }
    return false;
  }

  /**
   * VX4/VX5: begin a conversation in place from idle/standby — greeting is
   * spoken but never blocks: pending text dispatches (or listening starts)
   * on greeting completion OR a 2.5s watchdog, whichever comes first.
   */
  beginConversation(pendingText = ''): void {
    if (this.currentState !== 'idle' && this.currentState !== 'standby') return;
    this.activeFlag = true;
    this.beginGreeting(pendingText);
  }

  wake(): void {
    if (this.currentState !== 'standby') return;
    this.beginConversation('');
  }

  stop(): void {
    this.speakToken += 1;
    this.clearVoiceTimers();
    this.returnToListeningAfterSpeak = false;
    this.errorRestarts = 0;
    this.clientErrorCount = 0;
    this.ttsErrorPending = false;
    this.ttsErrorActive = false;
    this.lastInterim = '';
    this.lastInterimAlternatives = [];
    this.pendingUserText = '';
    this.sessionLiveAt = 0;
    this.sessionLive = false;
    this.activeFlag = false;
    this.queue = [];
    this.buffer = '';
    this.greetingPendingText = null;
    this.turnCompleteFlag = false;
    this.speakingCurrent = false;
    this.deps.recognizer.stop();
    this.deps.speaker.stop();
    this.setState('idle');
  }

  handleResult(text: string, isFinal: boolean, alternatives?: string[]): void {
    if (!this.activeFlag) return;
    this.sessionLive = true;
    if (this.currentState === 'standby') {
      // VX7: interims are KEPT (short wake phrases often arrive interim-only
      // on real devices) and wake is checked across ALL recognition
      // alternatives — results[0] frequently ranks "mallow" above "Milo".
      this.errorRestarts = 0;
      if (!isFinal) {
        this.lastInterim = text;
        this.lastInterimAlternatives = alternatives ?? [];
        // VX8-3: wake on EVERY interim (all alternatives) — devices often
        // never finalize short wake phrases, and waiting for a stable
        // interim or a final missed wakes outright. The stable-interim
        // timer stays as a salvage path for alternatives-only hits.
        if (this.tryWakeFromCandidates([text, ...(alternatives ?? [])], 'interim')) return;
        this.armInterimWakeTimer();
        return;
      }
      this.clearInterimWakeTimer();
      if (this.wakePendingTimer) {
        // Final landed inside the one-breath grace window: dispatch the
        // freshest remainder (or pending + final tail) right away.
        clearTimeout(this.wakePendingTimer);
        this.wakePendingTimer = null;
        const armedRemainder = this.wakePendingRemainder;
        this.wakePendingRemainder = '';
        const detected = detectWake(text, this.wakeWords);
        if (detected.wake) {
          // Bare final after an armed command: keep the armed remainder
          // instead of discarding it for an empty dispatch.
          this.beginGreeting(detected.remainder || armedRemainder);
        } else {
          // Segmented finals may repeat/overlap the armed prefix
          // ("add" + "add milk", "add milk" + "milk") — merge on the
          // largest word overlap instead of duplicating words.
          const armedWords = armedRemainder.split(/\s+/).filter(Boolean);
          const tailWords = detected.remainder.split(/\s+/).filter(Boolean);
          const armedText = armedWords.join(' ');
          const tailText = tailWords.join(' ');
          let merged: string;
          if (tailText && (armedText === tailText || armedText.startsWith(`${tailText} `))) {
            // Segmented final repeats only the armed prefix ("add") —
            // the armed text already contains it.
            merged = armedText;
          } else if (armedText && tailText.startsWith(`${armedText} `)) {
            merged = tailText;
          } else {
            let overlap = 0;
            for (let k = Math.min(armedWords.length, tailWords.length); k >= 1; k -= 1) {
              if (armedWords.slice(-k).join(' ') === tailWords.slice(0, k).join(' ')) { overlap = k; break; }
            }
            merged = overlap > 0
              ? [...armedWords, ...tailWords.slice(overlap)].join(' ')
              : `${armedRemainder} ${detected.remainder}`.trim();
          }
          this.beginGreeting(merged || detected.remainder);
        }
        return;
      }
      if (this.tryWakeFromCandidates([text, ...(alternatives ?? [])], 'final')) return;
      this.lastInterim = '';
      this.lastInterimAlternatives = [];
      return;
    }
    if (this.currentState === 'thinking') {
      // Mic stays live while thinking (see dispatchUserText): buffer SHORT
      // finals so a user who paused mid-sentence ("can I add" … "milk")
      // continues the same turn instead of being dropped. While TTS is
      // sounding the recognizer would hear Milo itself — drop those.
      if (this.speakingCurrent || this.queue.length) return;
      if (!isFinal) {
        this.lastInterim = text;
        this.errorRestarts = 0;
        return;
      }
      const continued = text.trim();
      if (continued && continued.split(/\s+/).length <= 8 && Date.now() - this.lastDispatchAt <= 20000) {
        const joined = this.pendingUserText ? `${this.pendingUserText} ${continued}` : continued;
        if (joined.length <= 120) this.pendingUserText = joined;
      }
      return;
    }
    if (this.currentState !== 'listening') return;
    if (!isFinal) {
      this.lastInterim = text;
      this.errorRestarts = 0;
      this.deps.onState?.('listening', text);
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) {
      // Empty final: the session may have ended without an end event —
      // restart instead of breathing "listening" with a dead mic.
      this.startRecognizerNow();
      return;
    }
    this.dispatchUserText(trimmed);
  }

  handleAgentDelta(text: string): void {
    if (!this.activeFlag) return;
    if (this.currentState !== 'thinking' && this.currentState !== 'speaking') return;
    const { sentences, remainder } = splitSpeakable(text, this.buffer);
    this.buffer = remainder;
    if (sentences.length) {
      this.clearThinkingFiller();
      this.queue.push(...sentences);
    } else if (this.currentState === 'thinking' && !this.speakingCurrent && !this.queue.length) {
      // Partial delta queued nothing speakable: keep the silence covered
      // by re-arming the filler instead of disarming it permanently.
      this.armThinkingFiller();
    }
    this.pump();
  }

  handleAgentTurnComplete(): void {
    if (!this.activeFlag) return;
    if (this.currentState !== 'thinking' && this.currentState !== 'speaking' && this.currentState !== 'waking') return;
    this.clearThinkingFiller();
    this.turnCompleteFlag = true;
    const tail = this.buffer.trim();
    this.buffer = '';
    const spokenTail = sanitizeSpeakable(tail);
    if (spokenTail && this.currentState !== 'waking') this.queue.push(spokenTail);
    if (!this.speakingCurrent && this.queue.length) this.pump();
    else if (!this.speakingCurrent && !this.queue.length) this.enterListening();
  }

  interrupt(): void {
    if (!this.activeFlag) return;
    if (this.currentState !== 'speaking' && this.currentState !== 'waking' && this.currentState !== 'thinking') return;
    this.queue = [];
    this.buffer = '';
    this.turnCompleteFlag = false;
    this.greetingPendingText = null;
    this.pendingUserText = '';
    this.lastInterim = '';
    this.speakingCurrent = false;
    this.speakToken += 1;
    this.clearVoiceTimers();
    this.returnToListeningAfterSpeak = false;
    this.deps.speaker.stop();
    this.enterListening();
  }

  handleRecognizerEnd(): void {
    if (!this.activeFlag) return;
    this.sessionLive = false;
    this.diag('end');
    if (this.currentState === 'standby') {
      // VX7: salvage a wake phrase that only ever arrived as interim
      // (short utterances often end via nomatch/no-speech with no final).
      if (this.tryWakeFromCandidates([this.lastInterim, ...this.lastInterimAlternatives], 'salvage')) return;
      this.lastInterim = '';
      this.lastInterimAlternatives = [];
      // Single-flight: an error backoff restart is already scheduled —
      // the Kotlin error+end pair must not double-start (destroying the
      // pending session) or defeat the backoff.
      if (this.restartPending) return;
      this.startRecognizerNow();
      return;
    }
    if (
      this.currentState === 'thinking' &&
      !this.speakingCurrent && !this.queue.length
    ) {
      // Session ended on un-finalized interim speech while thinking:
      // salvage a short continuation into the pending buffer (appended
      // even when a final is already buffered), then revive the mic so
      // later speech in this turn is still heard (classic-mode native
      // ends the session on every final).
      const interim = this.lastInterim.trim();
      this.lastInterim = '';
      if (interim && interim.split(/\s+/).length <= 8 && Date.now() - this.lastDispatchAt <= 20000) {
        const joined = this.pendingUserText ? `${this.pendingUserText} ${interim}` : interim;
        if (joined.length <= 120) this.pendingUserText = joined;
      }
      if (this.activeFlag && !this.restartPending) this.startRecognizerNow();
      return;
    }
    if (this.currentState !== 'listening') return;
    // VX4: session ended with un-finalized interim speech — dispatch it
    // instead of discarding what the user just said.
    const interim = this.lastInterim.trim();
    this.lastInterim = '';
    this.lastInterimAlternatives = [];
    if (interim) { this.dispatchUserText(interim); return; }
    if (this.restartPending) return;
    this.noSpeechRestarts += 1;
    if (this.noSpeechRestarts > this.maxNoSpeechRestarts) {
      this.activeFlag = false;
      this.clearVoiceTimers();
      this.setState('error');
      return;
    }
    this.startRecognizerNow();
  }

  handleRecognizerError(code?: string): void {
    if (!this.activeFlag) return;
    // VX4: transient recognizer errors (busy/network/audio service blips)
    // restart with backoff instead of killing the session forever. Only
    // permission/language terminal codes — and legacy bare calls with no
    // code — go to the error state.
    const terminal = ['not-allowed', 'permission-denied', 'service-not-allowed', 'language-not-supported', 'language-unavailable'].includes(code ?? '');
    this.sessionLive = false;
    this.diag(`err:${code ?? 'bare'}`);
    if (terminal && code) this.diag(`gate:${code}`);
    // VX8-3: no-speech class errors are the recognizer asking to be
    // restarted, not failures — restart on the next tick (single-flight
    // via restartPending) instead of the exponential backoff below, which
    // left standby/listening deaf for 600ms–5s after every quiet pause.
    const fastRestart = ['no-speech', 'speech-timeout', 'nomatch'].includes(code ?? '');
    const nowMs = Date.now();
    this.fastRestartStreak = this.fastRestartStreak.filter((t) => nowMs - t < 5000);
    if (code === 'client') {
      // Android ERROR_CLIENT: the recognizer was started while a previous
      // session was still tearing down (or the service rejected the start).
      // It is never terminal and must never spin: a stray client error while
      // TTS is sounding (recognizer already stopped) is ignored outright,
      // and in standby/listening restarts wait out an escalating settle
      // delay — the streak survives start-acks, so ack→instant-error
      // cycles back off instead of churning every second.
      if (this.currentState === 'speaking' || this.currentState === 'thinking' || this.currentState === 'waking') {
        this.diag('err:client-ignored-active');
        return;
      }
      if ((this.currentState === 'standby' || this.currentState === 'listening') && !this.restartPending) {
        if (this.clientErrorLastAt > 0 && nowMs - this.clientErrorLastAt > 60000) this.clientErrorCount = 0;
        this.clientErrorLastAt = nowMs;
        this.clientErrorCount += 1;
        // Capped at 3s: wake reliability beats churn protection — a 15s
        // settle left standby deaf through repeated "Hey Milo" calls.
        const delay = this.clientErrorCount <= 1 ? 1000 : this.clientErrorCount === 2 ? 2000 : 3000;
        this.diag(`client-streak:${this.clientErrorCount}`);
        this.deps.recognizer.stop();
        this.restartPending = true;
        this.clientSettlePending = true;
        if (this.errorTimer) clearTimeout(this.errorTimer);
        this.errorTimer = setTimeout(() => {
          this.errorTimer = null;
          this.restartPending = false;
          this.clientSettlePending = false;
          if (this.activeFlag && (this.currentState === 'standby' || this.currentState === 'listening')) {
            this.startRecognizerNow();
          }
        }, delay);
      }
      return;
    }
    if (fastRestart && !terminal
      && this.fastRestartStreak.length <= 12
      && (this.currentState === 'standby' || this.currentState === 'listening' || this.currentState === 'thinking')
      && !this.restartPending) {
      this.fastRestartStreak.push(nowMs);
      this.diag(`fast-restart:${code}`);
      this.restartPending = true;
      if (this.errorTimer) clearTimeout(this.errorTimer);
      this.errorTimer = setTimeout(() => {
        this.errorTimer = null;
        this.restartPending = false;
        if (this.activeFlag && (this.currentState === 'standby' || this.currentState === 'listening' || this.currentState === 'thinking')) {
          this.startRecognizerNow();
        }
      }, 250);
      return;
    }
    if (fastRestart && this.restartPending) return;
    if (code !== undefined && !terminal
      && (this.currentState === 'standby' || this.currentState === 'listening' || this.currentState === 'thinking')) {
      // VX7: transient errors NEVER terminalize standby/listening. Schedule
      // ONE coalesced backoff restart (the following end event is ignored
      // via restartPending); after 5 failures the delay stretches to 15s
      // and the counter resets — quiet standby must survive indefinitely.
      // Start-ack (handleRecognizerStarted) resets the budget on health.
      const attempt = this.errorRestarts;
      // Capped at 3s (was 15s after 5 failures): long deaf windows in
      // standby/listening are exactly the "called 10 times, heard once" bug.
      const delay = Math.min(600 * 2 ** attempt, 3000);
      this.errorRestarts = attempt >= 5 ? 0 : attempt + 1;
      if (this.errorTimer) clearTimeout(this.errorTimer);
      this.restartPending = true;
      this.errorTimer = setTimeout(() => {
        this.errorTimer = null;
        this.restartPending = false;
        if (this.activeFlag && (this.currentState === 'standby' || this.currentState === 'listening' || this.currentState === 'thinking')) {
          this.startRecognizerNow();
        }
      }, delay);
      return;
    }
    // Stale-session errors while TTS sounds (recognizer already stopped)
    // must never terminalize the session; nor may a buffered continuation
    // survive into a fresh conversation after a terminal error.
    if ((this.currentState === 'speaking' || this.currentState === 'waking') && !terminal) {
      this.diag(`err-ignored:${code ?? 'bare'}`);
      return;
    }
    this.pendingUserText = '';
    this.lastInterim = '';
    this.clearVoiceTimers();
    this.speakToken += 1;
    this.activeFlag = false;
    this.queue = [];
    this.speakingCurrent = false;
    this.deps.recognizer.stop();
    this.deps.speaker.stop();
    this.setState('error');
  }

  private clearVoiceTimers(): void {
    if (this.greetingTimer) { clearTimeout(this.greetingTimer); this.greetingTimer = null; }
    if (this.speakTimer) { clearTimeout(this.speakTimer); this.speakTimer = null; }
    if (this.errorTimer) { clearTimeout(this.errorTimer); this.errorTimer = null; }
    this.clearInterimWakeTimer();
    if (this.wakePendingTimer) { clearTimeout(this.wakePendingTimer); this.wakePendingTimer = null; }
    this.wakePendingRemainder = '';
    this.clearThinkingFiller();
    if (this.standbyWatchdog) { clearInterval(this.standbyWatchdog); this.standbyWatchdog = null; }
    this.restartPending = false;
    this.clientSettlePending = false;
  }

  /** VX4: speak one sentence now, then return to listening (errors/notices).
   *  VX6: appends behind already-queued agent sentences — never clobbers
   *  unspoken reply text (e.g. run.error arriving mid-stream). */
  say(text: string): void {
    if (!this.activeFlag || !text.trim()) return;
    this.deps.recognizer.stop();
    this.queue = [...this.queue, text.trim()];
    this.turnCompleteFlag = false;
    this.returnToListeningAfterSpeak = true;
    this.setState('speaking');
    this.pump();
  }

  private setState(state: VoiceState, interim = ''): void {
    this.currentState = state;
    this.deps.onState?.(state, interim);
  }

  private enterListening(): void {
    if (!this.activeFlag) return;
    this.noSpeechRestarts = 0;
    this.errorRestarts = 0;
    // Salvage an interim-only continuation heard during thinking before
    // the interim slot is cleared for the new listening session.
    if (!this.pendingUserText && !this.speakingCurrent && !this.queue.length) {
      const interim = this.lastInterim.trim();
      if (interim && interim.split(/\s+/).length <= 8 && Date.now() - this.lastDispatchAt <= 20000) {
        this.pendingUserText = interim;
      }
    }
    this.lastInterim = '';
    this.setState('listening');
    this.startRecognizerNow();
    // Flush a continuation buffered during thinking (mid-sentence pause):
    // dispatch it now so the owner's context flow can continue the task.
    const pending = this.pendingUserText;
    this.pendingUserText = '';
    if (pending) this.dispatchUserText(pending);
  }

  private dispatchUserText(text: string): void {
    // Keep the recognizer session LIVE while thinking so speech the user
    // continues after a mid-sentence pause is captured (buffered in
    // handleResult) instead of lost to a stopped mic. Finals heard while
    // TTS sounds are dropped there (self-hear guard).
    this.noSpeechRestarts = 0;
    this.errorRestarts = 0;
    this.clientErrorCount = 0;
    this.lastInterim = '';
    this.lastInterimAlternatives = [];
    this.pendingUserText = '';
    this.buffer = '';
    this.queue = [];
    this.turnCompleteFlag = false;
    this.setState('thinking');
    this.armThinkingFiller();
    this.lastDispatchAt = Date.now();
    if (!this.sessionLive && Date.now() - this.lastStartAt > 800) this.startRecognizerNow();
    this.deps.onSend(text);
  }

  private beginGreeting(pendingText: string): void {
    if (this.wakePendingTimer) { clearTimeout(this.wakePendingTimer); this.wakePendingTimer = null; }
    this.wakePendingRemainder = '';
    this.deps.recognizer.stop();
    this.clientErrorCount = 0;
    this.sessionLive = false;
    this.clearThinkingFiller();
    this.clearInterimWakeTimer();
    this.lastInterim = '';
    this.lastInterimAlternatives = [];
    this.buffer = '';
    this.queue = [];
    this.turnCompleteFlag = false;
    this.greetingPendingText = pendingText.trim() ? pendingText.trim() : null;
    const greeting = typeof this.deps.greeting === 'function' ? this.deps.greeting() : this.deps.greeting;
    if (greeting?.trim()) {
      this.queue = [greeting.trim()];
      this.setState('waking');
      this.pump();
      // VX4: greeting must never block the conversation — if the device
      // speaker never completes, dispatch pending text / start listening
      // after 2.5s anyway.
      this.greetingTimer = setTimeout(() => {
        this.greetingTimer = null;
        if (this.currentState === 'waking') this.finishGreeting();
      }, 2500);
    } else {
      this.finishGreeting();
    }
  }

  private finishGreeting(): void {
    if (!this.activeFlag) return;
    if (this.greetingTimer) { clearTimeout(this.greetingTimer); this.greetingTimer = null; }
    // VX6b: the watchdog can fire MID-utterance (speakingCurrent still true).
    // Reset speech flags BEFORE the token bump below — otherwise the late
    // onDone hits the token-mismatch return and speakingCurrent sticks true
    // forever, deadlocking every later sentence. Idempotent on normal path.
    this.speakingCurrent = false;
    if (this.speakTimer) { clearTimeout(this.speakTimer); this.speakTimer = null; }
    // VX6: cut any still-sounding greeting tail before listening/dispatch
    // so the recognizer cannot hear Milo itself on the watchdog path.
    this.speakToken += 1;
    this.deps.speaker.stop();
    const pending = this.greetingPendingText;
    this.greetingPendingText = null;
    if (pending) this.dispatchUserText(pending);
    else this.enterListening();
  }

  private pump(): void {
    if (!this.activeFlag || this.speakingCurrent || !this.queue.length) return;
    const sentence = this.queue.shift()!;
    this.speakingCurrent = true;
    if (this.currentState === 'thinking') this.setState('speaking');
    const token = ++this.speakToken;
    let finished = false;
    const advance = () => {
      if (finished) return;
      finished = true;
      // VX6: token check BEFORE clearing speakTimer — a stale onDone from
      // a superseded utterance must not clear the NEXT utterance's watchdog.
      if (token !== this.speakToken) return;
      if (this.speakTimer) { clearTimeout(this.speakTimer); this.speakTimer = null; }
      this.speakingCurrent = false;
      if (!this.activeFlag) return;
      if (this.queue.length) { this.pump(); return; }
      if (this.returnToListeningAfterSpeak) {
        this.returnToListeningAfterSpeak = false;
        this.enterListening();
        return;
      }
      if (this.currentState === 'waking') { this.finishGreeting(); return; }
      if (this.turnCompleteFlag) { this.enterListening(); return; }
      if (this.currentState === 'speaking') this.setState('thinking');
    };
    // VX4 watchdog: a speaker that never fires onDone (missing voice,
    // Android quirks) must not stall the conversation forever.
    const estMs = Math.min(Math.max(4000, 3000 + sentence.length * 90), 15000);
    this.speakTimer = setTimeout(advance, estMs);
    const onSpeakError = (error?: unknown) => {
      // Late error for an utterance the watchdog already settled
      // (finished) or that was superseded (token moved on): never a
      // user-visible failure — the conversation has moved past it.
      if (finished) return;
      if (token !== this.speakToken) return;
      // Device TTS failed (e.g. no installed voice for the locale): flag a
      // one-shot notice so UIs can tell the user replies will show as text,
      // then advance exactly like a completed utterance.
      this.ttsErrorPending = true;
      this.ttsErrorActive = true;
      this.diag(`tts-error:${error instanceof Error ? error.message.slice(0, 40) : 'unknown'}`);
      // Notify now (same state) so UIs consume the notice immediately,
      // even when the next queued sentence keeps the state at speaking.
      this.setState(this.currentState, '');
      advance();
    };
    const onSpeakDone = () => {
      // Utterance already settled (error-then-done native sequence, or
      // watchdog): a trailing success must not erase a just-raised TTS
      // notice or re-clear a later utterance's state.
      if (finished) return;
      if (token !== this.speakToken) return;
      const hadError = this.ttsErrorActive;
      this.ttsErrorPending = false;
      this.ttsErrorActive = false;
      const stateBefore = this.currentState;
      advance();
      // If advance settled into the same state (next sentence pumped, or a
      // late success after watchdog expiry), notify so UIs re-sync the
      // now-cleared TTS notice instead of leaving it latched.
      if (hadError && this.currentState === stateBefore) {
        this.setState(this.currentState, '');
      }
    };
    try {
      this.deps.speaker.speak(sentence, this.lang, onSpeakDone, onSpeakError);
    } catch (error) {
      // A throwing device speaker must not kill the turn that delivered
      // the delta — skip the utterance and keep the conversation moving.
      onSpeakError(error);
    }
  }
}
