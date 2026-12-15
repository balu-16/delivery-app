import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import * as Speech from 'expo-speech';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import { agentClient } from './client';
import type { AgentLocale } from './types';
import type { VoiceRecognizerPort, VoiceSpeakerPort } from './voice';

export interface NativeVoiceHandlers {
  onResult: (text: string, isFinal: boolean) => void;
  onEnd: () => void;
  onError: () => void;
}

export interface NativeVoicePorts {
  recognizer: VoiceRecognizerPort;
  speaker: VoiceSpeakerPort;
}

/**
 * Device speech ports: native recognition (Android/iOS/Web via
 * expo-speech-recognition) in. Speech out prefers Milo's server voice
 * (OpenRouter Fish Audio via POST /v1/customer/agent/speech, played from a
 * cache file) and falls back to the device voice (expo-speech) whenever
 * synthesis or playback fails, so Milo never goes silent.
 */
export function createNativeVoicePorts(handlers: NativeVoiceHandlers): NativeVoicePorts {
  let subscribed = false;
  let currentPlayer: AudioPlayer | null = null;
  let generation = 0;
  let audioModeSet = false;
  const releasePlayer = () => {
    const player = currentPlayer;
    currentPlayer = null;
    try { player?.pause(); } catch { /* already stopped */ }
    try { player?.remove(); } catch { /* already released */ }
  };
  const ensureSubscribed = () => {
    if (subscribed) return;
    subscribed = true;
    ExpoSpeechRecognitionModule.addListener('result', event => {
      const top = event.results?.[0];
      // transcript is '' (not undefined) when only segments carry text.
      const text = top?.transcript?.trim()
        ? top.transcript
        : top?.segments?.map(segment => segment.segment).filter(Boolean).join(' ') ?? '';
      handlers.onResult(text, event.isFinal);
    });
    ExpoSpeechRecognitionModule.addListener('end', () => handlers.onEnd());
    // A final result with no significant recognition: treat like a speech
    // end so the controller restarts (capped in listening) instead of
    // stalling with the recognizer stopped.
    ExpoSpeechRecognitionModule.addListener('nomatch', () => handlers.onEnd());
    ExpoSpeechRecognitionModule.addListener('error', event => {
      if (event.error === 'no-speech' || event.error === 'speech-timeout' || event.error === 'aborted') handlers.onEnd();
      else handlers.onError();
    });
  };
  return {
    recognizer: {
      start(lang: string) {
        try {
          ensureSubscribed();
          ExpoSpeechRecognitionModule.start({ lang, interimResults: true, continuous: true });
        } catch {
          handlers.onError();
        }
      },
      stop() {
        try { ExpoSpeechRecognitionModule.stop(); } catch { /* already stopped */ }
      },
    },
    speaker: {
      speak(text: string, lang: string, onDone: () => void) {
        const myGeneration = ++generation;
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          onDone();
        };
        const deviceSpeak = () => {
          if (myGeneration !== generation) return;
          try {
            Speech.speak(text, { language: lang, onDone: finish, onStopped: finish, onError: finish });
          } catch {
            finish();
          }
        };
        void (async () => {
          try {
            const locale: AgentLocale = lang.startsWith('hi') ? 'hi' : lang.startsWith('te') ? 'te' : 'en';
            const audio = await agentClient.speech(text, locale);
            if (myGeneration !== generation) return;
            if (!audioModeSet) {
              audioModeSet = true;
              try { await setAudioModeAsync({ playsInSilentMode: true }); } catch { /* defaults are fine */ }
            }
            const file = new File(Paths.cache, `milo-tts-${Date.now()}.mp3`);
            const writer = file.writableStream().getWriter();
            await writer.write(new Uint8Array(audio));
            await writer.close();
            if (myGeneration !== generation) return;
            const player = createAudioPlayer({ uri: file.uri });
            currentPlayer = player;
            const subscription = player.addListener('playbackStatusUpdate', status => {
              if (!status.didJustFinish) return;
              subscription.remove();
              if (currentPlayer === player) currentPlayer = null;
              try { player.remove(); } catch { /* already released */ }
              finish();
            });
            player.play();
            setTimeout(() => {
              if (myGeneration === generation && currentPlayer === player) {
                releasePlayer();
                deviceSpeak();
              }
            }, 60_000);
          } catch {
            deviceSpeak();
          }
        })();
      },
      stop() {
        generation += 1;
        releasePlayer();
        try { Speech.stop(); } catch { /* already stopped */ }
      },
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
