import {
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  type AudioRecorder,
} from 'expo-audio';

/**
 * Push-to-talk dictation: record an utterance, transcribe it with Meta
 * Muse Voice Transcribe via the server endpoint, return the text.
 * The always-on "Hey Milo" wake + voice conversation stay on the device
 * recognizer (a server STT cannot listen hands-free); this covers
 * recorded speech where the user explicitly presses to talk.
 */
export interface DictationRecorderPort {
  start(): Promise<void>;
  stop(): Promise<string | null>;
}

export interface DictationDeps {
  ensurePermission: () => Promise<boolean>;
  recorder: DictationRecorderPort;
  readBase64: (uri: string) => Promise<string>;
  transcribe: (audioBase64: string) => Promise<{ text: string }>;
}

export interface DictationSession {
  stopAndTranscribe(): Promise<string>;
  cancel(): Promise<void>;
}

export async function startDictation(deps: DictationDeps): Promise<DictationSession> {
  if (!(await deps.ensurePermission())) throw new Error('DICTATION_PERMISSION_DENIED');
  await deps.recorder.start();
  let finished = false;
  return {
    async stopAndTranscribe(): Promise<string> {
      if (finished) return '';
      finished = true;
      const uri = await deps.recorder.stop();
      if (!uri) return '';
      const audioBase64 = await deps.readBase64(uri);
      if (!audioBase64) return '';
      const { text } = await deps.transcribe(audioBase64);
      return text.trim();
    },
    async cancel(): Promise<void> {
      if (finished) return;
      finished = true;
      await deps.recorder.stop().catch(() => undefined);
    },
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/**
 * Device wiring. The recorder instance comes from the `useAudioRecorder`
 * hook in the component (expo-audio only exposes the class as a type);
 * this factory adapts it to the port interface and handles permissions,
 * audio mode, and file cleanup.
 */
export function createDeviceDictationDeps(
  transcribe: DictationDeps['transcribe'],
  recorder: AudioRecorder,
  confirmExplainer?: () => Promise<boolean>,
): DictationDeps {
  return {
    async ensurePermission(): Promise<boolean> {
      const current = await getRecordingPermissionsAsync();
      if (current.granted) return true;
      if (!current.canAskAgain) throw new Error('DICTATION_PERMISSION_BLOCKED');
      // Themed explainer first (same confirmPermission presenter as voice
      // onboarding) — never a bare OS dialog for a first-time ask.
      if (confirmExplainer && !(await confirmExplainer())) return false;
      const asked = await requestRecordingPermissionsAsync();
      return asked.granted;
    },
    recorder: {
      async start(): Promise<void> {
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        try {
          await recorder.prepareToRecordAsync();
          recorder.record();
        } catch (error) {
          await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
          throw error;
        }
      },
      async stop(): Promise<string | null> {
        await recorder.stop().catch(() => undefined);
        const uri = recorder.uri;
        await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
        return uri;
      },
    },
    async readBase64(uri: string): Promise<string> {
      const { File } = await import('expo-file-system');
      const file = new File(uri);
      const bytes = new Uint8Array(await file.arrayBuffer());
      try {
        file.delete();
      } catch {
        /* best effort cleanup */
      }
      return bytes.length ? bytesToBase64(bytes) : '';
    },
    transcribe,
  };
}
