// M5 Android voice E2E acceptance scenarios (Jest layer).
// Unlike test/agent-voice.test.ts (unit/ports coverage from M1), these tests
// stitch the REAL createNativeVoicePorts + VoiceConversationController
// exactly as app/agent.tsx getVoiceController() does, and replay the M5
// acceptance conversation: standby -> "Hey Milo" -> greeting -> listening ->
// spoken price query -> streamed agent answer spoken -> listening ->
// spoken order query -> answer -> stop. Native speech modules are mocked;
// on-device recognition/TTS itself is covered only by the adb/Maestro
// harness in test/e2e (see README.md "untested limits").
jest.mock('expo-speech-recognition', () => {
  const listeners: Record<string, (event: never) => void> = {};
  return {
    ExpoSpeechRecognitionModule: {
      __listeners: listeners,
      start: jest.fn(),
      stop: jest.fn(),
      abort: jest.fn(),
      addListener: jest.fn((event: string, cb: (e: never) => void) => {
        listeners[event] = cb;
        return { remove: jest.fn() };
      }),
      isRecognitionAvailable: jest.fn(() => true),
      getPermissionsAsync: jest.fn(async () => ({ granted: true })),
      requestPermissionsAsync: jest.fn(async () => ({ granted: true })),
    },
  };
});
jest.mock('expo-audio', () => ({
  createAudioPlayer: jest.fn(() => ({
    addListener: jest.fn(() => ({ remove: jest.fn() })),
    play: jest.fn(),
    pause: jest.fn(),
    remove: jest.fn(),
  })),
  setAudioModeAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-file-system', () => ({
  File: class {
    uri = 'file:///cache/milo-tts-test.mp3';
    writableStream() {
      return new WritableStream({ write: async () => undefined, close: async () => undefined });
    }
  },
  Paths: { cache: 'file:///cache' },
}));
jest.mock('expo-speech', () => ({ speak: jest.fn(), stop: jest.fn() }));
jest.mock('../../src/agent/client', () => ({
  agentClient: {
    // Server TTS unavailable in Jest: speaker port must fall back to device speech.
    speech: jest.fn(async () => {
      throw new Error('no server speech in test');
    }),
  },
}));
// eslint-disable-next-line import/first
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
// eslint-disable-next-line import/first
import * as Speech from 'expo-speech';
// eslint-disable-next-line import/first
import { VoiceConversationController, type VoiceState } from '../../src/agent/voice';
// eslint-disable-next-line import/first
import { createNativeVoicePorts } from '../../src/agent/voice-native';

type Listener = (event: never) => void;
const listeners = (ExpoSpeechRecognitionModule as unknown as { __listeners: Record<string, Listener> }).__listeners;
const speakMock = Speech.speak as unknown as jest.Mock;
const startMock = ExpoSpeechRecognitionModule.start as unknown as jest.Mock;

const flush = () => new Promise<void>(resolve => { setTimeout(resolve, 0); });

function spokenTexts(): string[] {
  return speakMock.mock.calls.map(call => String(call[0]));
}
async function finishCurrentUtterance(): Promise<void> {
  await flush();
  const call = [...speakMock.mock.calls].reverse().find(c => c[1]?.onDone);
  call?.[1].onDone?.();
  await flush();
}

/** Wires controller + native ports exactly like app/agent.tsx. */
function setupVoice() {
  let controller!: VoiceConversationController;
  const ports = createNativeVoicePorts({
    onResult: (text, isFinal) => controller.handleResult(text, isFinal),
    onEnd: () => controller.handleRecognizerEnd(),
    onError: () => controller.handleRecognizerError(),
  });
  const sent: string[] = [];
  const states: VoiceState[] = [];
  controller = new VoiceConversationController({
    ...ports,
    locale: 'en',
    greeting: () => 'Hey Lakshmi, how are you? What can I do for you today?',
    onSend: text => sent.push(text),
    onState: state => states.push(state),
  });
  return { controller, sent, states };
}

function emitResult(transcript: string, isFinal: boolean) {
  listeners.result({ results: [{ transcript }], isFinal } as never);
}

beforeEach(() => {
  jest.clearAllMocks();
  (ExpoSpeechRecognitionModule.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true });
  (ExpoSpeechRecognitionModule.requestPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true });
  (ExpoSpeechRecognitionModule.isRecognitionAvailable as jest.Mock).mockReturnValue(true);
});

describe('M5 E2E: Hey Milo -> spoken price query -> spoken agent answer', () => {
  test('full two-turn hands-free conversation through the native ports', async () => {
    const { controller, sent, states } = setupVoice();

    // Standby (what agent.tsx auto-starts when consent+thread+permission exist).
    controller.startStandby();
    expect(controller.state).toBe('standby');
    expect(startMock).toHaveBeenCalledWith({ lang: 'en-IN', interimResults: true, continuous: true, androidAudioFocus: true, maxAlternatives: 8, contextualStrings: ['Hey Milo', 'Milo', 'Hey Mylo', 'Mylo', 'Hey Mallow', 'Mallow', 'मिलो', 'हे मिलो', 'మిలో', 'హే మిలో'], volumeChangeEventOptions: { enabled: true, intervalMillis: 100 } });

    // Speech without the wake word is ignored in standby.
    emitResult('what is the price of milk', true);
    expect(sent).toEqual([]);
    expect(controller.state).toBe('standby');

    // "Hey Milo" wakes: greeting is spoken (device fallback, server TTS down).
    emitResult('hey milo', true);
    expect(controller.state).toBe('waking');
    await flush();
    expect(spokenTexts()).toEqual(['Hey Lakshmi, how are you? What can I do for you today?']);
    await finishCurrentUtterance();
    expect(controller.state).toBe('listening');

    // Interim results do not dispatch; the final price query does.
    emitResult('what is the price of mi', false);
    expect(sent).toEqual([]);
    emitResult('what is the price of milk', true);
    expect(sent).toEqual(['what is the price of milk']);
    expect(controller.state).toBe('thinking');

    // Agent streams its answer in chunks (as agent.tsx does on message.delta);
    // complete sentences are spoken, the tail is flushed at turn end.
    controller.handleAgentDelta('Toned milk is ₹27 per pack. ');
    await flush();
    expect(spokenTexts().at(-1)).toBe('Toned milk is 27 rupees per pack.');
    expect(controller.state).toBe('speaking');
    controller.handleAgentDelta('Shall I add one pack to your cart?');
    controller.handleAgentTurnComplete();
    await finishCurrentUtterance();
    expect(spokenTexts().at(-1)).toBe('Shall I add one pack to your cart?');
    await finishCurrentUtterance();
    expect(controller.state).toBe('listening');

    // Second spoken turn: order query.
    emitResult('order one pack of toned milk', true);
    expect(sent.at(-1)).toBe('order one pack of toned milk');
    controller.handleAgentDelta('Added one pack to your cart.');
    controller.handleAgentTurnComplete();
    await flush();
    expect(spokenTexts().at(-1)).toBe('Added one pack to your cart.');
    await finishCurrentUtterance();
    expect(controller.state).toBe('listening');

    // State sequence is the orb-visible contract: standby>waking>listening>
    // thinking>speaking>listening>thinking>speaking>listening.
    const sequence = states.filter((s, i) => s !== states[i - 1]);
    expect(sequence).toEqual(['standby', 'waking', 'listening', 'thinking', 'speaking', 'listening', 'thinking', 'speaking', 'listening']);

    controller.stop();
    expect(controller.state).toBe('idle');
  });

  test('permission revoked mid-standby: not-allowed error is terminal, no restart loop', async () => {
    const { controller } = setupVoice();
    controller.startStandby();
    const startsAfterStandby = startMock.mock.calls.length;

    listeners.error({ error: 'not-allowed' } as never);
    expect(controller.state).toBe('error');
    expect(controller.active).toBe(false);

    // Late recognizer end events must not resurrect passive listening.
    listeners.end(undefined as never);
    await flush();
    expect(startMock.mock.calls.length).toBe(startsAfterStandby);
    expect(controller.state).toBe('error');
  });

  test('wake word with trailing command dispatches the command after the greeting', async () => {
    const { controller, sent } = setupVoice();
    controller.startStandby();
    emitResult('hey milo what is the price of milk', true);
    await flush();
    expect(controller.state).toBe('waking');
    await finishCurrentUtterance();
    expect(sent).toEqual(['what is the price of milk']);
    expect(controller.state).toBe('thinking');
    controller.stop();
  });
});
