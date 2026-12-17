/// <reference types="jest" />
import { startDictation, type DictationDeps } from '../src/agent/dictation';

jest.mock('expo-audio', () => ({
  getRecordingPermissionsAsync: jest.fn(async () => ({ granted: true })),
  requestRecordingPermissionsAsync: jest.fn(async () => ({ granted: true })),
  setAudioModeAsync: jest.fn(async () => undefined),
  useAudioRecorder: jest.fn(() => ({})),
}));

function fakeDeps(overrides: Partial<DictationDeps> = {}): DictationDeps & {
  state: { started: number; stopped: number; transcribed: string[] };
} {
  const state = {
    started: 0,
    stopped: 0,
    transcribed: [] as string[],
  };
  const deps: DictationDeps = {
    ensurePermission: async () => true,
    recorder: {
      start: async () => {
        state.started += 1;
      },
      stop: async () => {
        state.stopped += 1;
        return 'file:///tmp/utterance.m4a';
      },
    },
    readBase64: async () => 'QUJD',
    transcribe: async (audioBase64: string) => {
      state.transcribed.push(audioBase64);
      return { text: '  add milk please  ' };
    },
    ...overrides,
  };
  return Object.assign(deps, { state });
}

describe('Meta STT dictation session', () => {
  test('records, transcribes via the injected transcriber, and trims the text', async () => {
    const deps = fakeDeps();
    const session = await startDictation(deps);
    expect(deps.state.started).toBe(1);
    await expect(session.stopAndTranscribe()).resolves.toBe('add milk please');
    expect(deps.state.stopped).toBe(1);
    expect(deps.state.transcribed).toEqual(['QUJD']);
  });

  test('permission denied throws DICTATION_PERMISSION_DENIED and never records', async () => {
    const deps = fakeDeps({ ensurePermission: async () => false });
    await expect(startDictation(deps)).rejects.toThrow('DICTATION_PERMISSION_DENIED');
    expect(deps.state.started).toBe(0);
  });

  test('permanently denied permission propagates BLOCKED and never records', async () => {
    const deps = fakeDeps({
      ensurePermission: async () => {
        throw new Error('DICTATION_PERMISSION_BLOCKED');
      },
    });
    await expect(startDictation(deps)).rejects.toThrow('DICTATION_PERMISSION_BLOCKED');
    expect(deps.state.started).toBe(0);
  });

  test('double stop/cancel are no-ops after finishing', async () => {
    const deps = fakeDeps();
    const session = await startDictation(deps);
    await session.stopAndTranscribe();
    await expect(session.stopAndTranscribe()).resolves.toBe('');
    await session.cancel();
    expect(deps.state.stopped).toBe(1);
    expect(deps.state.transcribed).toHaveLength(1);
  });

  test('cancel stops the recorder without transcribing', async () => {
    const deps = fakeDeps();
    const session = await startDictation(deps);
    await session.cancel();
    expect(deps.state.stopped).toBe(1);
    expect(deps.state.transcribed).toHaveLength(0);
    await expect(session.stopAndTranscribe()).resolves.toBe('');
  });

  test('missing recording uri or empty audio yields empty text without transcribing', async () => {
    const noUri = fakeDeps({
      recorder: { start: async () => undefined, stop: async () => null },
    });
    const s1 = await startDictation(noUri);
    await expect(s1.stopAndTranscribe()).resolves.toBe('');
    expect(noUri.state.transcribed).toHaveLength(0);

    const emptyAudio = fakeDeps({ readBase64: async () => '' });
    const s2 = await startDictation(emptyAudio);
    await expect(s2.stopAndTranscribe()).resolves.toBe('');
    expect(emptyAudio.state.transcribed).toHaveLength(0);
  });
});
