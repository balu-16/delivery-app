import {
  VoiceConversationController,
  detectWake,
  editDistance,
  firstNameFor,
  isFuzzyWakeToken,
  miloGreetingFor,
  orbPressAction,
  orbVisualFor,
  sanitizeSpeakable,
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
      supportsOnDeviceRecognition: jest.fn(() => false),
      getSpeechRecognitionServices: jest.fn(() => []),
      getSupportedLocales: jest.fn(async () => ({ locales: [], installedLocales: [] })),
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
jest.mock('expo-speech', () => ({
  speak: jest.fn(),
  stop: jest.fn(),
  getAvailableVoicesAsync: jest.fn(async () => []),
}));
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

function setup(maxNoSpeechRestarts?: number, opts: { greeting?: string; wakeWords?: string[]; locale?: 'en' | 'hi' | 'te'; thinkingFillers?: string[] } = {}) {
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
    thinkingFillers: opts.thinkingFillers,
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
    // Mic stays live while thinking so mid-sentence continuations are
    // captured instead of dropped (buffered in handleResult).
    expect(recognizer.stops).toBe(0);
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
    expect(speaker.spoken.map(item => item.text)).toEqual(['Milk is ready.', 'Shall I add it?']);
    // Drain cleanly so no speakTimer handle leaks into jest's open-handle report.
    speaker.finishCurrent();
    controller.handleAgentTurnComplete();
    expect(controller.state).toBe('listening');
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

  test('VX8 audit: editDistance is a real Levenshtein (was NaN)', () => {
    expect(editDistance('milo', 'milo')).toBe(0);
    expect(editDistance('mylow', 'mylo')).toBe(1);
    expect(editDistance('molo', 'milo')).toBe(1);
    expect(editDistance('milk', 'milo')).toBe(1); // k->o substitution; fuzzy gate still rejects (consonant edit)
    expect(editDistance('', 'milo')).toBe(4);
    expect(editDistance('milo', '')).toBe(4);
  });

  test('VX8 audit: fuzzy wake accepts vowel/w/h near-misses, never milk', () => {
    expect(isFuzzyWakeToken('molo', 'milo')).toBe(true);
    expect(isFuzzyWakeToken('miloh', 'milo')).toBe(true);
    expect(isFuzzyWakeToken('millo', 'milo')).toBe(true);
    expect(isFuzzyWakeToken('milk', 'milo')).toBe(false);
    expect(isFuzzyWakeToken('pile', 'milo')).toBe(false);
    expect(isFuzzyWakeToken('yellow', 'mallow')).toBe(false);
    // "hello" must never fuzzy-wake (h->m consonant substitution).
    expect(isFuzzyWakeToken('hello', 'meelo')).toBe(false);
    expect(detectWake('hello there')).toEqual({ wake: false, remainder: 'hello there' });
    expect(detectWake('hey molo add milk')).toEqual({ wake: true, remainder: 'add milk' });
    // Fuzzy bound: a lookalike deep in a long utterance must not wake.
    expect(detectWake('one two three four molo five')).toEqual({
      wake: false,
      remainder: 'one two three four molo five',
    });
  });

  test('VX8 audit: joined-pair wake only exact-length-bounded or after hey', () => {
    expect(detectWake('hey my lo add milk')).toEqual({ wake: true, remainder: 'add milk' });
    expect(detectWake('my low')).toEqual({ wake: true, remainder: '' });
    expect(detectWake('me low fat milk please')).toEqual({
      wake: false,
      remainder: 'me low fat milk please',
    });
    expect(detectWake('my low fat milk')).toEqual({ wake: false, remainder: 'my low fat milk' });
    expect(detectWake('the my low fat milk')).toEqual({
      wake: false,
      remainder: 'the my low fat milk',
    });
    expect(detectWake('hey my low fat milk please')).toEqual({
      wake: false,
      remainder: 'hey my low fat milk please',
    });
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
    controller.handleResult('hey milo order milk', true);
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

  test('standby wakes from a Hindi final result and sends the command after the greeting', () => {
    const { recognizer, speaker, sent, controller } = setup(undefined, { locale: 'hi', greeting: 'नमस्ते, मैं मिलो हूँ।' });
    controller.startStandby();
    expect(recognizer.starts).toEqual(['hi-IN']);
    controller.handleResult('हे मिलो दूध दिखाओ', true);
    expect(controller.state).toBe('waking');
    expect(speaker.spoken).toEqual([{ text: 'नमस्ते, मैं मिलो हूँ।', lang: 'hi-IN' }]);
    speaker.finishCurrent();
    expect(sent).toEqual(['दूध दिखाओ']);
    expect(controller.state).toBe('thinking');
  });

  test('standby wakes from a Telugu final result', () => {
    const { recognizer, speaker, controller } = setup(undefined, { locale: 'te', greeting: 'హలో రాకేష్, ఎలా ఉన్నారు?' });
    controller.startStandby();
    expect(recognizer.starts).toEqual(['te-IN']);
    controller.handleResult('మిలో పాలు చూపించండి', true);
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

  test('start subscribes once and starts recognition with interim results in the requested language (single-flight VX7)', () => {
    const { ports } = nativeSetup();
    ports.recognizer.start('te-IN');
    ports.recognizer.start('te-IN');
    expect(native.addListener).toHaveBeenCalledTimes(5);
    // VX7: second start while in-flight is a no-op (native start destroys
    // the live recognizer); after end, start works again.
    expect(native.start).toHaveBeenCalledTimes(1);
    expect(native.start).toHaveBeenLastCalledWith({ lang: 'te-IN', interimResults: true, continuous: true, androidAudioFocus: true, maxAlternatives: 8, contextualStrings: ['Hey Milo', 'Milo', 'Hey Mylo', 'Mylo', 'Hey Mallow', 'Mallow', 'मिलो', 'हे मिलो', 'మిలో', 'హే మిలో'], volumeChangeEventOptions: { enabled: true, intervalMillis: 100 } });
    native.__listeners.end(undefined as never);
    ports.recognizer.start('te-IN');
    expect(native.start).toHaveBeenCalledTimes(2);
  });

  test('interim and final result events map to onResult with isFinal + alternatives preserved', () => {
    const { handlers, ports } = nativeSetup();
    ports.recognizer.start('en-IN');
    native.__listeners.result({ isFinal: false, results: [{ transcript: 'hey mi', segments: [] }] } as never);
    expect(handlers.onResult).toHaveBeenCalledWith('hey mi', false, ['hey mi']);
    native.__listeners.result({ isFinal: true, results: [{ transcript: 'order milk', segments: [] }, { transcript: 'order more milk', segments: [] }] } as never);
    expect(handlers.onResult).toHaveBeenCalledWith('order milk', true, ['order milk', 'order more milk']);
  });

  test('a result with an empty transcript falls back to joined segments', () => {
    const { handlers, ports } = nativeSetup();
    ports.recognizer.start('en-IN');
    native.__listeners.result({
      isFinal: true,
      results: [{ transcript: '', segments: [{ segment: 'order' }, { segment: 'milk' }] }],
    } as never);
    expect(handlers.onResult).toHaveBeenCalledWith('order milk', true, ['order milk']);
  });

  test('all error events map to onError (VX7: end event drives restart coalescing)', () => {
    const { handlers, ports } = nativeSetup();
    ports.recognizer.start('en-IN');
    native.__listeners.error({ error: 'not-allowed', message: 'denied' } as never);
    expect(handlers.onError).toHaveBeenCalledTimes(1);
    expect(handlers.onEnd).not.toHaveBeenCalled();
    native.__listeners.error({ error: 'no-speech', message: '' } as never);
    native.__listeners.error({ error: 'speech-timeout', message: '' } as never);
    native.__listeners.error({ error: 'aborted', message: '' } as never);
    native.__listeners.error({ error: 'network', message: '' } as never);
    expect(handlers.onError).toHaveBeenCalledTimes(5);
    expect(handlers.onError).toHaveBeenLastCalledWith('network');
    expect(handlers.onEnd).not.toHaveBeenCalled();
  });

  test('end maps to onEnd; nomatch is NOT subscribed (VX7: segmented sessions survive nomatch)', () => {
    const { handlers, ports } = nativeSetup();
    ports.recognizer.start('en-IN');
    native.__listeners.end(undefined as never);
    expect(handlers.onEnd).toHaveBeenCalledTimes(1);
    expect(native.__listeners.nomatch).toBeUndefined();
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

  test('end-to-end: Hindi final wake through the native port greets, then sends the command', async () => {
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
    expect(native.start).toHaveBeenCalledWith({ lang: 'hi-IN', interimResults: true, continuous: true, androidAudioFocus: true, maxAlternatives: 8, contextualStrings: ['Hey Milo', 'Milo', 'Hey Mylo', 'Mylo', 'Hey Mallow', 'Mallow', 'मिलो', 'हे मिलो', 'మిలో', 'హే మిలో'], volumeChangeEventOptions: { enabled: true, intervalMillis: 100 } });
    // VX8-3: interim wake fires immediately (devices often never finalize
    // short wake phrases); the final confirms the same wake + remainder.
    native.__listeners.result({ isFinal: false, results: [{ transcript: 'हे मिलो दूध दिखाओ', segments: [] }] } as never);
    // One-breath grace: interim wake with a command remainder arms 700ms
    // instead of clipping the tail — still standby until final/timer.
    expect(controller.state).toBe('standby');
    native.__listeners.result({ isFinal: true, results: [{ transcript: 'हे मिलो दूध दिखाओ', segments: [] }] } as never);
    expect(controller.state).toBe('waking');
    await flush();
    const speakMock = Speech.speak as unknown as jest.Mock;
    expect(speakMock).toHaveBeenCalled();
    const greetingOpts = speakMock.mock.calls[0][1] as { onDone?: () => void };
    greetingOpts.onDone?.();
    expect(sent).toEqual(['दूध दिखाओ']);
    expect(controller.state).toBe('thinking');
    expect(states).toEqual(['standby', 'waking', 'thinking']);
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

describe('VX4 voice reliability', () => {
  test('greeting watchdog dispatches pending text when speaker never finishes', () => {
    jest.useFakeTimers();
    try {
      const { sent, controller } = setup(undefined, { greeting: 'Hey Rakesh, how are you?' });
      controller.beginConversation('order milk');
      expect(controller.state).toBe('waking');
      jest.advanceTimersByTime(2500);
      expect(sent).toEqual(['order milk']);
      expect(controller.state).toBe('thinking');
    } finally { jest.useRealTimers(); }
  });

  test('interim speech is dispatched when the recognizer session ends', () => {
    const { sent, controller } = setup();
    controller.start();
    controller.handleResult('order mi', false);
    controller.handleRecognizerEnd();
    expect(sent).toEqual(['order mi']);
    expect(controller.state).toBe('thinking');
  });

  test('transient recognizer error restarts with backoff instead of dying', () => {
    jest.useFakeTimers();
    try {
      const { recognizer, controller } = setup();
      controller.startStandby();
      const before = recognizer.starts.length;
      controller.handleRecognizerError('busy');
      expect(controller.state).toBe('standby');
      jest.advanceTimersByTime(600);
      expect(recognizer.starts.length).toBe(before + 1);
    } finally { jest.useRealTimers(); }
  });

  test('terminal recognizer error still goes to error state', () => {
    const { controller } = setup();
    controller.startStandby();
    controller.handleRecognizerError('not-allowed');
    expect(controller.state).toBe('error');
    expect(controller.active).toBe(false);
  });

  test('VX6: greeting watchdog with no pending text enters listening and cuts greeting tail', () => {
    jest.useFakeTimers();
    try {
      const { recognizer, speaker, controller } = setup(undefined, { greeting: 'Hello there.' });
      controller.beginConversation('');
      expect(controller.state).toBe('waking');
      jest.advanceTimersByTime(2500);
      expect(controller.state).toBe('listening');
      expect(recognizer.starts).toEqual(['en-IN']);
      expect(speaker.stops).toBeGreaterThanOrEqual(1);
    } finally { jest.useRealTimers(); }
  });

  test('VX6: healthy standby result resets cumulative transient error restarts', () => {
    jest.useFakeTimers();
    try {
      const { controller } = setup();
      controller.startStandby();
      for (let i = 0; i < 4; i += 1) {
        controller.handleRecognizerError('busy');
        jest.advanceTimersByTime(6000);
        expect(controller.state).toBe('standby');
      }
      controller.handleResult('hello there', true);
      controller.handleRecognizerError('busy');
      jest.advanceTimersByTime(600);
      expect(controller.state).toBe('standby');
      expect(controller.active).toBe(true);
    } finally { jest.useRealTimers(); }
  });

  test('VX6: say() appends behind queued agent sentences instead of clobbering them', () => {
    const { speaker, controller } = setup();
    controller.start();
    controller.handleResult('order milk', true);
    controller.handleAgentDelta('Milk is ready. ');
    controller.say('Sorry, something went wrong.');
    speaker.finishCurrent();
    speaker.finishCurrent();
    expect(speaker.spoken.map(item => item.text)).toEqual(['Milk is ready.', 'Sorry, something went wrong.']);
    expect(controller.state).toBe('listening');
  });

  test('VX6b: greeting watchdog firing mid-utterance does not deadlock the following turn', () => {
    jest.useFakeTimers();
    try {
      const { speaker, sent, controller } = setup(undefined, { greeting: 'Hello there, how are you today?' });
      controller.beginConversation('order milk');
      expect(controller.state).toBe('waking');
      // Watchdog fires while the greeting is still "sounding" (mock onDone
      // never fired; speaker.stop() in finishGreeting nulls it, like device).
      jest.advanceTimersByTime(2500);
      expect(sent).toEqual(['order milk']);
      controller.handleAgentDelta('Milk is ready. ');
      // Regression: pre-fix, speakingCurrent stuck true here and pump never spoke.
      expect(speaker.spoken.map(item => item.text)).toContain('Milk is ready.');
      speaker.finishCurrent();
      controller.handleAgentTurnComplete();
      expect(controller.state).toBe('listening');
    } finally { jest.useRealTimers(); }
  });
});

describe('VX7 standby wake reliability + speakable style', () => {
  test('alias wake word "mallow" wakes from standby', () => {
    const { controller } = setup(undefined, { greeting: 'Hello!' });
    controller.startStandby();
    controller.handleResult('hey mallow', true);
    expect(controller.state).toBe('waking');
  });

  test('wake found in recognition alternatives when top result misses', () => {
    const { controller } = setup(undefined, { greeting: 'Hello!' });
    controller.startStandby();
    controller.handleResult('hey mallow', true, ['hey mallow', 'hey milo']);
    expect(controller.state).toBe('waking');
  });

  test('interim-only wake phrase is salvaged on recognizer end', () => {
    const { speaker, sent, controller } = setup(undefined, { greeting: 'Hello!' });
    controller.startStandby();
    controller.handleResult('hey milo add milk', false);
    controller.handleRecognizerEnd();
    expect(controller.state).toBe('waking');
    speaker.finishCurrent();
    expect(sent).toEqual(['add milk']);
  });

  test('VX8-3: interim wake fires immediately on the wake interim (no 900ms wait)', () => {
    jest.useFakeTimers();
    try {
      const { controller } = setup();
      controller.startStandby();
      controller.handleResult('hey milo', false);
      // No greeting configured: wake goes straight to listening on the
      // interim itself — devices often never finalize short wake phrases.
      expect(controller.state).toBe('listening');
    } finally { jest.useRealTimers(); }
  });

  test('VX8 audit: fast-restart never leaves a long deaf window in standby', () => {
    jest.useFakeTimers();
    try {
      const { recognizer, controller } = setup();
      controller.startStandby();
      const startsBefore = recognizer.starts.length;
      for (let i = 0; i < 40; i += 1) {
        controller.handleRecognizerError('no-speech');
        jest.advanceTimersByTime(300);
      }
      // Wake reliability with a reachable anti-spin cap: real no-speech
      // cadence is seconds, so >12 instant cycles/5s is a broken-service
      // loop — those ride the generic <=3s backoff instead of 250ms starts.
      expect(recognizer.starts.length - startsBefore).toBeGreaterThanOrEqual(12);
      expect(recognizer.starts.length - startsBefore).toBeLessThanOrEqual(32);
      expect(controller.state).toBe('standby');
    } finally { jest.useRealTimers(); }
  });

  test('error+end pair coalesces: end does not defeat the backoff restart', () => {
    jest.useFakeTimers();
    try {
      const { recognizer, controller } = setup();
      controller.startStandby();
      const startsBefore = recognizer.starts.length;
      controller.handleRecognizerError('busy');
      controller.handleRecognizerEnd();
      expect(recognizer.starts.length).toBe(startsBefore);
      jest.advanceTimersByTime(600);
      expect(recognizer.starts.length).toBe(startsBefore + 1);
    } finally { jest.useRealTimers(); }
  });

  test('start-ack resets the transient error budget', () => {
    jest.useFakeTimers();
    try {
      const { recognizer, controller } = setup();
      controller.startStandby();
      const startsBefore = recognizer.starts.length;
      controller.handleRecognizerError('busy');
      jest.advanceTimersByTime(600);
      controller.handleRecognizerStarted();
      controller.handleRecognizerError('busy');
      jest.advanceTimersByTime(600);
      // If the ack had not reset the budget, delay would be 1200ms+ here.
      expect(recognizer.starts.length).toBeGreaterThanOrEqual(startsBefore + 2);
      expect(controller.state).toBe('standby');
    } finally { jest.useRealTimers(); }
  });

  test('transient errors never terminalize standby (6 cycles stay standby)', () => {
    jest.useFakeTimers();
    try {
      const { controller } = setup();
      controller.startStandby();
      for (let i = 0; i < 6; i += 1) {
        controller.handleRecognizerError('busy');
        controller.handleRecognizerEnd();
        jest.advanceTimersByTime(20000);
        expect(controller.state).toBe('standby');
        expect(controller.active).toBe(true);
      }
    } finally { jest.useRealTimers(); }
  });

  test('standby watchdog restarts a silently-skipped start', () => {
    jest.useFakeTimers();
    try {
      const { recognizer, controller } = setup();
      controller.startStandby();
      const starts = recognizer.starts.length;
      jest.advanceTimersByTime(4000);
      expect(recognizer.starts.length).toBeGreaterThan(starts);
      controller.stop();
    } finally { jest.useRealTimers(); }
  });

  test('sanitizer phrases currency and strips markdown/list markup', () => {
    expect(sanitizeSpeakable('**Milk** is ₹45.50 per pack')).toBe('Milk is 45 rupees 50 paise per pack');
    expect(sanitizeSpeakable('- Toned milk | ₹27')).toBe('Toned milk, 27 rupees');
    expect(sanitizeSpeakable('Added 2 × curd')).toBe('Added 2 x curd');
  });

  test('splitSpeakable never splits decimals and flushes lines', () => {
    expect(splitSpeakable('It costs 45.50 rupees. Done.')).toEqual({
      sentences: ['It costs 45.50 rupees.', 'Done.'],
      remainder: '',
    });
    expect(splitSpeakable('First line\nSecond line')).toEqual({
      sentences: ['First line'],
      remainder: 'Second line',
    });
  });

  test('turn tail is sanitized before speaking', () => {
    const { speaker, controller } = setup();
    controller.start();
    controller.handleResult('order milk', true);
    controller.handleAgentDelta('Total is ₹55');
    controller.handleAgentTurnComplete();
    expect(speaker.spoken.map(item => item.text)).toEqual(['Total is 55 rupees']);
  });

  test('VX7: thinking filler speaks after 1.2s of silence, then real reply follows', () => {
    jest.useFakeTimers();
    try {
      const { speaker, controller } = setup(undefined, { thinkingFillers: ['Please wait while I do that.'] });
      controller.start();
      controller.handleResult('order milk', true);
      expect(speaker.spoken).toHaveLength(0);
      jest.advanceTimersByTime(1200);
      expect(speaker.spoken.map(item => item.text)).toEqual(['Please wait while I do that.']);
      speaker.finishCurrent();
      expect(controller.state).toBe('thinking');
      controller.handleAgentDelta('Milk is ready. ');
      expect(speaker.spoken.map(item => item.text)).toEqual(['Please wait while I do that.', 'Milk is ready.']);
      speaker.finishCurrent();
      controller.handleAgentTurnComplete();
      expect(controller.state).toBe('listening');
    } finally { jest.useRealTimers(); }
  });

  test('VX7: no filler when the reply starts promptly', () => {
    jest.useFakeTimers();
    try {
      const { speaker, controller } = setup(undefined, { thinkingFillers: ['Please wait while I do that.'] });
      controller.start();
      controller.handleResult('order milk', true);
      jest.advanceTimersByTime(1000);
      controller.handleAgentDelta('Ready. ');
      jest.advanceTimersByTime(1000);
      expect(speaker.spoken.map(item => item.text)).toEqual(['Ready.']);
      speaker.finishCurrent();
      controller.handleAgentTurnComplete();
      expect(controller.state).toBe('listening');
    } finally { jest.useRealTimers(); }
  });

  test('VX7: partial delta does not disarm the thinking filler', () => {
    jest.useFakeTimers();
    try {
      const { speaker, controller } = setup(undefined, { thinkingFillers: ['Please wait while I do that.'] });
      controller.start();
      controller.handleResult('order milk', true);
      jest.advanceTimersByTime(600);
      controller.handleAgentDelta('I will check'); // no terminator -> nothing queued
      jest.advanceTimersByTime(1200);
      expect(speaker.spoken.map(item => item.text)).toContain('Please wait while I do that.');
      speaker.finishCurrent();
      controller.handleAgentDelta(' the price. Done. ');
      expect(speaker.spoken.map(item => item.text)).toContain('I will check the price.');
      speaker.finishCurrent();
      speaker.finishCurrent();
      controller.handleAgentTurnComplete();
      expect(controller.state).toBe('listening');
      } finally { jest.useRealTimers(); }
      });
      });

      describe('production diagnostics + client-error breaker + TTS notice', () => {
        test('repeated client errors back off increasingly despite acks between them', () => {
      jest.useFakeTimers();
      try {
        const { recognizer, controller } = setup();
        controller.startStandby();
        const base = recognizer.starts.length;
        controller.handleRecognizerStarted();
        controller.handleRecognizerError('client');
        controller.handleRecognizerEnd();
        jest.advanceTimersByTime(999);
        expect(recognizer.starts.length).toBe(base);
        jest.advanceTimersByTime(1);
        expect(recognizer.starts.length).toBe(base + 1);
        controller.handleRecognizerStarted();
        controller.handleRecognizerError('client');
        controller.handleRecognizerEnd();
        jest.advanceTimersByTime(1000);
        expect(recognizer.starts.length).toBe(base + 1);
        jest.advanceTimersByTime(2000);
        expect(recognizer.starts.length).toBe(base + 2);
        controller.handleRecognizerStarted();
        controller.handleRecognizerError('client');
        controller.handleRecognizerEnd();
        jest.advanceTimersByTime(2999);
        expect(recognizer.starts.length).toBe(base + 2);
        jest.advanceTimersByTime(1);
        expect(recognizer.starts.length).toBe(base + 3);
        controller.handleRecognizerStarted();
        controller.handleRecognizerError('client');
        controller.handleRecognizerEnd();
        // Capped at 3s settle (wake reliability): the 4th error waits 3s,
        // not 15s — standby must not stay deaf through repeated wake calls.
        jest.advanceTimersByTime(2999);
        expect(recognizer.starts.length).toBe(base + 3);
        jest.advanceTimersByTime(1);
        expect(recognizer.starts.length).toBe(base + 4);
        controller.handleRecognizerStarted();
        controller.handleRecognizerError('client');
        controller.handleRecognizerEnd();
        // Sustained cap: the 5th consecutive client error still waits the
        // full 3s — backoff must not collapse back to 1s within a streak.
        jest.advanceTimersByTime(1000);
        expect(recognizer.starts.length).toBe(base + 4);
        jest.advanceTimersByTime(2000);
        expect(recognizer.starts.length).toBe(base + 5);
        // Decay: after a long healthy stretch, an isolated client error
        // starts the backoff from 1s again instead of the stale 3s cap.
        controller.handleRecognizerStarted();
        jest.advanceTimersByTime(61000);
        controller.handleRecognizerError('client');
        controller.handleRecognizerEnd();
        jest.advanceTimersByTime(999);
        expect(recognizer.starts.length).toBe(base + 5);
        jest.advanceTimersByTime(1);
        expect(recognizer.starts.length).toBe(base + 6);
        expect(controller.state).toBe('standby');
        expect(controller.active).toBe(true);
        controller.stop();
      } finally { jest.useRealTimers(); }
      });

      test('client streak resets after a long-lived healthy session ack', () => {
        jest.useFakeTimers();
        try {
          const { recognizer, controller } = setup();
          controller.startStandby();
          const base = recognizer.starts.length;
          controller.handleRecognizerStarted();
          controller.handleRecognizerError('client');
          jest.advanceTimersByTime(1000);
          expect(recognizer.starts.length).toBe(base + 1);
          controller.handleRecognizerStarted();
          controller.handleRecognizerError('client');
          jest.advanceTimersByTime(2000);
          expect(recognizer.starts.length).toBe(base + 2);
          controller.handleRecognizerStarted();
          // Session stays live 5s (>=4s healthy) — next ack resets streak.
          jest.advanceTimersByTime(5000);
          controller.handleRecognizerStarted();
          controller.handleRecognizerError('client');
          jest.advanceTimersByTime(999);
          expect(recognizer.starts.length).toBe(base + 2);
          jest.advanceTimersByTime(1);
          expect(recognizer.starts.length).toBe(base + 3);
          controller.stop();
        } finally { jest.useRealTimers(); }
      });

      test('continuation heard while thinking is buffered and dispatched after turn completes', () => {
        const { controller, sent } = setup();
        controller.start();
        expect(controller.state).toBe('listening');
        controller.handleResult('can I add', true);
        expect(sent).toEqual(['can I add']);
        expect(controller.state).toBe('thinking');
        controller.handleResult('milk to cart', true);
        expect(sent).toEqual(['can I add']);
        controller.handleAgentTurnComplete();
        expect(sent).toEqual(['can I add', 'milk to cart']);
        expect(controller.state).toBe('thinking');
        controller.stop();
      });

      test('long speech while thinking is not buffered as a continuation', () => {
        const { controller, sent } = setup();
        controller.start();
        controller.handleResult('add milk', true);
        controller.handleResult('the television is showing the cricket match highlights from the stadium right now', true);
        controller.handleAgentTurnComplete();
        expect(sent).toEqual(['add milk']);
        expect(controller.state).toBe('listening');
        controller.stop();
      });

      test('finals heard while TTS is speaking are dropped, not buffered', () => {
        const { controller, sent, speaker } = setup();
        controller.start();
        controller.handleResult('hello', true);
        controller.handleAgentDelta('Some reply sentence.');
        expect(controller.state).toBe('speaking');
        controller.handleResult('milk', true);
        speaker.finishCurrent();
        controller.handleAgentTurnComplete();
        expect(sent).toEqual(['hello']);
        expect(controller.state).toBe('listening');
        controller.stop();
      });

      test('one-breath grace: bare final keeps armed remainder, overlapping final merges once', () => {
        const { controller, sent } = setup();
        controller.startStandby();
        controller.handleResult('hey milo add milk', false);
        expect(controller.state).toBe('standby');
        controller.handleResult('hey milo', true);
        expect(sent).toEqual(['add milk']);
        controller.stop();
        const second = setup();
        second.controller.startStandby();
        second.controller.handleResult('hey milo add whole', false);
        second.controller.handleResult('whole milk', true);
        expect(second.sent).toEqual(['add whole milk']);
        second.controller.stop();
        const third = setup();
        third.controller.startStandby();
        third.controller.handleResult('hey milo add milk', false);
        third.controller.handleResult('add', true);
        expect(third.sent).toEqual(['add milk']);
        third.controller.stop();
      });

      test('client error while waking (TTS sounding) does not terminalize the session', () => {
      const { controller } = setup(undefined, { greeting: 'Hello there.' });
      controller.beginConversation('');
      expect(controller.state).toBe('waking');
      controller.handleRecognizerError('client');
      expect(controller.state).toBe('waking');
      expect(controller.active).toBe(true);
      });

      test('speaker failure surfaces a one-shot TTS notice and conversation continues', () => {
      const recognizer: VoiceRecognizerPort = { start: jest.fn(), stop: jest.fn() };
      let errorCb: ((error?: unknown) => void) | undefined;
      const spoken: string[] = [];
      const speaker: VoiceSpeakerPort = {
        speak(text: string, _lang: string, _onDone: () => void, onError?: (error?: unknown) => void) {
          spoken.push(text);
          errorCb = onError;
        },
        stop: jest.fn(),
      };
      const controller = new VoiceConversationController({
        recognizer, speaker, locale: 'en', onSend: () => undefined,
      });
      controller.start();
      controller.say('Sorry, that did not work.');
      expect(spoken).toEqual(['Sorry, that did not work.']);
      errorCb?.(new Error('no voice installed'));
      expect(controller.state).toBe('listening');
      expect(controller.takeTtsErrorNotice()).toBe(true);
      expect(controller.takeTtsErrorNotice()).toBe(false);
      });

      test('stale ack during a client-error settle does not cancel the restart', () => {
      jest.useFakeTimers();
      try {
        const { recognizer, controller } = setup();
        controller.startStandby();
        const base = recognizer.starts.length;
        controller.handleRecognizerStarted();
        controller.handleRecognizerError('client');
        controller.handleRecognizerStarted();
        jest.advanceTimersByTime(1000);
        expect(recognizer.starts.length).toBe(base + 1);
        controller.stop();
      } finally { jest.useRealTimers(); }
      });

      test('late TTS error after watchdog expiry raises no notice', () => {
      jest.useFakeTimers();
      try {
        const recognizer: VoiceRecognizerPort = { start: jest.fn(), stop: jest.fn() };
        let errorCb: ((error?: unknown) => void) | undefined;
        const speaker: VoiceSpeakerPort = {
          speak(_text: string, _lang: string, _onDone: () => void, onError?: (error?: unknown) => void) { errorCb = onError; },
          stop: jest.fn(),
        };
        const controller = new VoiceConversationController({ recognizer, speaker, locale: 'en', onSend: () => undefined });
        controller.start();
        controller.say('Sorry, that did not work.');
        jest.advanceTimersByTime(10000);
        expect(controller.state).toBe('listening');
        errorCb?.(new Error('late failure'));
        expect(controller.takeTtsErrorNotice()).toBe(false);
        expect(controller.hasTtsError()).toBe(false);
      } finally { jest.useRealTimers(); }
      });

      test('TTS error notice fires immediately mid-reply and clears after a later sentence speaks', () => {
      const recognizer: VoiceRecognizerPort = { start: jest.fn(), stop: jest.fn() };
      const spans: { done: (() => void) | undefined; error: ((e?: unknown) => void) | undefined }[] = [];
      const states: string[] = [];
      const speaker: VoiceSpeakerPort = {
        speak(_text: string, _lang: string, onDone: () => void, onError?: (error?: unknown) => void) {
          spans.push({ done: onDone, error: onError });
        },
        stop: jest.fn(),
      };
      const controller = new VoiceConversationController({
        recognizer, speaker, locale: 'en', onSend: () => undefined,
        onState: (state) => { states.push(state); },
      });
      controller.start();
      controller.handleResult('order milk', true);
      controller.handleAgentDelta('First sentence. Second sentence.');
      expect(spans).toHaveLength(1);
      const statesBeforeError = states.length;
      spans[0].error?.(new Error('no voice installed'));
      // Notice must be consumable immediately, mid-reply — not deferred to
      // the next state transition after the reply finishes.
      expect(states.length).toBeGreaterThan(statesBeforeError);
      expect(controller.hasTtsError()).toBe(true);
      // Second sentence pumped; it speaks successfully -> notice clears.
      expect(spans).toHaveLength(2);
      spans[1].done?.();
      expect(controller.hasTtsError()).toBe(false);
      });

      test('native err->done sequence keeps the TTS notice for a single-sentence failure', () => {
      const recognizer: VoiceRecognizerPort = { start: jest.fn(), stop: jest.fn() };
      let doneCb: (() => void) | undefined;
      let errorCb: ((error?: unknown) => void) | undefined;
      const speaker: VoiceSpeakerPort = {
        speak(_text: string, _lang: string, onDone: () => void, onError?: (error?: unknown) => void) {
          doneCb = onDone;
          errorCb = onError;
        },
        stop: jest.fn(),
      };
      const controller = new VoiceConversationController({ recognizer, speaker, locale: 'en', onSend: () => undefined });
      controller.start();
      controller.say('Sorry, that did not work.');
      // Real native port fail() sequence: onError first, then done, same tick.
      errorCb?.(new Error('no voice installed'));
      doneCb?.();
      expect(controller.state).toBe('listening');
      expect(controller.hasTtsError()).toBe(true);
      });

      test('fresh start() after a terminal error does not resurrect a stale TTS notice', () => {
      const recognizer: VoiceRecognizerPort = { start: jest.fn(), stop: jest.fn() };
      let errorCb: ((error?: unknown) => void) | undefined;
      const speaker: VoiceSpeakerPort = {
        speak(_text: string, _lang: string, _onDone: () => void, onError?: (error?: unknown) => void) { errorCb = onError; },
        stop: jest.fn(),
      };
      const controller = new VoiceConversationController({ recognizer, speaker, locale: 'en', onSend: () => undefined });
      controller.start();
      controller.say('Sorry, that did not work.');
      errorCb?.(new Error('no voice installed'));
      expect(controller.hasTtsError()).toBe(true);
      controller.handleRecognizerError('not-allowed');
      expect(controller.state).toBe('error');
      controller.start();
      expect(controller.state).toBe('listening');
      expect(controller.hasTtsError()).toBe(false);
      });
      });
