import * as Speech from 'expo-speech';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import { WAKE_BIAS_STRINGS, type VoiceRecognizerPort, type VoiceSpeakerPort } from './voice';

export interface NativeVoiceHandlers {
  onResult: (text: string, isFinal: boolean, alternatives?: string[]) => void;
  onEnd: () => void;
  onError: (code?: string) => void;
  /** VX7: native start acknowledgement (session really live). */
  onStarted?: () => void;
  /** VX8-3: input volume/RMS sample (volumechange; nominal -2..10). */
  onVolumeLevel?: (value: number) => void;
}

/** VX8-3: recognizer alternatives kept for wake detection (top result
 *  alone often ranks a mishearing above "Milo"). */
export const MAX_ALTERNATIVES = 8;
/** VX8-3: single-flight window for native starts (was 1.5s — the watchdog
 *  now reconciles at 1.5s, so the port guard only needs to cover the
 *  start-ack flight itself). */
export const START_GUARD_MS = 800;
/** VX8-3: device TTS speaking rate. */
export const DEVICE_TTS_RATE = 0.95;

export interface DeviceVoiceCandidate {
  identifier: string;
  name?: string;
  language?: string;
  quality?: string;
}

/**
 * VX8-3: pick the best installed device voice for a speech locale —
 * exact-language Enhanced beats Default beats language-family match;
 * undefined (system default voice) when nothing matches.
 */
export function pickBestVoice(voices: DeviceVoiceCandidate[], lang: string): string | undefined {
  const want = lang.toLowerCase();
  const base = want.split('-')[0];
  const rank = (voice: DeviceVoiceCandidate): number => {
    const voiceLang = (voice.language ?? '').toLowerCase();
    if (!voiceLang.startsWith(base)) return -1;
    let score = voiceLang === want ? 4 : 2;
    if (voice.quality === 'Enhanced') score += 1;
    return score;
  };
  let best: DeviceVoiceCandidate | undefined;
  let bestScore = -1;
  for (const voice of voices) {
    if (!voice.identifier) continue;
    const score = rank(voice);
    if (score > bestScore) { best = voice; bestScore = score; }
  }
  return bestScore >= 0 ? best?.identifier : undefined;
}

export interface NativeVoicePorts {
  recognizer: VoiceRecognizerPort;
  speaker: VoiceSpeakerPort;
  /** Remove every recognizer listener registered by these ports. Call on
   *  teardown (global-wake cleanup, agent unmount) so repeated mounts do
   *  not accumulate stale closures on the global speech module. */
  dispose: () => void;
}

/**
 * Device speech ports: native recognition (Android/iOS/Web via
 * expo-speech-recognition) in; device speech out (expo-speech) with a
 * completion watchdog. VX4: the previous server-TTS attempt called
 * POST /v1/customer/agent/speech, which has no server route (404 on every
 * utterance; server TTS was deliberately excluded pending an owner key),
 * and its device fallback had no completion timeout — removing that path
 * entirely so Milo can never stall silently again.
 */
export function createNativeVoicePorts(handlers: NativeVoiceHandlers): NativeVoicePorts {
  let subscribed = false;
  let started = false;
  let startRequestedAt = 0;
  const subscriptions: Array<{ remove: () => void }> = [];
  let generation = 0;
  const ensureSubscribed = () => {
    if (subscribed) return;
    subscribed = true;
    subscriptions.push(
      ExpoSpeechRecognitionModule.addListener('result', event => {
        // VX7: forward ALL alternatives — wake detection needs them
        // (results[0] often ranks "mallow" above "Milo" on en-IN).
        const texts = (event.results ?? [])
          .map(result => result?.transcript?.trim()
            ? result.transcript
            : result?.segments?.map(segment => segment.segment).filter(Boolean).join(' ') ?? '')
          .filter(Boolean);
        handlers.onResult(texts[0] ?? '', event.isFinal, texts);
      }),
      ExpoSpeechRecognitionModule.addListener('start', () => { started = true; handlers.onStarted?.(); }),
      ExpoSpeechRecognitionModule.addListener('end', () => { started = false; startRequestedAt = 0; handlers.onEnd(); }),
      // VX7: NO nomatch->onEnd mapping. In segmented mode nomatch does not
      // end the session (restarting destroys it); in classic flow a real
      // error+end pair follows and drives the single-flight restart.
      ExpoSpeechRecognitionModule.addListener('error', event => {
        started = false;
        startRequestedAt = 0;
        handlers.onError(event.error);
      }),
      // VX8-3: RMS/volume instrumentation — forwarded to the controller
      // diagnostics so a dead/silent mic is visible on-device.
      ExpoSpeechRecognitionModule.addListener('volumechange', event => {
        handlers.onVolumeLevel?.(event.value);
      }),
    );
  };
  const voiceCache = new Map<string, Promise<string | undefined>>();
  const bestVoiceFor = (lang: string) => {
    let cached = voiceCache.get(lang);
    if (!cached) {
      cached = (async () => {
        try {
          const voices = await Speech.getAvailableVoicesAsync();
          return pickBestVoice(voices as DeviceVoiceCandidate[], lang);
        } catch {
          return undefined;
        }
      })().then((voiceId) => {
        // Never cache "no voice yet" forever — retry next utterance.
        if (voiceId === undefined) voiceCache.delete(lang);
        return voiceId;
      });
      voiceCache.set(lang, cached);
    }
    return cached;
  };
  const serviceByLang = new Map<string, string | undefined>();
  const servicePending = new Set<string>();
  const resolveService = (lang: string) => {
    if (serviceByLang.has(lang) || servicePending.has(lang)) return;
    servicePending.add(lang);
    void (async () => {
      let pkg: string | undefined;
      try {
        // VX8-3: pin the on-device recognizer (gapless segmented sessions)
        // only when it exists AND this language is installed offline on it;
        // otherwise the platform default applies, exactly as before. The
        // resolution runs in the background — the first start is never
        // blocked; pinning applies from the next start (standby restarts
        // constantly, so this converges within seconds).
        if (
          ExpoSpeechRecognitionModule.supportsOnDeviceRecognition() &&
          ExpoSpeechRecognitionModule.getSpeechRecognitionServices().includes(
            'com.google.android.as',
          )
        ) {
          const supported = await ExpoSpeechRecognitionModule.getSupportedLocales({
            androidRecognitionServicePackage: 'com.google.android.as',
          });
          const base = lang.split('-')[0]!.toLowerCase();
          const installed = supported.installedLocales.some((locale) => {
            const normalized = locale.toLowerCase();
            return normalized === lang.toLowerCase() || normalized === base;
          });
          pkg = installed ? 'com.google.android.as' : undefined;
        }
      } catch {
        pkg = undefined;
      }
      // Only cache resolved pins; unresolved retries on a later start.
      if (pkg !== undefined) serviceByLang.set(lang, pkg);
      servicePending.delete(lang);
    })();
  };
  return {
    recognizer: {
      start(lang: string) {
        // VX7/VX8-3: single-flight at the port too — a second start while a
        // session is live destroys/recreates the native recognizer
        // (installed module behavior), churning capture. No-op while
        // live or while a start is in flight (<800ms guard, awaiting ack);
        // after that window a silently-skipped start may be retried.
        if (started) return;
        const now = Date.now();
        if (startRequestedAt && now - startRequestedAt < START_GUARD_MS) return;
        startRequestedAt = now;
        const servicePackage = serviceByLang.get(lang);
        resolveService(lang);
        try {
          ensureSubscribed();
          ExpoSpeechRecognitionModule.start({ lang, interimResults: true, continuous: true, androidAudioFocus: true, maxAlternatives: MAX_ALTERNATIVES, contextualStrings: [...WAKE_BIAS_STRINGS], volumeChangeEventOptions: { enabled: true, intervalMillis: 100 }, ...(servicePackage ? { androidRecognitionServicePackage: servicePackage } : {}) });
        } catch {
          startRequestedAt = 0;
          // VX3 single-shot hardening: a synchronous throw (cold-start
          // activity not ready, previous single-shot session still tearing
          // down on a rapid restart) is transient — report a retryable code
          // so consumers back off and restart. Never report bare: the
          // conversation controller treats a codeless error as terminal
          // (permission-style) and stops the session for good.
          handlers.onError('busy');
        }
      },
      stop() {
        started = false;
        startRequestedAt = 0;
        try { ExpoSpeechRecognitionModule.stop(); } catch { /* already stopped */ }
      },
    },
    speaker: {
      speak(text: string, lang: string, onDone: () => void, onErrorCb?: (error?: unknown) => void) {
        // VX4: device TTS only, with a hard completion watchdog. The old
        // server-TTS attempt 404'd on every utterance and its device
        // fallback could stall forever without a callback.
        // VX8-3: speak with the best installed voice for the locale at a
        // slightly relaxed rate (device voice tuning only — no server TTS).
        const utteranceGeneration = generation;
        let finished = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = () => {
          if (finished) return;
          finished = true;
          if (timer) clearTimeout(timer);
          onDone();
        };
        const fail = (error?: unknown) => {
          if (finished) return;
          try { onErrorCb?.(error); } catch { /* notice delivery must not stall the turn */ }
          finish();
        };
        timer = setTimeout(finish, 20000);
        void bestVoiceFor(lang).then((voiceId) => {
          if (finished) return;
          if (utteranceGeneration !== generation) { finish(); return; }
          try {
            Speech.speak(text, {
              language: lang,
              ...(voiceId ? { voice: voiceId } : {}),
              rate: DEVICE_TTS_RATE,
              onDone: finish,
              onStopped: finish,
              onError: fail,
            });
          } catch (error) {
            fail(error);
          }
        }).catch((error: unknown) => fail(error));
      },
      stop() {
        generation += 1;
        try { Speech.stop(); } catch { /* already stopped */ }
      },
    },
    dispose() {
      generation += 1;
      started = false;
      startRequestedAt = 0;
      try { ExpoSpeechRecognitionModule.stop(); } catch { /* already stopped */ }
      for (const sub of subscriptions.splice(0)) {
        try { sub.remove(); } catch { /* already removed */ }
      }
      subscribed = false;
    },
  };
}

export function voiceSupported(): boolean {
  try { return ExpoSpeechRecognitionModule.isRecognitionAvailable(); } catch { return false; }
}

export async function voiceAccessGranted(): Promise<boolean> {
  try { return (await ExpoSpeechRecognitionModule.getPermissionsAsync()).granted; } catch { return false; }
}

export async function requestVoiceAccess(): Promise<boolean> {
  try { return (await ExpoSpeechRecognitionModule.requestPermissionsAsync()).granted; } catch { return false; }
}
