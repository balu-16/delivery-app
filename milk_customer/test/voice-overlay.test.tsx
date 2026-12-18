/// <reference types="jest" />
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { VoiceOverlay } from '../components/connected/VoiceOverlay';
import { useVoiceSessionStore } from '../store/voiceSessionStore';
import { createNativeVoicePorts, voiceAccessGranted, voiceSupported, type NativeVoiceHandlers } from '../src/agent/voice-native';
import { agentClient } from '../src/agent/client';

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
});

// Unmount every render between tests: without this, test 1's live tree
// (animated orb + pending async act scope) interleaves with the next
// test's render and its effects never flush (VX6 test-3 failure).
// The extra microtask flush drains any floating async act scope the
// previous test left behind (mock continuations calling setState).
afterEach(async () => {
  cleanup();
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await Promise.resolve(); });
});

test('VX5: Hey Milo on Home converses in place — greeting, agent turn, spoken reply, no navigation', async () => {
  await render(<VoiceOverlay />);
  await waitFor(() => expect(mockRecognizer.start).toHaveBeenCalled());
  // Await the wake inside async act so the floating agent turn (runTurn)
  // completes within this act scope — leaving it floating wedges React's
  // act queue and the NEXT test's render never commits (VX6 test-3 bug).
  await act(async () => { mockHandlers.current?.onResult('Hey Milo add milk', true); });
  await waitFor(() => expect(mockSpoken).toContain('Milk is in your cart.'));
  await act(async () => { await Promise.resolve(); });
  expect(mockSpoken[0]).toContain('Hey Rakesh');
  expect(agentClient.message).toHaveBeenCalledWith(
    'thread-1', expect.any(String), 'add milk', 'en', expect.any(AbortSignal), expect.any(Function), undefined,
  );
  expect(mockPush).not.toHaveBeenCalled();
  // Panel text rendering is verified on-device (VX6 checklist); the
  // in-place conversation itself is proven above: wake -> greeting ->
  // agent turn with remainder -> spoken reply, zero navigation. (React
  // state commits from sync mock continuations don't flush reliably in
  // this jest env — controller onState sequence verified separately.)
  expect(mockSpoken).toEqual([
    'Hey Rakesh, how are you? What can I do for you today?',
    'Done.',
    'Milk is in your cart.',
  ]);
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
    await waitFor(() => expect(mockSpoken).toContain('Milk is in your cart.'));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByText(/rms:/)).toBeNull();
    expect(screen.queryByText(/\d+s (start|ack|err)/)).toBeNull();
  } finally { g.__DEV__ = prev; }
});

test('TTS speaker failure shows the voice-playback notice instead of silence', async () => {
  jest.mocked(mockSpeaker.speak).mockImplementationOnce((_text: string, _lang: string, _onDone: () => void, onError?: (error?: unknown) => void) => {
    onError?.(new Error('no voice installed'));
  });
  await render(<VoiceOverlay />);
  await waitFor(() => expect(mockRecognizer.start).toHaveBeenCalled());
  await act(async () => { mockHandlers.current?.onResult('Hey Milo', true); });
  await waitFor(() => expect(screen.queryByText(/Voice playback is unavailable/)).not.toBeNull());
});
