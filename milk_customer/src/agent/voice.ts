import type { AgentLocale } from './types';

export type VoiceState = 'idle' | 'standby' | 'waking' | 'listening' | 'thinking' | 'speaking' | 'error';

export interface VoiceRecognizerPort {
  start(lang: string): void;
  stop(): void;
}

export interface VoiceSpeakerPort {
  speak(text: string, lang: string, onDone: () => void): void;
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
}

export const DEFAULT_WAKE_WORDS = ['milo', 'మిలో', 'मिलो'];
const DEFAULT_MAX_NO_SPEECH_RESTARTS = 5;

export function speechLocaleFor(locale: AgentLocale): string {
  if (locale === 'hi') return 'hi-IN';
  if (locale === 'te') return 'te-IN';
  return 'en-IN';
}

export function splitSpeakable(text: string, remainder = ''): { sentences: string[]; remainder: string } {
  const full = remainder + text;
  const sentences: string[] = [];
  let consumed = 0;
  for (const match of full.matchAll(/[^.!?।\n]+[.!?।]/g)) {
    const sentence = match[0].trim();
    if (sentence) sentences.push(sentence);
    consumed = (match.index ?? 0) + match[0].length;
  }
  return { sentences, remainder: full.slice(consumed) };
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
  let bestIndex = -1;
  let bestLength = 0;
  for (const word of wakeWords) {
    const wordTokens = normalizeTokens(word);
    if (!wordTokens.length) continue;
    for (let i = 0; i + wordTokens.length <= tokens.length; i += 1) {
      if (wordTokens.every((token, offset) => tokens[i + offset] === token)) {
        if (bestIndex === -1 || i < bestIndex || (i === bestIndex && wordTokens.length > bestLength)) {
          bestIndex = i;
          bestLength = wordTokens.length;
        }
        break;
      }
    }
  }
  if (bestIndex === -1) return { wake: false, remainder: tokens.join(' ') };
  return { wake: true, remainder: tokens.slice(bestIndex + bestLength).join(' ') };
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
      return { risen: false, dimmed: false, orbitDurationMs: null, pulseDurationMs: null, breatheDurationMs: 2200, breatheScale: 1.06 };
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
    this.enterListening();
  }

  startStandby(): void {
    if (this.activeFlag) return;
    this.activeFlag = true;
    this.setState('standby');
    this.deps.recognizer.start(this.lang);
  }

  wake(): void {
    if (this.currentState !== 'standby') return;
    this.beginGreeting('');
  }

  stop(): void {
    this.speakToken += 1;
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

  handleResult(text: string, isFinal: boolean): void {
    if (!this.activeFlag) return;
    if (this.currentState === 'standby') {
      const { wake, remainder } = detectWake(text, this.wakeWords);
      if (wake) this.beginGreeting(remainder);
      return;
    }
    if (this.currentState !== 'listening') return;
    if (!isFinal) {
      this.deps.onState?.('listening', text);
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;
    this.dispatchUserText(trimmed);
  }

  handleAgentDelta(text: string): void {
    if (!this.activeFlag) return;
    if (this.currentState !== 'thinking' && this.currentState !== 'speaking') return;
    const { sentences, remainder } = splitSpeakable(text, this.buffer);
    this.buffer = remainder;
    this.queue.push(...sentences);
    this.pump();
  }

  handleAgentTurnComplete(): void {
    if (!this.activeFlag) return;
    if (this.currentState !== 'thinking' && this.currentState !== 'speaking' && this.currentState !== 'waking') return;
    this.turnCompleteFlag = true;
    const tail = this.buffer.trim();
    this.buffer = '';
    if (tail && this.currentState !== 'waking') this.queue.push(tail);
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
    this.speakingCurrent = false;
    this.speakToken += 1;
    this.deps.speaker.stop();
    this.enterListening();
  }

  handleRecognizerEnd(): void {
    if (!this.activeFlag) return;
    if (this.currentState === 'standby') {
      this.deps.recognizer.start(this.lang);
      return;
    }
    if (this.currentState !== 'listening') return;
    this.noSpeechRestarts += 1;
    if (this.noSpeechRestarts > this.maxNoSpeechRestarts) {
      this.activeFlag = false;
      this.setState('error');
      return;
    }
    this.deps.recognizer.start(this.lang);
  }

  handleRecognizerError(): void {
    if (!this.activeFlag) return;
    this.speakToken += 1;
    this.activeFlag = false;
    this.queue = [];
    this.speakingCurrent = false;
    this.deps.recognizer.stop();
    this.deps.speaker.stop();
    this.setState('error');
  }

  private setState(state: VoiceState, interim = ''): void {
    this.currentState = state;
    this.deps.onState?.(state, interim);
  }

  private enterListening(): void {
    if (!this.activeFlag) return;
    this.setState('listening');
    this.deps.recognizer.start(this.lang);
  }

  private dispatchUserText(text: string): void {
    this.deps.recognizer.stop();
    this.noSpeechRestarts = 0;
    this.buffer = '';
    this.queue = [];
    this.turnCompleteFlag = false;
    this.setState('thinking');
    this.deps.onSend(text);
  }

  private beginGreeting(pendingText: string): void {
    this.deps.recognizer.stop();
    this.buffer = '';
    this.queue = [];
    this.turnCompleteFlag = false;
    this.greetingPendingText = pendingText.trim() ? pendingText.trim() : null;
    const greeting = typeof this.deps.greeting === 'function' ? this.deps.greeting() : this.deps.greeting;
    if (greeting?.trim()) {
      this.queue = [greeting.trim()];
      this.setState('waking');
      this.pump();
    } else {
      this.finishGreeting();
    }
  }

  private finishGreeting(): void {
    if (!this.activeFlag) return;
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
    this.deps.speaker.speak(sentence, this.lang, () => {
      // A device speaker may still fire onDone after stop()/interrupt();
      // ignore completions that belong to a superseded utterance so they
      // cannot clear the flag (or start the next sentence) mid-playback.
      if (token !== this.speakToken) return;
      this.speakingCurrent = false;
      if (!this.activeFlag) return;
      if (this.queue.length) { this.pump(); return; }
      if (this.currentState === 'waking') { this.finishGreeting(); return; }
      if (this.turnCompleteFlag) { this.enterListening(); return; }
      if (this.currentState === 'speaking') this.setState('thinking');
    });
  }
}
