import {
  VoiceConversationController,
  detectWake,
  firstNameFor,
  miloGreetingFor,
  orbPressAction,
  orbVisualFor,
  speechLocaleFor,
  splitSpeakable,
  type VoiceRecognizerPort,
  type VoiceSpeakerPort,
} from '../src/agent/voice';

// Live native-port tests: drive the real expo-speech-recognition event
// shapes (results/isFinal, error codes, nomatch) through voice-native.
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
jest.mock('../src/agent/client', () => ({
  agentClient: {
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
import { createNativeVoicePorts, requestVoiceAccess, voiceAccessGranted, voiceSupported } from '../src/agent/voice-native';

function fakePorts() {
  const recognizer: VoiceRecognizerPort & { starts: string[]; stops: number } = {
    starts: [],
    stops: 0,
    start(lang: string) { this.starts.push(lang); },
    stop() { this.stops += 1; },
  };
  const speaker: VoiceSpeakerPort & { spoken: { text: string; lang: string }[]; stops: number; pendingDone: null | (() => void); finishCurrent: () => void } = {
    spoken: [],
    stops: 0,
    pendingDone: null as null | (() => void),
    speak(text: string, lang: string, onDone: () => void) {
      this.spoken.push({ text, lang });
      this.pendingDone = onDone;
    },
    stop() { this.stops += 1; this.pendingDone = null; },
    finishCurrent() { const done = this.pendingDone; this.pendingDone = null; done?.(); },
  };
  return { recognizer, speaker };
}

function setup(maxNoSpeechRestarts?: number, opts: { greeting?: string; wakeWords?: string[]; locale?: 'en' | 'hi' | 'te' } = {}) {
  const { recognizer, speaker } = fakePorts();
  const sent: string[] = [];
  const states: { state: string; interim: string }[] = [];
  const controller = new VoiceConversationController({
    recognizer,
    speaker,
    locale: opts.locale ?? 'en',
    maxNoSpeechRestarts,
    greeting: opts.greeting,
    wakeWords: opts.wakeWords,
    onSend: text => sent.push(text),
    onState: (state, interim) => states.push({ state, interim }),
  });
  return { recognizer, speaker, sent, states, controller };
}

describe('speech locales', () => {
  test('maps app locales to device speech locales', () => {
    expect(speechLocaleFor('en')).toBe('en-IN');
    expect(speechLocaleFor('hi')).toBe('hi-IN');
    expect(speechLocaleFor('te')).toBe('te-IN');
  });
});

describe('splitSpeakable', () => {
  test('returns complete sentences and keeps the trailing fragment', () => {
    expect(splitSpeakable('Milk is ready. Shall I add it? Yes', '')).toEqual({
      sentences: ['Milk is ready.', 'Shall I add it?'],
      remainder: ' Yes',
    });
  });

  test('combines a previous remainder with new streamed text', () => {
    const first = splitSpeakable('Hello wor', '');
    expect(first.sentences).toEqual([]);
    expect(splitSpeakable('ld. Bye', first.remainder)).toEqual({
      sentences: ['Hello world.'],
      remainder: ' Bye',
    });
  });

  test('splits on Hindi danda as well as Latin punctuation', () => {
    expect(splitSpeakable('दूध तैयार है। ठीक है!', '').sentences).toEqual(['दूध तैयार है।', 'ठीक है!']);
  });
});

describe('hands-free voice conversation', () => {
  test('start enters listening with the mapped language', () => {
    const { recognizer, controller } = setup();
    controller.start();
    expect(controller.state).toBe('listening');
    expect(recognizer.starts).toEqual(['en-IN']);
  });

  test('interim results are shown but not sent', () => {
    const { sent, states, controller } = setup();
    controller.start();
    controller.handleResult('order mi', false);
    expect(sent).toEqual([]);
    expect(controller.state).toBe('listening');
    expect(states).toContainEqual({ state: 'listening', interim: 'order mi' });
  });

  test('a final result is sent to the agent once and listening pauses', () => {
    const { recognizer, sent, controller } = setup();
    controller.start();
    controller.handleResult('  order milk  ', true);
    expect(sent).toEqual(['order milk']);
    expect(recognizer.stops).toBeGreaterThan(0);
    expect(controller.state).toBe('thinking');
  });

  test('whitespace-only finals are ignored', () => {
    const { sent, controller } = setup();
    controller.start();
    controller.handleResult('   ', true);
    expect(sent).toEqual([]);
    expect(controller.state).toBe('listening');
  });

  test('agent sentences are spoken one at a time while streaming', () => {
    const { speaker, controller } = setup();
    controller.start();
    controller.handleResult('order milk', true);
    controller.handleAgentDelta('Milk is ready. ');
    expect(speaker.spoken).toEqual([{ text: 'Milk is ready.', lang: 'en-IN' }]);
    expect(controller.state).toBe('speaking');
    controller.handleAgentDelta('Shall I add it');
    expect(speaker.spoken).toHaveLength(1);
    controller.handleAgentDelta('?');
    speaker.finishCurrent();
    expect(speaker.spoken.map(s => s.text)).toEqual(['Milk is ready.', 'Shall I add it?']);
  });

  test('turn completion flushes the trailing fragment then listens again hands-free', () => {
    const { recognizer, speaker, controller } = setup();
    controller.start();
    controller.handleResult('order milk', true);
    controller.handleAgentDelta('Added to cart');
    controller.handleAgentTurnComplete();
    expect(speaker.spoken.map(s => s.text)).toEqual(['Added to cart']);
    speaker.finishCurrent();
    expect(controller.state).toBe('listening');
    expect(recognizer.starts.length).toBeGreaterThanOrEqual(2);
  });

  test('a card-only reply with no text resumes listening directly', () => {
    const { speaker, controller } = setup();
    controller.start();
    controller.handleResult('order milk', true);
    controller.handleAgentTurnComplete();
    expect(speaker.spoken).toEqual([]);
    expect(controller.state).toBe('listening');
  });

  test('interrupt stops speech, drops queued sentences and listens again', () => {
    const { speaker, controller } = setup();
    controller.start();
    controller.handleResult('order milk', true);
    controller.handleAgentDelta('One. Two. Three.');
    controller.interrupt();
    expect(speaker.stops).toBeGreaterThan(0);
    expect(controller.state).toBe('listening');
    speaker.finishCurrent();
    expect(speaker.spoken.map(s => s.text)).toEqual(['One.']);
  });

  test('stop ends the conversation and ignores later events', () => {
    const { recognizer, speaker, controller } = setup();
    controller.start();
    controller.stop();
    expect(controller.state).toBe('idle');
    expect(controller.active).toBe(false);
    const starts = recognizer.starts.length;
    controller.handleRecognizerEnd();
    controller.handleAgentDelta('Hello.');
    speaker.finishCurrent();
    expect(recognizer.starts).toHaveLength(starts);
    expect(speaker.spoken).toEqual([]);
  });

  test('repeated no-speech ends restart only up to the limit, then error', () => {
    const { recognizer, controller } = setup(2);
    controller.start();
    controller.handleRecognizerEnd();
    controller.handleRecognizerEnd();
    expect(controller.state).toBe('listening');
    expect(recognizer.starts).toEqual(['en-IN', 'en-IN', 'en-IN']);
    controller.handleRecognizerEnd();
    expect(controller.state).toBe('error');
    expect(controller.active).toBe(false);
  });

  test('a successful turn resets the no-speech counter', () => {
    const { controller } = setup(2);
    controller.start();
    controller.handleRecognizerEnd();
    controller.handleRecognizerEnd();
    controller.handleResult('order milk', true);
    controller.handleAgentTurnComplete();
    expect(controller.state).toBe('listening');
    controller.handleRecognizerEnd();
    controller.handleRecognizerEnd();
    expect(controller.state).toBe('listening');
  });
});

describe('Milo wake word', () => {
  test('detectWake finds the wake word and keeps the command after it', () => {
    expect(detectWake('Hey Milo, order milk please')).toEqual({ wake: true, remainder: 'order milk please' });
    expect(detectWake('milo')).toEqual({ wake: true, remainder: '' });
    expect(detectWake('order milk')).toEqual({ wake: false, remainder: 'order milk' });
    expect(detectWake('మిలో పాలు చూపించండి')).toEqual({ wake: true, remainder: 'పాలు చూపించండి' });
  });

  test('standby ignores speech without the wake word', () => {
    const { recognizer, sent, controller } = setup(undefined, { greeting: 'Hey Rakesh, how are you?' });
    controller.startStandby();
    expect(controller.state).toBe('standby');
    expect(recognizer.starts).toEqual(['en-IN']);
    controller.handleResult('order milk', true);
    expect(sent).toEqual([]);
    expect(controller.state).toBe('standby');
  });

  test('wake word speaks the greeting, then listens', () => {
    const { recognizer, speaker, controller } = setup(undefined, { greeting: 'Hey Rakesh, how are you? What can I do for you today?' });
    controller.startStandby();
    controller.handleResult('hey milo', true);
    expect(controller.state).toBe('waking');
    expect(speaker.spoken).toEqual([{ text: 'Hey Rakesh, how are you? What can I do for you today?', lang: 'en-IN' }]);
    speaker.finishCurrent();
    expect(controller.state).toBe('listening');
    expect(recognizer.starts.length).toBeGreaterThanOrEqual(2);
  });

  test('a command spoken with the wake word is sent after the greeting', () => {
    const { sent, speaker, controller } = setup(undefined, { greeting: 'Hey Rakesh, how are you?' });
    controller.startStandby();
    controller.handleResult('hey milo order milk', false);
    expect(controller.state).toBe('waking');
    speaker.finishCurrent();
    expect(sent).toEqual(['order milk']);
    expect(controller.state).toBe('thinking');
  });

  test('wake() wakes manually from standby, and recognizer ends restart standby', () => {
    const { recognizer, speaker, controller } = setup(undefined, { greeting: 'Hey Rakesh, how are you?' });
    controller.startStandby();
    controller.handleRecognizerEnd();
    expect(controller.state).toBe('standby');
    expect(recognizer.starts.length).toBeGreaterThanOrEqual(2);
    controller.wake();
    expect(speaker.spoken.map(s => s.text)).toEqual(['Hey Rakesh, how are you?']);
    speaker.finishCurrent();
    expect(controller.state).toBe('listening');
  });

  test('stop from standby returns to idle and ends passive listening', () => {
    const { recognizer, controller } = setup();
    controller.startStandby();
    controller.stop();
    expect(controller.state).toBe('idle');
    const starts = recognizer.starts.length;
    controller.handleRecognizerEnd();
    expect(recognizer.starts).toHaveLength(starts);
  });

  test('interrupt during thinking returns to listening and ignores late deltas', () => {
    const { speaker, controller } = setup();
    controller.start();
    controller.handleResult('order milk', true);
    expect(controller.state).toBe('thinking');
    controller.interrupt();
    expect(controller.state).toBe('listening');
    controller.handleAgentDelta('Late reply.');
    expect(speaker.spoken).toEqual([]);
  });

  test('interrupt during the waking greeting drops the pending wake-word command', () => {
    const { sent, speaker, controller } = setup(undefined, { greeting: 'Hey Rakesh, how are you?' });
    controller.startStandby();
    controller.handleResult('hey milo order milk', true);
    expect(controller.state).toBe('waking');
    const greetingDone = speaker.pendingDone;
    controller.interrupt();
    expect(controller.state).toBe('listening');
    greetingDone?.();
    expect(sent).toEqual([]);
    expect(speaker.spoken.map(s => s.text)).toEqual(['Hey Rakesh, how are you?']);
  });

  test('a stale speaker onDone after interrupt cannot clear the next utterance', () => {
    const { speaker, controller } = setup();
    controller.start();
    controller.handleResult('order milk', true);
    controller.handleAgentDelta('One. Two.');
    expect(controller.state).toBe('speaking');
    const staleDone = speaker.pendingDone;
    controller.interrupt();
    controller.handleResult('order curd', true);
    controller.handleAgentDelta('Fresh reply.');
    expect(controller.state).toBe('speaking');
    staleDone?.();
    expect(controller.state).toBe('speaking');
    expect(speaker.spoken.map(s => s.text)).toEqual(['One.', 'Fresh reply.']);
    speaker.finishCurrent();
    expect(speaker.spoken.map(s => s.text)).toEqual(['One.', 'Fresh reply.']);
  });

  test('a stale speaker onDone after stop cannot revive the conversation', () => {
    const { speaker, controller } = setup();
    controller.start();
    controller.handleResult('order milk', true);
    controller.handleAgentDelta('Hello there. General.');
    const staleDone = speaker.pendingDone;
    controller.stop();
    staleDone?.();
    expect(controller.state).toBe('idle');
    expect(controller.active).toBe(false);
    expect(speaker.spoken.map(s => s.text)).toEqual(['Hello there.']);
  });

  test('detectWake finds the Hindi wake word and keeps the command after it', () => {
    expect(detectWake('हे मिलो दूध दिखाओ')).toEqual({ wake: true, remainder: 'दूध दिखाओ' });
    expect(detectWake('मिलो')).toEqual({ wake: true, remainder: '' });
    expect(detectWake('दूध दिखाओ')).toEqual({ wake: false, remainder: 'दूध दिखाओ' });
  });

  test('standby wakes from a Hindi interim result and sends the command after the greeting', () => {
    const { recognizer, speaker, sent, controller } = setup(undefined, { locale: 'hi', greeting: 'नमस्ते, मैं मिलो हूँ।' });
    controller.startStandby();
    expect(recognizer.starts).toEqual(['hi-IN']);
    controller.handleResult('हे मिलो दूध दिखाओ', false);
    expect(controller.state).toBe('waking');
    expect(speaker.spoken).toEqual([{ text: 'नमस्ते, मैं मिलो हूँ।', lang: 'hi-IN' }]);
    speaker.finishCurrent();
    expect(sent).toEqual(['दूध दिखाओ']);
    expect(controller.state).toBe('thinking');
  });

  test('standby wakes from a Telugu interim result', () => {
    const { recognizer, speaker, controller } = setup(undefined, { locale: 'te', greeting: 'హలో రాకేష్, ఎలా ఉన్నారు?' });
    controller.startStandby();
    expect(recognizer.starts).toEqual(['te-IN']);
    controller.handleResult('మిలో పాలు చూపించండి', false);
    expect(controller.state).toBe('waking');
    expect(speaker.spoken).toEqual([{ text: 'హలో రాకేష్, ఎలా ఉన్నారు?', lang: 'te-IN' }]);
    speaker.finishCurrent();
    expect(controller.state).toBe('thinking');
  });

  test('a recognizer error (permission denied mid-session) stops the conversation terminally', () => {
    const { recognizer, speaker, controller } = setup();
    controller.startStandby();
    controller.handleRecognizerError();
    expect(controller.state).toBe('error');
    expect(controller.active).toBe(false);
    expect(recognizer.stops).toBeGreaterThan(0);
    expect(speaker.stops).toBeGreaterThan(0);
    const starts = recognizer.starts.length;
    controller.handleRecognizerEnd();
    controller.handleResult('hey milo', true);
    expect(recognizer.starts).toHaveLength(starts);
    expect(controller.state).toBe('error');
  });

  test('standby recognizer ends restart past the listening no-speech cap (passive wake stays on)', () => {
    const { recognizer, controller } = setup(1);
    controller.startStandby();
    for (let i = 0; i < 4; i += 1) controller.handleRecognizerEnd();
    expect(controller.state).toBe('standby');
    expect(recognizer.starts).toEqual(['en-IN', 'en-IN', 'en-IN', 'en-IN', 'en-IN']);
  });
});

describe('native recognizer port (live expo-speech-recognition events)', () => {
  const native = ExpoSpeechRecognitionModule as unknown as {
    __listeners: Record<string, (event: never) => void>;
    start: jest.Mock;
    stop: jest.Mock;
    addListener: jest.Mock;
    isRecognitionAvailable: jest.Mock;
    getPermissionsAsync: jest.Mock;
    requestPermissionsAsync: jest.Mock;
  };
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));

  function nativeSetup() {
    jest.clearAllMocks();
    const handlers = { onResult: jest.fn(), onEnd: jest.fn(), onError: jest.fn() };
    const ports = createNativeVoicePorts(handlers);
    return { handlers, ports };
  }

  test('start subscribes once and starts recognition with interim results in the requested language', () => {
    const { ports } = nativeSetup();
    ports.recognizer.start('te-IN');
    ports.recognizer.start('te-IN');
    expect(native.addListener).toHaveBeenCalledTimes(4);
    expect(native.start).toHaveBeenCalledTimes(2);
    expect(native.start).toHaveBeenLastCalledWith({ lang: 'te-IN', interimResults: true, continuous: true });
  });

  test('interim and final result events map to onResult with isFinal preserved', () => {
    const { handlers, ports } = nativeSetup();
    ports.recognizer.start('en-IN');
    native.__listeners.result({ isFinal: false, results: [{ transcript: 'hey mi', segments: [] }] } as never);
    expect(handlers.onResult).toHaveBeenCalledWith('hey mi', false);
    native.__listeners.result({ isFinal: true, results: [{ transcript: 'order milk', segments: [] }] } as never);
    expect(handlers.onResult).toHaveBeenCalledWith('order milk', true);
  });

  test('a result with an empty transcript falls back to joined segments', () => {
    const { handlers, ports } = nativeSetup();
    ports.recognizer.start('en-IN');
    native.__listeners.result({
      isFinal: true,
      results: [{ transcript: '', segments: [{ segment: 'order' }, { segment: 'milk' }] }],
    } as never);
    expect(handlers.onResult).toHaveBeenCalledWith('order milk', true);
  });

  test('permission-denied (not-allowed) and other hard errors map to onError, no-speech-like errors to onEnd', () => {
    const { handlers, ports } = nativeSetup();
    ports.recognizer.start('en-IN');
    native.__listeners.error({ error: 'not-allowed', message: 'denied' } as never);
    expect(handlers.onError).toHaveBeenCalledTimes(1);
    expect(handlers.onEnd).not.toHaveBeenCalled();
    native.__listeners.error({ error: 'no-speech', message: '' } as never);
    native.__listeners.error({ error: 'speech-timeout', message: '' } as never);
    native.__listeners.error({ error: 'aborted', message: '' } as never);
    expect(handlers.onEnd).toHaveBeenCalledTimes(3);
    native.__listeners.error({ error: 'network', message: '' } as never);
    expect(handlers.onError).toHaveBeenCalledTimes(2);
  });

  test('end and nomatch events map to onEnd so listening restarts instead of stalling', () => {
    const { handlers, ports } = nativeSetup();
    ports.recognizer.start('en-IN');
    native.__listeners.end(undefined as never);
    native.__listeners.nomatch(undefined as never);
    expect(handlers.onEnd).toHaveBeenCalledTimes(2);
    expect(handlers.onError).not.toHaveBeenCalled();
  });

  test('permission helpers report denied access without throwing', async () => {
    nativeSetup();
    native.getPermissionsAsync.mockResolvedValue({ granted: false });
    await expect(voiceAccessGranted()).resolves.toBe(false);
    native.requestPermissionsAsync.mockResolvedValue({ granted: false });
    await expect(requestVoiceAccess()).resolves.toBe(false);
    native.requestPermissionsAsync.mockResolvedValue({ granted: true });
    await expect(requestVoiceAccess()).resolves.toBe(true);
    native.isRecognitionAvailable.mockReturnValue(true);
    expect(voiceSupported()).toBe(true);
    native.isRecognitionAvailable.mockReturnValue(false);
    expect(voiceSupported()).toBe(false);
  });

  test('end-to-end: Hindi interim wake through the native port greets, then a final result is sent', async () => {
    nativeSetup();
    const sent: string[] = [];
    const states: string[] = [];
    const ports = createNativeVoicePorts({
      onResult: (text, isFinal) => controller.handleResult(text, isFinal),
      onEnd: () => controller.handleRecognizerEnd(),
      onError: () => controller.handleRecognizerError(),
    });
    const controller = new VoiceConversationController({
      recognizer: ports.recognizer,
      speaker: ports.speaker,
      locale: 'hi',
      greeting: 'नमस्ते, मैं मिलो हूँ।',
      onSend: text => sent.push(text),
      onState: state => states.push(state),
    });
    controller.startStandby();
    expect(native.start).toHaveBeenCalledWith({ lang: 'hi-IN', interimResults: true, continuous: true });
    native.__listeners.result({ isFinal: false, results: [{ transcript: 'हे मिलो', segments: [] }] } as never);
    expect(controller.state).toBe('waking');
    await flush();
    const speakMock = Speech.speak as unknown as jest.Mock;
    expect(speakMock).toHaveBeenCalled();
    const greetingOpts = speakMock.mock.calls[0][1] as { onDone?: () => void };
    greetingOpts.onDone?.();
    expect(controller.state).toBe('listening');
    native.__listeners.result({ isFinal: true, results: [{ transcript: 'दूध दिखाओ', segments: [] }] } as never);
    expect(sent).toEqual(['दूध दिखाओ']);
    expect(controller.state).toBe('thinking');
    expect(states).toEqual(['standby', 'waking', 'listening', 'thinking']);
  });

  test('end-to-end: not-allowed error through the native port puts the controller in error and stops restarts', () => {
    nativeSetup();
    const ports = createNativeVoicePorts({
      onResult: (text, isFinal) => controller.handleResult(text, isFinal),
      onEnd: () => controller.handleRecognizerEnd(),
      onError: () => controller.handleRecognizerError(),
    });
    const controller = new VoiceConversationController({
      recognizer: ports.recognizer,
      speaker: ports.speaker,
      locale: 'en',
      onSend: () => undefined,
    });
    controller.startStandby();
    native.__listeners.error({ error: 'not-allowed', message: 'denied' } as never);
    expect(controller.state).toBe('error');
    expect(controller.active).toBe(false);
    const starts = native.start.mock.calls.length;
    native.__listeners.end(undefined as never);
    expect(native.start.mock.calls).toHaveLength(starts);
  });
});

describe('Hey Milo greeting (M4)', () => {
  test('uses the first name in the spec greeting', () => {
    expect(miloGreetingFor('Rakesh Kumar')).toBe('Hey Rakesh, how are you? What can I do for you today?');
    expect(miloGreetingFor('  Lakshmi   Nikitha ')).toBe('Hey Lakshmi, how are you? What can I do for you today?');
  });

  test('falls back to a nameless greeting without a usable name', () => {
    expect(miloGreetingFor('')).toBe('Hey there, how are you? What can I do for you today?');
    expect(miloGreetingFor('   ')).toBe('Hey there, how are you? What can I do for you today?');
    expect(miloGreetingFor(undefined)).toBe('Hey there, how are you? What can I do for you today?');
    expect(miloGreetingFor(null)).toBe('Hey there, how are you? What can I do for you today?');
  });

  test('honours locale templates and strips control characters from the name', () => {
    const noisy = String.fromCharCode(7) + 'Rakesh' + String.fromCharCode(0) + ' Kumar';
    expect(miloGreetingFor(noisy, 'Namaste {name}?', 'Namaste?')).toBe('Namaste Rakesh?');
    expect(miloGreetingFor('', 'Namaste {name}?', 'Namaste?')).toBe('Namaste?');
    expect(firstNameFor('  Mary  Jane Watson ')).toBe('Mary');
    expect(firstNameFor('')).toBe('');
  });

  test('caps an overlong first name', () => {
    const long = 'A'.repeat(80);
    const name = firstNameFor(long);
    expect(name.length).toBeLessThanOrEqual(40);
    expect(miloGreetingFor(long)).toContain('Hey ' + name + ',');
  });
});

describe('orb visuals and tap actions (M4)', () => {
  test('standby and idle keep the tiny resting dot; waking rises the orb', () => {
    expect(orbVisualFor('standby').risen).toBe(false);
    expect(orbVisualFor('idle').risen).toBe(false);
    expect(orbVisualFor('waking').risen).toBe(true);
    expect(orbVisualFor('listening').risen).toBe(true);
    expect(orbVisualFor('thinking').risen).toBe(true);
    expect(orbVisualFor('speaking').risen).toBe(true);
  });

  test('orbit and pulse run only in their states, and error is still and dimmed', () => {
    expect(orbVisualFor('speaking').pulseDurationMs).not.toBeNull();
    expect(orbVisualFor('listening').pulseDurationMs).not.toBeNull();
    expect(orbVisualFor('thinking').pulseDurationMs).toBeNull();
    expect(orbVisualFor('thinking').orbitDurationMs).not.toBeNull();
    expect(orbVisualFor('standby').orbitDurationMs).toBeNull();
    const error = orbVisualFor('error');
    expect(error.risen).toBe(true);
    expect(error.dimmed).toBe(true);
    expect(error.orbitDurationMs).toBeNull();
    expect(error.pulseDurationMs).toBeNull();
    expect(error.breatheDurationMs).toBeNull();
    expect(orbVisualFor('speaking').dimmed).toBe(false);
  });

  test('tapping the orb wakes in standby, interrupts speech/thinking, stops while listening', () => {
    expect(orbPressAction('idle', false)).toBe('toggle');
    expect(orbPressAction('error', false)).toBe('toggle');
    expect(orbPressAction('standby', true)).toBe('wake');
    expect(orbPressAction('waking', true)).toBe('interrupt');
    expect(orbPressAction('speaking', true)).toBe('interrupt');
    expect(orbPressAction('thinking', true)).toBe('interrupt');
    expect(orbPressAction('listening', true)).toBe('stop');
  });
});
