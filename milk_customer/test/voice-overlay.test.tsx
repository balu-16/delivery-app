/// <reference types="jest" />
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { VoiceOverlay } from '../components/connected/VoiceOverlay';
import { useVoiceSessionStore } from '../store/voiceSessionStore';
import { createNativeVoicePorts, voiceAccessGranted, voiceSupported, type NativeVoiceHandlers } from '../src/agent/voice-native';
import { agentClient } from '../src/agent/client';
import { resetAgentRegistry, setAgentRoute, useAgentUiStore } from '../store/agentUiStore';
import { resetMiloRun } from '../src/agent/run-manager';

// A product "+" on the Home screen whose label changes when pressed, so the
// loop's outcome verification sees a real on-screen effect before "done".
const fakeAdd = { presses: 0, meta: { label: 'Add milk to cart', kind: 'add-button' } as { label: string; kind: string } };
const TAP_ADD = { action: 'tap', targetId: 'product:milk.add', say: 'Adding it' };
function registerFakeAdd() {
  setAgentRoute('/home');
  useAgentUiStore.getState().registerTarget('product:milk.add', {
    measure: async () => ({ x: 20, y: 300, width: 120, height: 44 }),
    activate: () => { fakeAdd.presses += 1; fakeAdd.meta.label = `Add milk to cart, ${fakeAdd.presses} in cart`; },
    meta: fakeAdd.meta,
  });
}
/** Scripted model: returns the queued decisions in order, then the last one. */
function scripted(...decisions: object[]) {
  const queue = [...decisions];
  return async () => (queue.length > 1 ? queue.shift() : queue[0]) as never;
}

const mockPush = jest.fn();
const mockHandlers: { current?: { onResult: (t: string, f: boolean) => void; onEnd: () => void; onError: (c?: string) => void } } = {};
const mockRecognizer = { start: jest.fn(), stop: jest.fn() };
const mockSpoken: string[] = [];
const mockSpeaker = {
  speak: jest.fn((text: string, _lang: string, onDone: () => void) => { mockSpoken.push(text); onDone(); }),
  stop: jest.fn(),
};
const mockDispose = jest.fn();
const mockRefreshCart = jest.fn().mockResolvedValue(undefined);
const mockState = {
  profile: { userId: 'user-1', name: 'Rakesh', locale: null },
  refreshCart: mockRefreshCart,
};

jest.mock('../src/store/customer', () => {
  const useCustomer = (selector?: (state: typeof mockState) => unknown) => selector ? selector(mockState) : mockState;
  useCustomer.getState = () => mockState;
  return { useCustomer };
});
jest.mock('../src/agent/client', () => ({
  agentClient: {
    config: jest.fn(),
    consentStatus: jest.fn(),
    current: jest.fn(),
    create: jest.fn(),
    message: jest.fn(),
    action: jest.fn(),
    screenStep: jest.fn(),
  },
}));
jest.mock('../src/agent/voice-native', () => ({
  voiceSupported: jest.fn(() => true),
  voiceAccessGranted: jest.fn(async () => true),
  requestVoiceAccess: jest.fn(async () => true),
  createNativeVoicePorts: jest.fn((handlers: never) => {
    mockHandlers.current = handlers;
    return { recognizer: mockRecognizer, speaker: mockSpeaker, dispose: mockDispose };
  }),
}));
jest.mock('expo-router', () => ({
  router: { push: mockPush },
  usePathname: () => '/home',
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'test-uuid-1' }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => undefined),
    removeItem: jest.fn(async () => undefined),
  },
}));
jest.mock('../components/connected/AssistantCard', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return { AssistantCard: ({ card }: { card: { type: string } }) => React.createElement(Text, null, `card:${card.type}`) };
});
jest.mock('../components/ui/Button', () => {
  const React = require('react');
  const { Pressable, Text } = require('react-native');
  return {
    Button: ({ label, onPress, disabled }: { label: string; onPress?: () => void; disabled?: boolean }) =>
      React.createElement(Pressable, { onPress, disabled, accessibilityRole: 'button', accessibilityLabel: label }, React.createElement(Text, null, label)),
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  mockHandlers.current = undefined;
  mockSpoken.length = 0;
  // clearAllMocks wipes factory implementations in this env — re-arm the
  // voice-native ports/gates every test (same fix as global-wake saga).
  jest.mocked(voiceSupported).mockReturnValue(true);
  jest.mocked(voiceAccessGranted).mockResolvedValue(true);
  jest.mocked(createNativeVoicePorts).mockImplementation((handlers: NativeVoiceHandlers) => {
    mockHandlers.current = handlers;
    return { recognizer: mockRecognizer, speaker: mockSpeaker, dispose: mockDispose } as never;
  });
  jest.mocked(agentClient.config).mockResolvedValue({ enabled: true, disclosureVersion: '1' } as never);
  jest.mocked(agentClient.consentStatus).mockResolvedValue({ accepted: true, version: '1' } as never);
  jest.mocked(agentClient.current).mockResolvedValue({ id: 'thread-1', messages: [], nextCursor: null } as never);
  jest.mocked(agentClient.message).mockImplementation(async (_threadId: string, _id: string, _text: string, _locale: string, _signal: AbortSignal, onEvent: (event: never) => void) => {
    onEvent({ event: 'message.delta', data: { text: 'Done. ' } } as never);
    onEvent({ event: 'message.delta', data: { text: 'Milk is in your cart.' } } as never);
  });
  // Screen-agent loop: wake command becomes a task; the (mocked) model
  // presses the visible + then reports done — no card conversation.
  fakeAdd.presses = 0;
  fakeAdd.meta.label = 'Add milk to cart';
  registerFakeAdd();
  jest.mocked(agentClient.screenStep).mockImplementation(scripted(TAP_ADD, { action: 'done', say: 'Milk is in your cart.' }));
});

// Unmount every render between tests: without this, test 1's live tree
// (animated orb + pending async act scope) interleaves with the next
// test's render and its effects never flush (VX6 test-3 failure).
// The extra microtask flush drains any floating async act scope the
// previous test left behind (mock continuations calling setState).
afterEach(async () => {
  cleanup();
  resetMiloRun();
  resetAgentRegistry();
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await Promise.resolve(); });
});

test('VX5: Hey Milo on Home starts a screen task in place — silent (no TTS), no card, no navigation', async () => {
  await render(<VoiceOverlay />);
  await waitFor(() => expect(mockRecognizer.start).toHaveBeenCalled());
  // Await the wake inside async act so the floating screen task completes
  // within this act scope — leaving it floating wedges React's act queue
  // and the NEXT test's render never commits (VX6 test-3 bug).
  await act(async () => { mockHandlers.current?.onResult('Hey Milo add milk', true); });
  await act(async () => { await Promise.resolve(); });
  // No speech-to-speech anymore: no greeting, no spoken reply deltas, and
  // no card conversation — the wake command becomes a screen-agent task.
  expect(mockSpoken).toEqual([]);
  await waitFor(() => expect(agentClient.screenStep).toHaveBeenCalled());
  expect(agentClient.screenStep).toHaveBeenCalledWith(expect.objectContaining({ task: 'add milk' }), expect.anything());
  expect(agentClient.message).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByText('Milk is in your cart.')).toBeTruthy());
  expect(mockPush).not.toHaveBeenCalled();
});

test('asked question continues with the spoken answer as the next task', async () => {
  jest.mocked(agentClient.screenStep).mockImplementation(scripted(
    { action: 'ask', say: 'Which size — 500 g or 1 kg?' }, TAP_ADD, { action: 'done', say: 'Curd added.' },
  ));
  await render(<VoiceOverlay />);
  await waitFor(() => expect(mockRecognizer.start).toHaveBeenCalled());
  await act(async () => { mockHandlers.current?.onResult('Hey Milo add curd', true); });
  await waitFor(() => expect(screen.queryByText('Which size — 500 g or 1 kg?')).toBeTruthy(), { timeout: 8000 });
  expect(agentClient.screenStep).toHaveBeenCalledTimes(1);
  // Controller returned to listening after the ask: the answer utterance
  // continues the same task with the answer appended.
  await act(async () => { mockHandlers.current?.onResult('500 g', true); });
  await waitFor(() => expect(jest.mocked(agentClient.screenStep).mock.calls.length).toBeGreaterThanOrEqual(2));
  const secondTask = jest.mocked(agentClient.screenStep).mock.calls[1][0].task;
  expect(secondTask).toContain('add curd');
  expect(secondTask).toContain('user answered: 500 g');
  await waitFor(() => expect(screen.queryByText('Curd added.')).toBeTruthy(), { timeout: 8000 });
});

test('failed task keeps context: the next utterance continues it instead of starting over', async () => {
  jest.mocked(agentClient.screenStep).mockImplementation(scripted(
    { action: 'done', failure: 'unsafe', say: 'I could not continue that safely. Please try again.' }, TAP_ADD, { action: 'done', say: 'Apple added.' },
  ));
  await render(<VoiceOverlay />);
  await waitFor(() => expect(mockRecognizer.start).toHaveBeenCalled());
  await act(async () => { mockHandlers.current?.onResult('Hey Milo could you please add', true); });
  await waitFor(() => expect(screen.queryByText(/could not continue that safely/i)).toBeTruthy(), { timeout: 8000 });
  // User finishes their sentence — it must continue the previous task.
  await act(async () => { mockHandlers.current?.onResult('Apple to cart', true); });
  await waitFor(() => expect(jest.mocked(agentClient.screenStep).mock.calls.length).toBeGreaterThanOrEqual(2));
  const secondTask = jest.mocked(agentClient.screenStep).mock.calls[1][0].task;
  expect(secondTask).toContain('could you please add');
  expect(secondTask).toContain('user answered: Apple to cart');
  await waitFor(() => expect(screen.queryByText('Apple added.')).toBeTruthy(), { timeout: 8000 });
});

test('fresh command after a failure is not composed into the failed task (no poisoning)', async () => {
  jest.mocked(agentClient.screenStep).mockImplementation(scripted(
    { action: 'done', failure: 'unsafe', say: 'I could not continue that safely. Please try again.' }, TAP_ADD, { action: 'done', say: 'Milk added.' },
  ));
  await render(<VoiceOverlay />);
  await waitFor(() => expect(mockRecognizer.start).toHaveBeenCalled());
  await act(async () => { mockHandlers.current?.onResult('Hey Milo could you please add', true); });
  await waitFor(() => expect(screen.queryByText(/could not continue that safely/i)).toBeTruthy(), { timeout: 8000 });
  // A new command must start clean, not be sent as an "answer" to the failure.
  await act(async () => { mockHandlers.current?.onResult('add milk', true); });
  await waitFor(() => expect(jest.mocked(agentClient.screenStep).mock.calls.length).toBeGreaterThanOrEqual(2));
  const secondTask = jest.mocked(agentClient.screenStep).mock.calls[1][0].task;
  expect(secondTask).toBe('add milk');
  await waitFor(() => expect(screen.queryByText('Milk added.')).toBeTruthy(), { timeout: 8000 });
});

test('VX5: without accepted consent the recognizer never starts', async () => {
  jest.mocked(agentClient.consentStatus).mockResolvedValue({ accepted: false, version: '1' } as never);
  await render(<VoiceOverlay />);
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await Promise.resolve(); });
  expect(mockRecognizer.start).not.toHaveBeenCalled();
});

test('VX6/AF3: standby renders no visible affordance (invisible at rest); voice wake still works in place', async () => {
  await render(<VoiceOverlay />);
  await waitFor(() => expect(mockRecognizer.start).toHaveBeenCalled());
  expect(screen.queryByTestId('voice-standby-hint')).toBeNull();
  expect(mockPush).not.toHaveBeenCalled();
});

test('VX8-4: VoiceOverlay publishes to the voice-session store and registers the cow-tap interrupt', async () => {
  await render(<VoiceOverlay />);
  await waitFor(() => expect(mockRecognizer.start).toHaveBeenCalled());
  // Standby: wake word armed, cow ring visible in the TabBar.
  await waitFor(() => expect(useVoiceSessionStore.getState()).toMatchObject({ voiceState: 'standby', active: true }));
  expect(useVoiceSessionStore.getState().interrupt).not.toBeNull();
  // Wake in place; the store tracks the live conversation.
  await act(async () => { mockHandlers.current?.onResult('Hey Milo', true); });
  await act(async () => { await Promise.resolve(); });
  expect(['listening', 'speaking', 'waking']).toContain(useVoiceSessionStore.getState().voiceState);
  const interrupt = useVoiceSessionStore.getState().interrupt;
  expect(interrupt).not.toBeNull();
  // Cow tap while listening ends the conversation back to standby (same
  // dispatch as the chat orb pressOrb).
  await act(async () => { interrupt?.(); });
  await waitFor(() => expect(useVoiceSessionStore.getState().voiceState).toBe('standby'));
});

test('voice metrics/diagnostics text is never rendered to users (standby or active)', async () => {
  const g = globalThis as { __DEV__?: boolean };
  const prev = g.__DEV__;
  g.__DEV__ = true;
  try {
    await render(<VoiceOverlay />);
    await waitFor(() => expect(mockRecognizer.start).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByText(/rms:/)).toBeNull();
    expect(screen.queryByText(/\d+s start/)).toBeNull();
    await act(async () => { mockHandlers.current?.onResult('Hey Milo add milk', true); });
    await waitFor(() => expect(agentClient.screenStep).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByText(/rms:/)).toBeNull();
    expect(screen.queryByText(/\d+s (start|ack|err)/)).toBeNull();
  } finally { g.__DEV__ = prev; }
});
